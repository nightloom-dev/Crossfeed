//! A Ballast account on the fork, created and opened through the program, as an owner's
//! client does it, and the places its instructions take.

use ballast_fork::{
    Account, AccountMeta, Address, AddressLookupTableAccount, Fork, ForkError, Instruction,
    Keypair, PhoenixTrader, Receipt, Signer as _, keypair, transaction_size,
};
use ballast_program::events::{self, Event};
use ballast_program::instruction::Tag;
use ballast_program::instructions::create_account::CreateAccountArgs;
use ballast_program::state::{BallastAccount, SEED, SettingsData};
use ballast_program::venues::kamino::encode::{OBLIGATION_ID, OBLIGATION_TAG};
use ballast_program::venues::kamino::reserve::Reserve;
use ballast_program::venues::kamino::{
    FARMS_PROGRAM_ID, FarmKind, JLP_MARKET, JLP_RESERVE, KLEND_PROGRAM_ID, SYSVAR_INSTRUCTIONS_ID,
    USDC_RESERVE,
};
use ballast_program::venues::phoenix::address::{
    ACTIVE_TRADER_BUFFER, EMBER, EMBER_STATE, EMBER_VAULT, ETERNAL, GLOBAL_CONFIG,
    GLOBAL_TRADER_INDEX, GLOBAL_VAULT, HAWKEYE, LOG_AUTHORITY, PERP_ASSET_MAP, PHOENIX_USDC_MINT,
    USDC_MINT, WITHDRAW_QUEUE,
};
use ballast_program::{system, token};
use klend_interface::{ReserveInfo, pda};
use solana_compute_budget_interface::ComputeBudgetInstruction;

use crate::budget::{self, Measured, Sender};
use crate::client::{Places, event, instruction, program, units};
use crate::deployed;

/// What an owner starts with: enough SOL for the rent of everything the venues create.
const OWNER_LAMPORTS: u64 = 100_000_000_000;
/// The compute limit every transaction asks for: the most a transaction may use. What an
/// instruction really uses is in its receipt.
const COMPUTE_LIMIT: u32 = 1_400_000;
/// The price every transaction offers for a compute unit, in micro-lamports: an owner's
/// wallet and a keeper add one (the SDK's `compile`), and it takes the same bytes whatever
/// the price.
const COMPUTE_PRICE: u64 = 1;
/// What a keeper starts with on the fork: enough SOL for its fees and the rent of the token
/// accounts it creates.
const KEEPER_LAMPORTS: u64 = 10_000_000_000;
/// The markets a Ballast account pins on Phoenix: those that hedge JLP's assets.
pub(crate) const SYMBOLS: [&str; 3] = ["SOL", "ETH", "BTC"];

/// The backtested settings (`docs/research/backtest.md`): the trading band 600 / 900 / 1500%
/// of maintenance margin, the lending band 60% / 75% of the liquidation debt, a 50% cap, the
/// autopilot protecting.
pub(crate) fn settings() -> SettingsData {
    SettingsData {
        mode: 2,
        deleverage_order: 0,
        trading_min: 60_000.into(),
        trading_target: 90_000.into(),
        trading_max: 150_000.into(),
        lending_target: 6_000.into(),
        lending_trigger: 7_500.into(),
        borrow_cap_ltv: 5_000.into(),
        max_slippage: 50.into(),
        return_threshold: 50_000_000.into(),
    }
}

/// `key` as the fork's address.
pub(crate) fn address(key: &[u8; 32]) -> Address {
    Address::new_from_array(*key)
}

/// An owner's Ballast account on a fork of its own. Another owner's account can share the
/// fork ([`Ballast::beside`]): the fork's prices and venues are then the same for both.
pub(crate) struct Ballast {
    pub(crate) fork: Fork,
    pub(crate) owner: Keypair,
    /// The account's address: the program address of the owner and the account's number.
    pub(crate) account: Address,
    /// Its bump.
    pub(crate) bump: u8,
    /// The addresses its instructions take, by name.
    pub(crate) places: Places,
    /// The lookup table keepers send its remedies with (ADR 0012).
    pub(crate) table: AddressLookupTableAccount,
}

/// Another owner's account on a [`Ballast`]'s fork: what [`Ballast::acting_as`] puts in
/// place of the account's own owner, address, bump and places while it acts.
pub(crate) struct Beside {
    owner: Keypair,
    account: Address,
    bump: u8,
    places: Places,
}

impl Beside {
    /// `name`'s owner, funded with SOL on `fork`, and the address of its account number 0,
    /// which does not exist yet.
    fn new(fork: &mut Fork, name: &str) -> Self {
        let owner = keypair(&format!("{name}: owner"));
        fork.set_account(owner.pubkey(), wallet(OWNER_LAMPORTS))
            .unwrap();
        let index: u16 = 0;
        let (account, bump) = Address::find_program_address(
            &[SEED, owner.pubkey().as_ref(), &index.to_le_bytes()],
            &program(),
        );
        let places = Places::new()
            .with("owner", owner.pubkey())
            .with("account", account);
        Self {
            owner,
            account,
            bump,
            places,
        }
    }
}

impl Ballast {
    /// `name`'s owner, funded with SOL, and the address of its account number 0, which does
    /// not exist yet.
    pub(crate) fn new(name: &str) -> Self {
        let mut fork = deployed();
        let Beside {
            owner,
            account,
            bump,
            places,
        } = Beside::new(&mut fork, name);
        let table = keepers_table(&mut fork);
        Self {
            fork,
            owner,
            account,
            bump,
            places,
            table,
        }
    }

    /// `name`'s account, created with [`settings`], Kamino and Phoenix opened, and its token
    /// accounts for USDC and Phoenix's USDC there, empty.
    pub(crate) fn opened(name: &str) -> Self {
        let mut ballast = Self::new(name);
        ballast.open(&settings());
        ballast
    }

    /// Creates the account with `settings` in force, and opens Kamino, and Phoenix with
    /// [`SYMBOLS`]' markets pinned.
    pub(crate) fn open(&mut self, settings: &SettingsData) {
        self.create(settings).unwrap();
        self.open_kamino().unwrap();
        self.open_phoenix(&SYMBOLS).unwrap();
    }

    /// `name`'s account on this account's fork, opened as [`Ballast::open`] opens one with
    /// `settings`.
    pub(crate) fn beside(&mut self, name: &str, settings: &SettingsData) -> Beside {
        let mut other = Beside::new(&mut self.fork, name);
        self.acting_as(&mut other, |ballast| ballast.open(settings));
        other
    }

    /// Runs `act` with `other` in this account's place: the owner, the address and the
    /// places `act` reads are `other`'s, and its transactions are `other`'s owner's.
    pub(crate) fn acting_as<R>(
        &mut self,
        other: &mut Beside,
        act: impl FnOnce(&mut Self) -> R,
    ) -> R {
        self.swap(other);
        let result = act(self);
        self.swap(other);
        result
    }

    /// Trades places with `other`.
    fn swap(&mut self, other: &mut Beside) {
        std::mem::swap(&mut self.owner, &mut other.owner);
        std::mem::swap(&mut self.account, &mut other.account);
        std::mem::swap(&mut self.bump, &mut other.bump);
        std::mem::swap(&mut self.places, &mut other.places);
    }

    /// `tag` with `args`, its accounts from the account's places with `more` over them.
    pub(crate) fn instruction(&self, tag: Tag, more: &Places, args: &[u8]) -> Instruction {
        let mut places = self.places.clone();
        places.extend(more);
        instruction(tag, &places, args)
    }

    /// Sends `tag` with `args` as the owner's wallet does: a v0 transaction the owner pays
    /// and signs, with no lookup table (the SDK's `compile`), its accounts from the account's
    /// places with `more` over them.
    pub(crate) fn send(
        &mut self,
        tag: Tag,
        more: &Places,
        args: &[u8],
    ) -> Result<Receipt, ForkError> {
        let instruction = self.instruction(tag, more, args);
        let owner = self.owner.insecure_clone();
        let instructions = [compute_limit(), compute_price(), instruction];
        let receipt = self.fork.send_versioned(&owner, &instructions, &[], &[])?;
        budget::record(
            tag.name(),
            Measured::of(Sender::Owner, &receipt, units(&receipt), None),
        );
        Ok(receipt)
    }

    /// Sends a permissionless `tag` as `caller` does, a keeper or anyone: a v0 transaction
    /// `caller` pays and signs, with the keepers' lookup table, its accounts from the
    /// account's places with `more` over them.
    pub(crate) fn send_as(
        &mut self,
        caller: &Keypair,
        tag: Tag,
        more: &Places,
    ) -> Result<Receipt, ForkError> {
        let instruction = self.instruction(tag, &more.clone().with("caller", caller.pubkey()), &[]);
        self.send_keepers(caller, tag.name(), vec![instruction])
    }

    /// Sends a permissionless `tag` that takes no signer of its own, such as `apply_settings`,
    /// as a keeper does: a v0 transaction the keeper pays and signs, with the keepers' lookup
    /// table.
    pub(crate) fn send_unsigned(&mut self, tag: Tag) -> Result<Receipt, ForkError> {
        let instruction = self.instruction(tag, &Places::new(), &[]);
        self.send_keepers(&keypair("anyone"), tag.name(), vec![instruction])
    }

    /// Gives `keeper` enough SOL for its fees, if it has none.
    pub(crate) fn fund_keeper(&mut self, keeper: &Keypair) {
        if self.lamports(&keeper.pubkey()) == 0 {
            self.fork
                .set_account(keeper.pubkey(), wallet(KEEPER_LAMPORTS))
                .unwrap();
        }
    }

    /// Sends `instructions` as a keeper composes a transaction (ADR 0012): a v0 transaction
    /// `keeper` pays and signs, the compute budget first, with the keepers' lookup table. The
    /// fork gives a keeper with no SOL enough for its fees. Measured as `case`, by Ballast's
    /// instruction among them.
    pub(crate) fn send_keepers(
        &mut self,
        keeper: &Keypair,
        case: &'static str,
        instructions: Vec<Instruction>,
    ) -> Result<Receipt, ForkError> {
        self.fund_keeper(keeper);
        let mut sent = vec![compute_limit(), compute_price()];
        sent.extend(instructions);
        let table = [self.table.clone()];
        let receipt = self.fork.send_versioned(keeper, &sent, &[], &table)?;
        let bare = transaction_size(&keeper.pubkey(), &sent, &[]).unwrap();
        budget::record(
            case,
            Measured::of(Sender::Keeper, &receipt, units(&receipt), Some(bare)),
        );
        Ok(receipt)
    }

    /// Creates the account with `settings` in force.
    pub(crate) fn create(&mut self, settings: &SettingsData) -> Result<Receipt, ForkError> {
        let args = CreateAccountArgs {
            index: 0.into(),
            settings: *settings,
        };
        self.send(
            Tag::CreateAccount,
            &Places::new(),
            bytemuck::bytes_of(&args),
        )
    }

    /// Opens Kamino: klend creates the account's user metadata, its obligation in the JLP
    /// market and the obligation's accounts in the reserves' farms.
    pub(crate) fn open_kamino(&mut self) -> Result<Receipt, ForkError> {
        self.open_kamino_with(&Places::new())
    }

    /// Opens Kamino as [`Ballast::open_kamino`] does, with `more` over the places it names.
    pub(crate) fn open_kamino_with(&mut self, more: &Places) -> Result<Receipt, ForkError> {
        let kamino = kamino_places(&self.fork, self.account);
        self.places.extend(&kamino);
        self.send(Tag::OpenKamino, more, &[])
    }

    /// Has Phoenix register and activate the account's trader account, as the owner's client
    /// and Phoenix's onboarder do, then pins it and `symbols`' markets.
    pub(crate) fn open_phoenix(&mut self, symbols: &[&str]) -> Result<Receipt, ForkError> {
        let trader = self.fork.phoenix().register(self.account)?;
        self.fork.phoenix().activate(&trader)?;
        let phoenix = self.phoenix_places(&trader, symbols)?;
        self.places.extend(&phoenix);
        self.send(Tag::OpenPhoenix, &Places::new(), &[])
    }

    /// The account's trader account on Phoenix.
    pub(crate) fn trader(&self) -> PhoenixTrader {
        PhoenixTrader {
            address: self.places.get("trader_account").unwrap(),
            authority: self.account,
        }
    }

    /// The account's state.
    pub(crate) fn state(&self) -> BallastAccount {
        let account = self.fork.account(&self.account).unwrap();
        *bytemuck::from_bytes(&account.data)
    }

    /// The one event of type `E` the account's last transaction emitted, its latest: the
    /// account counts it among its events.
    pub(crate) fn emitted<E: Event>(&self, receipt: &Receipt) -> E {
        event(receipt, self.account, self.state().event_count.get())
    }

    /// The account's lamports.
    pub(crate) fn lamports(&self, address: &Address) -> u64 {
        self.fork
            .account(address)
            .map_or(0, |account| account.lamports)
    }

    /// Sets the account's balance of `mint` in its associated token account, creating it.
    pub(crate) fn fund(&mut self, mint: &[u8; 32], amount: u64) -> Address {
        self.fork
            .set_token_balance(&self.account, &address(mint), amount)
            .unwrap()
    }

    /// The account's balance of `mint` in its associated token account: zero if it has none.
    pub(crate) fn balance(&self, mint: &[u8; 32]) -> u64 {
        self.fork
            .token_balance(&self.account, &address(mint))
            .unwrap()
    }

    /// The places of Phoenix: the trader account, the account's token accounts for USDC and
    /// Phoenix's USDC, created empty if missing, and `symbols`' markets in the places of the
    /// pinned markets, this program's address in the unused ones.
    fn phoenix_places(
        &mut self,
        trader: &PhoenixTrader,
        symbols: &[&str],
    ) -> Result<Places, ForkError> {
        const MARKETS: [(&str, &str); 3] = [
            ("orderbook_0", "splines_0"),
            ("orderbook_1", "splines_1"),
            ("orderbook_2", "splines_2"),
        ];
        let usdc = self.ensure_token_account(&USDC_MINT);
        let phoenix_usdc = self.ensure_token_account(&PHOENIX_USDC_MINT);
        let mut places = Places::new()
            .with("trader_account", trader.address)
            .with("usdc_account", usdc)
            .with("phoenix_usdc_account", phoenix_usdc);
        for (at, (orderbook, splines)) in MARKETS.iter().enumerate() {
            let (book, spline) = match symbols.get(at) {
                Some(symbol) => {
                    let market = self.fork.phoenix().market(symbol)?;
                    (market.orderbook, market.splines)
                }
                None => (program(), program()),
            };
            places.set(orderbook, book);
            places.set(splines, spline);
        }
        Ok(places)
    }

    /// The account's associated token account of `mint`, whether it exists or not.
    pub(crate) fn token_account(&self, mint: &[u8; 32]) -> Address {
        self.fork
            .token_account(&self.account, &address(mint))
            .unwrap()
    }

    /// The associated token program's `CreateIdempotent`: `payer` creates the account's
    /// associated token account of `mint` unless it exists, as a keeper does when the owner
    /// closed it (ADR 0012).
    pub(crate) fn create_token_account(&self, payer: &Address, mint: &[u8; 32]) -> Instruction {
        /// `CreateIdempotent`'s instruction index.
        const CREATE_IDEMPOTENT: u8 = 1;
        Instruction {
            program_id: address(&token::ASSOCIATED_TOKEN_ID),
            accounts: vec![
                AccountMeta::new(*payer, true),
                AccountMeta::new(self.token_account(mint), false),
                AccountMeta::new_readonly(self.account, false),
                AccountMeta::new_readonly(address(mint), false),
                AccountMeta::new_readonly(address(&system::ID), false),
                AccountMeta::new_readonly(address(&token::ID), false),
            ],
            data: vec![CREATE_IDEMPOTENT],
        }
    }

    /// The account's associated token account of `mint`, created empty if missing.
    fn ensure_token_account(&mut self, mint: &[u8; 32]) -> Address {
        let balance = self.balance(mint);
        self.fund(mint, balance)
    }
}

/// A wallet of the System program holding `lamports`.
pub(crate) fn wallet(lamports: u64) -> Account {
    Account {
        lamports,
        data: Vec::new(),
        owner: Address::default(),
        executable: false,
        rent_epoch: 0,
    }
}

/// The compute limit every transaction asks for.
pub(crate) fn compute_limit() -> Instruction {
    ComputeBudgetInstruction::set_compute_unit_limit(COMPUTE_LIMIT)
}

/// The compute unit price every transaction offers.
pub(crate) fn compute_price() -> Instruction {
    ComputeBudgetInstruction::set_compute_unit_price(COMPUTE_PRICE)
}

/// The keepers' lookup table on `fork` (ADR 0012, "The lookup table"): the addresses every
/// account's remedies share, each once, as `keeper table` fills it (`apps/keeper/src/table.ts`,
/// `sharedAddresses`). The programs and sysvars, and the event authority; klend's market, its
/// authority, and each reserve with its mints, vaults, farms and oracles; Phoenix's global
/// accounts and the mints; each pinned market's order book and splines. Frozen, at an address
/// of the fork's choosing.
fn keepers_table(fork: &mut Fork) -> AddressLookupTableAccount {
    let klend = klend_interface::KLEND_PROGRAM_ID;
    let market = solana_pubkey_v2::Pubkey::new_from_array(JLP_MARKET);
    let mut addresses = vec![
        address(&token::ID),
        address(&token::ASSOCIATED_TOKEN_ID),
        address(&system::ID),
        address(&SYSVAR_INSTRUCTIONS_ID),
        address(&events::AUTHORITY),
        address(&KLEND_PROGRAM_ID),
        address(&FARMS_PROGRAM_ID),
        address(&JLP_MARKET),
        address(&pda::lending_market_authority(&klend, &market).0.to_bytes()),
    ];
    for reserve in [JLP_RESERVE, USDC_RESERVE] {
        let data = fork.account(&address(&reserve)).unwrap().data;
        let read = Reserve::new(&data).unwrap();
        let info = ReserveInfo::from_account_data(
            solana_pubkey_v2::Pubkey::new_from_array(reserve),
            &data,
        )
        .unwrap();
        addresses.extend([
            address(&reserve),
            address(read.liquidity_mint()),
            address(read.liquidity_supply_vault()),
            address(read.liquidity_fee_vault()),
            address(read.collateral_mint()),
            address(read.collateral_supply_vault()),
        ]);
        for kind in [FarmKind::Collateral, FarmKind::Debt] {
            addresses.extend(read.farm(kind).map(address));
        }
        let oracles = [
            info.pyth_oracle,
            info.switchboard_price_oracle,
            info.switchboard_twap_oracle,
            info.scope_prices,
        ];
        addresses.extend(
            oracles
                .into_iter()
                .flatten()
                .map(|oracle| address(&oracle.to_bytes())),
        );
    }
    addresses.extend(
        [
            ETERNAL,
            HAWKEYE,
            EMBER,
            LOG_AUTHORITY,
            GLOBAL_CONFIG,
            PERP_ASSET_MAP,
            GLOBAL_TRADER_INDEX,
            ACTIVE_TRADER_BUFFER,
            WITHDRAW_QUEUE,
            GLOBAL_VAULT,
            EMBER_STATE,
            EMBER_VAULT,
            PHOENIX_USDC_MINT,
            USDC_MINT,
        ]
        .iter()
        .map(address),
    );
    for symbol in SYMBOLS {
        let market = fork.phoenix().market(symbol).unwrap();
        addresses.extend([market.orderbook, market.splines]);
    }
    let mut seen = std::collections::BTreeSet::new();
    addresses.retain(|kept| seen.insert(*kept));
    fork.set_lookup_table(keypair("the keepers' lookup table").pubkey(), &addresses)
        .unwrap()
}

/// The names of one reserve's accounts in an instruction's list.
struct Side {
    reserve: &'static str,
    pyth: &'static str,
    switchboard_price: &'static str,
    switchboard_twap: &'static str,
    scope_prices: &'static str,
    liquidity_mint: &'static str,
    liquidity_vault: &'static str,
    reserve_collateral_mint: &'static str,
    reserve_collateral_vault: &'static str,
    reserve_farm: &'static str,
    obligation_farm: &'static str,
    token_account: &'static str,
}

const COLLATERAL: Side = Side {
    reserve: "collateral_reserve",
    pyth: "collateral_pyth",
    switchboard_price: "collateral_switchboard_price",
    switchboard_twap: "collateral_switchboard_twap",
    scope_prices: "collateral_scope_prices",
    liquidity_mint: "collateral_liquidity_mint",
    liquidity_vault: "collateral_liquidity_vault",
    reserve_collateral_mint: "collateral_reserve_collateral_mint",
    reserve_collateral_vault: "collateral_reserve_collateral_vault",
    reserve_farm: "collateral_reserve_farm",
    obligation_farm: "collateral_obligation_farm",
    token_account: "collateral_token_account",
};

const DEBT: Side = Side {
    reserve: "debt_reserve",
    pyth: "debt_pyth",
    switchboard_price: "debt_switchboard_price",
    switchboard_twap: "debt_switchboard_twap",
    scope_prices: "debt_scope_prices",
    liquidity_mint: "debt_liquidity_mint",
    liquidity_vault: "debt_liquidity_vault",
    reserve_collateral_mint: "debt_reserve_collateral_mint",
    reserve_collateral_vault: "debt_reserve_collateral_vault",
    reserve_farm: "debt_reserve_farm",
    obligation_farm: "debt_obligation_farm",
    token_account: "debt_token_account",
};

/// The places of Kamino for the account at `account`: the JLP market, its authority, the
/// account's obligation and user metadata, and each reserve's accounts as the reserve names
/// them, read from the fork.
fn kamino_places(fork: &Fork, account: Address) -> Places {
    let klend = klend_interface::KLEND_PROGRAM_ID;
    let interface = |key: [u8; 32]| solana_pubkey_v2::Pubkey::new_from_array(key);
    let market = interface(JLP_MARKET);
    let owner = interface(account.to_bytes());
    let no_seed = interface([0; 32]);
    let obligation = pda::obligation(
        &klend,
        OBLIGATION_TAG,
        OBLIGATION_ID,
        &owner,
        &market,
        &no_seed,
        &no_seed,
    )
    .0
    .to_bytes();
    let mut places = Places::new()
        .with("lending_market", address(&JLP_MARKET))
        .with(
            "lending_market_authority",
            address(&pda::lending_market_authority(&klend, &market).0.to_bytes()),
        )
        .with("obligation", address(&obligation))
        .with(
            "user_metadata",
            address(&pda::user_metadata(&klend, &owner).0.to_bytes()),
        );
    for (side, reserve, kind) in [
        (COLLATERAL, JLP_RESERVE, FarmKind::Collateral),
        (DEBT, USDC_RESERVE, FarmKind::Debt),
    ] {
        let data = fork.account(&address(&reserve)).unwrap().data;
        let read = Reserve::new(&data).unwrap();
        let info = ReserveInfo::from_account_data(interface(reserve), &data).unwrap();
        // klend takes its own program's address for an oracle a reserve does not read.
        let oracle = |key: Option<solana_pubkey_v2::Pubkey>| {
            address(&key.map_or(KLEND_PROGRAM_ID, solana_pubkey_v2::Pubkey::to_bytes))
        };
        places.set(side.reserve, address(&reserve));
        places.set(side.pyth, oracle(info.pyth_oracle));
        places.set(
            side.switchboard_price,
            oracle(info.switchboard_price_oracle),
        );
        places.set(side.switchboard_twap, oracle(info.switchboard_twap_oracle));
        places.set(side.scope_prices, oracle(info.scope_prices));
        places.set(side.liquidity_mint, address(read.liquidity_mint()));
        places.set(side.liquidity_vault, address(read.liquidity_supply_vault()));
        places.set(
            side.reserve_collateral_mint,
            address(read.collateral_mint()),
        );
        places.set(
            side.reserve_collateral_vault,
            address(read.collateral_supply_vault()),
        );
        // A side without a farm takes klend's address for both of its farm accounts.
        let (farm, user_state) =
            read.farm(kind)
                .map_or((KLEND_PROGRAM_ID, KLEND_PROGRAM_ID), |farm| {
                    let user_state =
                        pda::farms_user_state(&interface(*farm), &interface(obligation));
                    (*farm, user_state.0.to_bytes())
                });
        places.set(side.reserve_farm, address(&farm));
        places.set(side.obligation_farm, address(&user_state));
        places.set(
            side.token_account,
            fork.token_account(&account, &address(read.liquidity_mint()))
                .unwrap(),
        );
        if kind == FarmKind::Debt {
            places.set("debt_fee_vault", address(read.liquidity_fee_vault()));
        }
    }
    places
}
