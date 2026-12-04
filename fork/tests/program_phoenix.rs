//! The program's Phoenix adapter (`venues::phoenix`) against Phoenix's mainnet programs.
//!
//! The host tests compare what the adapter's operations send with Phoenix's SDK; these
//! send it. Each operation runs on the host with the program's test harness
//! (`programs/ballast/tests/phoenix/host.rs`), on the fork's own accounts, and the
//! instruction it writes into its CPI buffers goes to the fork at the top level. On chain
//! the Ballast account is a program address that signs through the program's CPIs; here a
//! keypair stands in for it: its address holds the Ballast account's data, owned by the
//! program, and the keypair signs where the program's seeds would. The adapter's reader
//! decodes Hawkeye's views of the same trader, compared field by field with the SDK's
//! decoding.
//!
//! Like the other fork tests, these need the mainnet snapshot (`make fork-test`).
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    missing_docs
)]

#[path = "../../programs/ballast/tests/phoenix/host.rs"]
mod host;

mod common;

use std::iter;
use std::mem::{offset_of, size_of};
use std::time::Duration;

use ballast_fork::{
    AccountMeta, Address, Fork, ForkError, Instruction, Keypair, PhoenixMarket, PhoenixTrader,
    Receipt, Signer as _, keypair, phoenix::Side,
};
use ballast_program::env::Syscalls;
use ballast_program::venues::phoenix::accounts::{
    Crank, Deposit, Ember, Market, Register, TRADER_DISCRIMINANT, TRADER_HEADER_LEN, Views,
    Withdraw, check_trader_account,
};
use ballast_program::venues::phoenix::address::{
    ACTIVE_TRADER_BUFFER, EMBER, EMBER_STATE, EMBER_VAULT, ETERNAL, GLOBAL_CONFIG,
    GLOBAL_TRADER_INDEX, GLOBAL_VAULT, HAWKEYE, LOG_AUTHORITY, MAX_POSITIONS, PERP_ASSET_MAP,
    PHOENIX_USDC_MINT, SPL_TOKEN, SYSTEM_PROGRAM, TRADER_PDA_INDEX, TRADER_SEED, TRADER_SUBACCOUNT,
    USDC_MINT, WITHDRAW_QUEUE,
};
use ballast_program::venues::phoenix::cpi::{self, Withdrawal};
use ballast_program::venues::phoenix::margin::{self, AssetMargin, Margin, RETURN_VERSION};
use ballast_program::venues::phoenix::{PhoenixConfig, PhoenixError};
use common::fork;
use host::{Account, Accounts, Sent, ballast_account, capture};
use phoenix_rise_accounts::trader::TraderHeader;
use phoenix_rise_ix::hawkeye::{
    HawkeyeReturnData, ViewAssetReturn, ViewMarginReturn, decode_hawkeye_return_data,
};
use phoenix_rise_ix::limit_order::{LimitOrderParams, create_place_limit_order_ix};
use pinocchio::account_info::AccountInfo;
use pinocchio::pubkey::Pubkey;
use solana_compute_budget_interface::ComputeBudgetInstruction;

/// One dollar: one USDC in its smallest unit, and one quote lot.
const DOLLAR: u64 = 1_000_000;
/// What the Ballast account wraps and deposits.
const DEPOSIT: u64 = 1_000 * DOLLAR;
/// What its owner holds, for the trader account's rent.
const OWNER_LAMPORTS: u64 = 10_000_000_000;
/// A trader account with room for `MAX_POSITIONS` positions.
const TRADER_ACCOUNT_LEN: usize = 1_520;
/// Orders match against the book, whose depth sets what they cost.
const ORDER_COMPUTE_UNITS: u32 = 1_400_000;
/// The markets the Ballast account pins, in its configuration's order.
const SYMBOLS: [&str; 3] = ["SOL", "ETH", "BTC"];

fn address(key: &Pubkey) -> Address {
    Address::new_from_array(*key)
}

/// The instruction `sent` to `program`, as a transaction carries it.
fn instruction(program: &Pubkey, sent: &Sent) -> Instruction {
    Instruction {
        program_id: address(program),
        accounts: sent
            .accounts
            .iter()
            .map(|meta| AccountMeta {
                pubkey: address(&meta.key),
                is_signer: meta.signer,
                is_writable: meta.writable,
            })
            .collect(),
        data: sent.data.clone(),
    }
}

/// Lays out `ballast` and `venue` as the program receives them, and hands them to `run`.
fn parsed<R>(
    ballast: &Account,
    venue: &[Account],
    run: impl FnOnce(&AccountInfo, &[AccountInfo]) -> R,
) -> R {
    let all: Vec<Account> = iter::once(ballast).chain(venue).cloned().collect();
    let accounts = Accounts::new(&all);
    let (ballast, venue) = accounts.infos().split_first().unwrap();
    run(ballast, venue)
}

/// The logs of a transaction Phoenix refused.
fn phoenix_error(result: Result<impl std::fmt::Debug, ForkError>) -> Vec<String> {
    match result {
        Err(ForkError::Transaction { logs, .. }) => logs,
        other => panic!("expected Phoenix to refuse, got {other:?}"),
    }
}

fn logged(logs: &[String], text: &str) -> bool {
    logs.iter().any(|line| line.contains(text))
}

/// The SDK's decoding of a margin view.
fn sdk_margin(data: &[u8]) -> ViewMarginReturn {
    match decode_hawkeye_return_data(data).unwrap() {
        HawkeyeReturnData::Margin(view) => view,
        other => panic!("not a margin view: {other:?}"),
    }
}

/// The SDK's decoding of an asset view.
fn sdk_asset(data: &[u8]) -> ViewAssetReturn {
    match decode_hawkeye_return_data(data).unwrap() {
        HawkeyeReturnData::Asset(view) => view,
        other => panic!("not an asset view: {other:?}"),
    }
}

/// What the adapter reads from the SDK's margin view, field by field.
fn read_as_the_sdk(view: &ViewMarginReturn) -> Margin {
    assert_eq!(view.version, RETURN_VERSION);
    assert!(view.is_liquidatable <= 1, "{view:?}");
    Margin {
        position_count: view.position_count,
        risk_state: view.risk_state,
        risk_tier: view.risk_tier,
        is_liquidatable: view.is_liquidatable == 1,
        collateral: view.collateral_quote_lots,
        effective_collateral: view.effective_collateral_quote_lots,
        free_collateral: view.free_collateral_quote_lots,
        withdrawable: view.withdrawable_collateral_quote_lots,
        initial: view.initial_margin_quote_lots,
        maintenance: view.maintenance_margin_quote_lots,
        cancel: view.cancel_margin_quote_lots,
        backstop: view.backstop_margin_quote_lots,
        high_risk: view.high_risk_margin_quote_lots,
        unrealized_pnl: view.unrealized_pnl_quote_lots,
        discounted_unrealized_pnl: view.discounted_unrealized_pnl_quote_lots,
        unsettled_funding: view.unsettled_funding_quote_lots,
    }
}

/// What the adapter reads from the SDK's asset view, field by field.
fn asset_as_the_sdk(view: &ViewAssetReturn) -> AssetMargin {
    assert_eq!(view.version, RETURN_VERSION);
    assert!(view.has_position_or_orders <= 1, "{view:?}");
    AssetMargin {
        asset_id: view.asset_id,
        has_position_or_orders: view.has_position_or_orders == 1,
        risk_state: view.risk_state,
        risk_tier: view.risk_tier,
        base_lots: view.base_lots,
        virtual_quote_lots: view.virtual_quote_lots,
        mark_price_ticks: view.mark_price_ticks,
        entry_price: view.entry_price_quote_lots_per_base_lot,
        position_value: view.position_value_quote_lots,
        unrealized_pnl: view.unrealized_pnl_quote_lots,
        discounted_unrealized_pnl: view.discounted_unrealized_pnl_quote_lots,
        unsettled_funding: view.unsettled_funding_quote_lots,
        initial: view.initial_margin_quote_lots,
        maintenance: view.maintenance_margin_quote_lots,
        cancel: view.cancel_margin_quote_lots,
        backstop: view.backstop_margin_quote_lots,
        high_risk: view.high_risk_margin_quote_lots,
    }
}

/// A Ballast account on the fork, at the address of a keypair that stands in for its
/// program address.
struct Ballast {
    fork: Fork,
    /// Signs where the Ballast account's seeds would.
    wallet: Keypair,
    owner: Keypair,
    /// The trader account Phoenix registers for the wallet.
    trader: Address,
    /// The pinned markets, in the configuration's order.
    markets: Vec<PhoenixMarket>,
}

impl Ballast {
    /// A Ballast account of `name` with Phoenix opened on `SYMBOLS`' markets, and no trader
    /// account registered yet.
    fn new(name: &str) -> Self {
        let mut fork = fork();
        let wallet = keypair(&format!("{name}: the Ballast account"));
        let owner = keypair(&format!("{name}: its owner"));
        let (trader, _) = Address::find_program_address(
            &[
                TRADER_SEED,
                wallet.pubkey().as_ref(),
                &[TRADER_PDA_INDEX, TRADER_SUBACCOUNT],
            ],
            &address(&ETERNAL),
        );
        let markets: Vec<PhoenixMarket> = SYMBOLS
            .iter()
            .map(|symbol| fork.phoenix().market(symbol).unwrap())
            .collect();
        let pinned: Vec<_> = markets
            .iter()
            .map(|market| {
                ballast_program::venues::phoenix::PhoenixMarket::new(
                    market.orderbook.to_bytes(),
                    market.splines.to_bytes(),
                    market.asset_id,
                )
            })
            .collect();
        let config = PhoenixConfig::new(trader.to_bytes(), &pinned).unwrap();
        let state = ballast_account(
            wallet.pubkey().to_bytes(),
            owner.pubkey().to_bytes(),
            0,
            u8::MAX,
            Some(&config),
        );
        let rent = fork
            .svm()
            .minimum_balance_for_rent_exemption(state.data.len());
        fork.set_account(
            wallet.pubkey(),
            ballast_fork::Account {
                lamports: rent,
                data: state.data,
                owner: address(&ballast_program::ID),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
        fork.set_account(
            owner.pubkey(),
            ballast_fork::Account {
                lamports: OWNER_LAMPORTS,
                data: Vec::new(),
                owner: address(&SYSTEM_PROGRAM),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
        Self {
            fork,
            wallet,
            owner,
            trader,
            markets,
        }
    }

    /// A Ballast account of `name` whose trader account the adapter registered and
    /// funded: see [`Ballast::fund`].
    fn funded(name: &str) -> Self {
        let mut ballast = Self::new(name);
        ballast.register().unwrap();
        ballast.fund();
        ballast
    }

    /// Activates the trader account, as Phoenix's onboarder would, and has the adapter wrap
    /// `DEPOSIT` of USDC and deposit it.
    fn fund(&mut self) {
        let trader = self.phoenix_trader();
        self.fork.phoenix().activate(&trader).unwrap();
        let wallet = self.wallet.pubkey();
        self.fork
            .set_token_balance(&wallet, &address(&USDC_MINT), DEPOSIT)
            .unwrap();
        self.wrap(DEPOSIT);
        self.deposit(DEPOSIT);
    }

    fn phoenix_trader(&self) -> PhoenixTrader {
        PhoenixTrader {
            address: self.trader,
            authority: self.wallet.pubkey(),
        }
    }

    fn market(&self, symbol: &str) -> &PhoenixMarket {
        self.markets
            .iter()
            .find(|market| market.symbol == symbol)
            .unwrap()
    }

    /// The fork's account at `key` as an instruction receives it, read-only: an empty
    /// account of the System program if there is none.
    fn get(&self, key: &Pubkey) -> Account {
        self.fork.account(&address(key)).map_or_else(
            || Account {
                lamports: 0,
                ..Account::new(*key, SYSTEM_PROGRAM, Vec::new())
            },
            |account| Account {
                executable: account.executable,
                lamports: account.lamports,
                ..Account::new(*key, account.owner.to_bytes(), account.data)
            },
        )
    }

    /// The Ballast account, from the fork.
    fn account(&self) -> Account {
        self.get(&self.wallet.pubkey().to_bytes())
    }

    /// The wallet's associated token account for `mint`, created empty if missing.
    fn token_account(&mut self, mint: &Pubkey) -> Pubkey {
        let wallet = self.wallet.pubkey();
        let balance = self.balance(mint);
        self.fork
            .set_token_balance(&wallet, &address(mint), balance)
            .unwrap()
            .to_bytes()
    }

    fn balance(&self, mint: &Pubkey) -> u64 {
        self.fork
            .token_balance(&self.wallet.pubkey(), &address(mint))
            .unwrap()
    }

    fn collateral(&mut self) -> i64 {
        let trader = self.phoenix_trader();
        self.fork.phoenix().collateral(&trader).unwrap()
    }

    fn position(&mut self, symbol: &str) -> i64 {
        let trader = self.phoenix_trader();
        self.fork.phoenix().position(&trader, symbol).unwrap()
    }

    fn mark(&mut self, symbol: &str) -> u64 {
        self.fork.phoenix().mark_price(symbol).unwrap().ticks
    }

    /// Sends `instructions`, signed by the wallet.
    fn try_send(&mut self, instructions: &[Instruction]) -> Result<Receipt, ForkError> {
        let wallet = self.wallet.insecure_clone();
        self.fork.send_signed(instructions, &[&wallet])
    }

    fn send(&mut self, instructions: &[Instruction]) -> Receipt {
        self.try_send(instructions).unwrap()
    }

    /// The adapter's registration of the trader account, as a transaction carries it.
    fn registration(&self) -> Instruction {
        let venue = [
            self.get(&ETERNAL),
            self.get(&LOG_AUTHORITY),
            self.get(&GLOBAL_CONFIG),
            self.get(&self.owner.pubkey().to_bytes())
                .signer()
                .writable(),
            self.get(&self.trader.to_bytes()).writable(),
            self.get(&SYSTEM_PROGRAM),
        ];
        let sent = parsed(&self.account(), &venue, |ballast, venue| {
            let accounts = Register::new(ballast, venue).unwrap();
            let (result, sent) = capture(ballast, |buffers| cpi::register(&accounts, buffers));
            result.unwrap();
            sent
        });
        instruction(&ETERNAL, &sent)
    }

    /// Registers the trader account, signed by the owner, who pays the rent.
    fn register(&mut self) -> Result<Receipt, ForkError> {
        let registration = self.registration();
        let owner = self.owner.insecure_clone();
        self.fork.send_signed(&[registration], &[&owner])
    }

    /// Ember's accounts for the wallet, in the adapter's order.
    fn ember_accounts(&mut self) -> Vec<Account> {
        let usdc = self.token_account(&USDC_MINT);
        let collateral = self.token_account(&PHOENIX_USDC_MINT);
        vec![
            self.get(&EMBER),
            self.get(&EMBER_STATE),
            self.get(&USDC_MINT),
            self.get(&PHOENIX_USDC_MINT).writable(),
            self.get(&usdc).writable(),
            self.get(&collateral).writable(),
            self.get(&EMBER_VAULT).writable(),
            self.get(&SPL_TOKEN),
        ]
    }

    fn wrap(&mut self, amount: u64) -> Receipt {
        let venue = self.ember_accounts();
        let sent = parsed(&self.account(), &venue, |ballast, venue| {
            let accounts = Ember::new(ballast, venue).unwrap();
            let (result, sent) = capture(ballast, |buffers| {
                cpi::wrap_usdc(&accounts, amount, buffers)
            });
            result.unwrap();
            sent
        });
        self.send(&[instruction(&EMBER, &sent)])
    }

    fn unwrap(&mut self, amount: u64) -> Receipt {
        let venue = self.ember_accounts();
        let sent = parsed(&self.account(), &venue, |ballast, venue| {
            let accounts = Ember::new(ballast, venue).unwrap();
            let (result, sent) = capture(ballast, |buffers| {
                cpi::unwrap_usdc(&accounts, amount, buffers)
            });
            result.unwrap();
            sent
        });
        self.send(&[instruction(&EMBER, &sent)])
    }

    fn deposit(&mut self, amount: u64) -> Receipt {
        let collateral = self.token_account(&PHOENIX_USDC_MINT);
        let venue = [
            self.get(&ETERNAL),
            self.get(&LOG_AUTHORITY),
            self.get(&GLOBAL_CONFIG).writable(),
            self.get(&collateral).writable(),
            self.get(&self.trader.to_bytes()).writable(),
            self.get(&GLOBAL_VAULT).writable(),
            self.get(&SPL_TOKEN),
            self.get(&GLOBAL_TRADER_INDEX).writable(),
            self.get(&ACTIVE_TRADER_BUFFER).writable(),
        ];
        let sent = parsed(&self.account(), &venue, |ballast, venue| {
            let accounts = Deposit::new(ballast, venue).unwrap();
            let (result, sent) =
                capture(ballast, |buffers| cpi::deposit(&accounts, amount, buffers));
            result.unwrap();
            sent
        });
        self.send(&[instruction(&ETERNAL, &sent)])
    }

    /// The adapter's withdrawal of `amount`, as a transaction carries it.
    fn withdrawal(&mut self, amount: u64) -> Instruction {
        let collateral = self.token_account(&PHOENIX_USDC_MINT);
        let venue = [
            self.get(&ETERNAL),
            self.get(&LOG_AUTHORITY),
            self.get(&GLOBAL_CONFIG).writable(),
            self.get(&self.trader.to_bytes()).writable(),
            self.get(&PERP_ASSET_MAP).writable(),
            self.get(&GLOBAL_VAULT).writable(),
            self.get(&collateral).writable(),
            self.get(&SPL_TOKEN),
            self.get(&GLOBAL_TRADER_INDEX).writable(),
            self.get(&ACTIVE_TRADER_BUFFER).writable(),
            self.get(&WITHDRAW_QUEUE).writable(),
        ];
        let sent = parsed(&self.account(), &venue, |ballast, venue| {
            let accounts = Withdraw::new(ballast, venue).unwrap();
            let (result, sent) =
                capture(ballast, |buffers| cpi::withdraw(&accounts, amount, buffers));
            // Off-chain the call moves nothing, so the adapter reads a queued request.
            assert_eq!(result, Ok(Withdrawal::Queued));
            sent
        });
        instruction(&ETERNAL, &sent)
    }

    /// Withdraws `amount`, and reads what Phoenix did from the balance, as the adapter
    /// does.
    fn withdraw(&mut self, amount: u64) -> (Withdrawal, Receipt) {
        let withdrawal = self.withdrawal(amount);
        let before = self.balance(&PHOENIX_USDC_MINT);
        let receipt = self.send(&[withdrawal]);
        let after = self.balance(&PHOENIX_USDC_MINT);
        (Withdrawal::from_balances(before, after).unwrap(), receipt)
    }

    /// Runs the withdraw queue's crank for the Ballast account's request, signed by the
    /// fork's payer alone: anyone may.
    fn crank(&mut self) -> (Withdrawal, Receipt) {
        let collateral = self.token_account(&PHOENIX_USDC_MINT);
        let venue = [
            self.get(&ETERNAL),
            self.get(&LOG_AUTHORITY),
            self.get(&GLOBAL_CONFIG).writable(),
            self.get(&PERP_ASSET_MAP).writable(),
            self.get(&GLOBAL_VAULT).writable(),
            self.get(&GLOBAL_TRADER_INDEX).writable(),
            self.get(&ACTIVE_TRADER_BUFFER).writable(),
            self.get(&WITHDRAW_QUEUE).writable(),
            self.get(&SPL_TOKEN),
            self.get(&collateral).writable(),
            self.get(&self.trader.to_bytes()).writable(),
        ];
        let sent = parsed(&self.account(), &venue, |ballast, venue| {
            let accounts = Crank::new(ballast, venue).unwrap();
            let (result, sent) = capture(ballast, |buffers| {
                cpi::consume_withdraw_queue(&accounts, buffers)
            });
            assert_eq!(result, Ok(Withdrawal::Queued));
            sent
        });
        let before = self.balance(&PHOENIX_USDC_MINT);
        let receipt = self.fork.send(&[instruction(&ETERNAL, &sent)]).unwrap();
        let after = self.balance(&PHOENIX_USDC_MINT);
        (Withdrawal::from_balances(before, after).unwrap(), receipt)
    }

    /// The accounts of an order or a cancellation on `symbol`'s market.
    fn market_accounts(&self, symbol: &str) -> Vec<Account> {
        let market = self.market(symbol);
        vec![
            self.get(&ETERNAL),
            self.get(&LOG_AUTHORITY),
            self.get(&GLOBAL_CONFIG).writable(),
            self.get(&self.trader.to_bytes()).writable(),
            self.get(&PERP_ASSET_MAP).writable(),
            self.get(&GLOBAL_TRADER_INDEX).writable(),
            self.get(&ACTIVE_TRADER_BUFFER).writable(),
            self.get(&market.orderbook.to_bytes()).writable(),
            self.get(&market.splines.to_bytes()).writable(),
        ]
    }

    /// The adapter's reduce-only order of `lots` on `side` of `symbol`'s book, at prices no
    /// worse than `limit` ticks, as a transaction carries it.
    fn reduction(&self, symbol: &str, side: Side, lots: u64, limit: u64) -> Instruction {
        let sent = parsed(
            &self.account(),
            &self.market_accounts(symbol),
            |ballast, venue| {
                let accounts = Market::new(ballast, venue).unwrap();
                let (result, sent) = capture(ballast, |buffers| {
                    cpi::reduce(&accounts, side, lots, limit, buffers)
                });
                result.unwrap();
                sent
            },
        );
        instruction(&ETERNAL, &sent)
    }

    fn reduce(
        &mut self,
        symbol: &str,
        side: Side,
        lots: u64,
        limit: u64,
    ) -> Result<Receipt, ForkError> {
        let order = self.reduction(symbol, side, lots, limit);
        let budget = ComputeBudgetInstruction::set_compute_unit_limit(ORDER_COMPUTE_UNITS);
        self.try_send(&[budget, order])
    }

    fn cancel_all(&mut self, symbol: &str) -> Receipt {
        let sent = parsed(
            &self.account(),
            &self.market_accounts(symbol),
            |ballast, venue| {
                let accounts = Market::new(ballast, venue).unwrap();
                let (result, sent) =
                    capture(ballast, |buffers| cpi::cancel_all(&accounts, buffers));
                result.unwrap();
                sent
            },
        );
        self.send(&[instruction(&ETERNAL, &sent)])
    }

    fn view_accounts(&self) -> Vec<Account> {
        vec![
            self.get(&HAWKEYE),
            self.get(&ETERNAL),
            self.get(&GLOBAL_CONFIG),
            self.get(&GLOBAL_TRADER_INDEX),
            self.get(&ACTIVE_TRADER_BUFFER),
            self.get(&PERP_ASSET_MAP),
            self.get(&self.trader.to_bytes()),
        ]
    }

    /// Simulates the view the adapter sent, with the default compute budget, and returns
    /// Hawkeye's return data and what the view cost.
    fn view(&self, sent: &Sent) -> (Vec<u8>, u64) {
        let receipt = self.fork.simulate(&[instruction(&HAWKEYE, sent)]).unwrap();
        let (program, data) = receipt.return_data.unwrap();
        assert_eq!(program.to_bytes(), HAWKEYE);
        (data, receipt.compute_units)
    }

    /// The trader's margin view, as the adapter sends it.
    fn view_margin(&self) -> (Vec<u8>, u64) {
        let sent = parsed(&self.account(), &self.view_accounts(), |ballast, venue| {
            let accounts = Views::new(ballast, venue).unwrap();
            let (result, sent) = capture(ballast, |buffers| {
                cpi::view_margin(&accounts, buffers, &Syscalls)
            });
            // Off-chain no view returns anything.
            assert_eq!(result, Err(PhoenixError::MissingReturnData.into()));
            sent
        });
        self.view(&sent)
    }

    /// The trader's view of `asset_id`, as the adapter sends it.
    fn view_asset(&self, asset_id: u32) -> (Vec<u8>, u64) {
        let sent = parsed(&self.account(), &self.view_accounts(), |ballast, venue| {
            let accounts = Views::new(ballast, venue).unwrap();
            let (result, sent) = capture(ballast, |buffers| {
                cpi::view_asset(&accounts, asset_id, buffers, &Syscalls)
            });
            assert_eq!(result, Err(PhoenixError::MissingReturnData.into()));
            sent
        });
        self.view(&sent)
    }

    /// The pinned markets' views, decoded by the adapter and by the SDK.
    fn asset_views(&self) -> Vec<(AssetMargin, ViewAssetReturn)> {
        self.markets
            .iter()
            .map(|market| {
                let (data, _) = self.view_asset(market.asset_id);
                let asset = margin::decode_asset(&data, market.asset_id).unwrap();
                (asset, sdk_asset(&data))
            })
            .collect()
    }

    /// Opens or adds to a position of `lots` on `side` of `symbol` with Phoenix's SDK.
    fn trade(&mut self, symbol: &str, side: Side, lots: u64) {
        let trader = self.phoenix_trader();
        let wallet = self.wallet.insecure_clone();
        self.fork
            .phoenix()
            .market_order(&trader, &wallet, symbol, side, lots)
            .unwrap();
    }

    /// The base lots of `symbol` worth `leverage` times the collateral at the mark price.
    fn lots_for(&mut self, symbol: &str, leverage: u64) -> u64 {
        let collateral = u64::try_from(self.collateral()).unwrap();
        let mark = self.mark(symbol);
        collateral * leverage / (mark * self.market(symbol).tick_size)
    }
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_adapters_addresses_are_the_forks() {
    let fork = fork();
    for (name, key) in [
        ("phoenix_eternal", ETERNAL),
        ("phoenix_hawkeye", HAWKEYE),
        ("phoenix_ember", EMBER),
        ("spl_token", SPL_TOKEN),
        ("phoenix.global_config", GLOBAL_CONFIG),
        ("phoenix.perp_asset_map", PERP_ASSET_MAP),
        ("phoenix.global_trader_index", GLOBAL_TRADER_INDEX),
        ("phoenix.active_trader_buffer", ACTIVE_TRADER_BUFFER),
        ("phoenix.withdraw_queue", WITHDRAW_QUEUE),
        ("phoenix.global_vault", GLOBAL_VAULT),
        ("phoenix.collateral_mint", PHOENIX_USDC_MINT),
        ("phoenix.ember_state", EMBER_STATE),
        ("phoenix.ember_vault", EMBER_VAULT),
        ("tokens.usdc_mint", USDC_MINT),
    ] {
        assert_eq!(fork.address(name).unwrap().to_bytes(), key, "{name}");
        assert!(fork.account(&address(&key)).is_some(), "{name}");
    }
    let owner = |key: &Pubkey| fork.account(&address(key)).unwrap().owner.to_bytes();
    // Phoenix's exchange accounts are Eternal's.
    for key in [
        GLOBAL_CONFIG,
        PERP_ASSET_MAP,
        GLOBAL_TRADER_INDEX,
        ACTIVE_TRADER_BUFFER,
        WITHDRAW_QUEUE,
    ] {
        assert_eq!(owner(&key), ETERNAL);
    }
    // Both mints and both vaults are the SPL Token program's, as the adapter's token
    // checks expect.
    for key in [USDC_MINT, PHOENIX_USDC_MINT, GLOBAL_VAULT, EMBER_VAULT] {
        assert_eq!(owner(&key), SPL_TOKEN);
    }
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_adapter_registers_a_trader_account_its_checks_accept() {
    let mut ballast = Ballast::new("registering");
    ballast.register().unwrap();

    // Phoenix created the trader account the configuration pins, for the Ballast account,
    // with room for the adapter's positions; the owner paid its rent.
    let account = ballast.fork.account(&ballast.trader).unwrap();
    let rent = ballast
        .fork
        .svm()
        .minimum_balance_for_rent_exemption(TRADER_ACCOUNT_LEN);
    assert_eq!(account.owner.to_bytes(), ETERNAL);
    assert_eq!(account.data.len(), TRADER_ACCOUNT_LEN);
    assert_eq!(account.lamports, rent);
    let owner = ballast.fork.account(&ballast.owner.pubkey()).unwrap();
    assert_eq!(owner.lamports, OWNER_LAMPORTS - rent);
    let header = TraderHeader::try_read_from_account_bytes(&account.data).unwrap();
    assert_eq!(header.authority(), &ballast.wallet.pubkey().to_bytes());
    assert_eq!(header.key(), &ballast.trader.to_bytes());
    assert_eq!(u64::from(header.max_positions()), MAX_POSITIONS);
    assert_eq!(
        (header.trader_pda_index, header.trader_subaccount_index),
        (TRADER_PDA_INDEX, TRADER_SUBACCOUNT)
    );

    // The header is where the adapter reads it.
    assert_eq!(size_of::<TraderHeader>(), TRADER_HEADER_LEN);
    assert_eq!(account.data[..8], TRADER_DISCRIMINANT);
    let authority_at = offset_of!(TraderHeader, authority);
    let pda_index_at = offset_of!(TraderHeader, trader_pda_index);
    let subaccount_at = offset_of!(TraderHeader, trader_subaccount_index);
    assert_eq!((authority_at, pda_index_at, subaccount_at), (56, 154, 155));
    let trader = ballast.get(&ballast.trader.to_bytes());
    let wallet = ballast.wallet.pubkey().to_bytes();
    let check = |account: &Account| {
        let accounts = Accounts::new(std::slice::from_ref(account));
        check_trader_account(&accounts.infos()[0], &wallet)
    };
    assert_eq!(check(&trader), Ok(()));
    for at in [0, authority_at, pda_index_at, subaccount_at] {
        let mut changed = trader.clone();
        changed.data[at] ^= 1;
        assert_eq!(
            check(&changed),
            Err(PhoenixError::NotTheTrader.into()),
            "byte {at}"
        );
    }

    // Phoenix refuses to register it twice.
    let logs = phoenix_error(ballast.register());
    assert!(logged(&logs, "AccountAlreadyInitialized"), "{logs:#?}");
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_trader_account_someone_else_registered_still_serves_the_ballast_account() {
    let mut ballast = Ballast::new("registered by someone else");
    // Phoenix asks no signature of the authority: the fork's payer registers the Ballast
    // account's trader account first, with the SDK's room for 128 positions.
    let trader = ballast
        .fork
        .phoenix()
        .register(ballast.wallet.pubkey())
        .unwrap();
    assert_eq!(trader.address, ballast.trader);
    let logs = phoenix_error(ballast.register());
    assert!(logged(&logs, "AccountAlreadyInitialized"), "{logs:#?}");

    // It is the Ballast account's all the same: it passes the adapter's checks, and the
    // adapter funds it.
    let account = ballast.get(&ballast.trader.to_bytes());
    let header = TraderHeader::try_read_from_account_bytes(&account.data).unwrap();
    assert_eq!(header.max_positions(), 128);
    let accounts = Accounts::new(std::slice::from_ref(&account));
    let wallet = ballast.wallet.pubkey().to_bytes();
    assert_eq!(check_trader_account(&accounts.infos()[0], &wallet), Ok(()));
    ballast.fund();
    assert_eq!(ballast.collateral(), i64::try_from(DEPOSIT).unwrap());
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_adapter_wraps_and_deposits_one_quote_lot_per_base_unit() {
    let mut ballast = Ballast::funded("depositing");
    // Ember wrapped one for one, and Phoenix credits a quote lot for each base unit.
    assert_eq!(ballast.balance(&USDC_MINT), 0);
    assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), 0);
    let deposit = i64::try_from(DEPOSIT).unwrap();
    assert_eq!(ballast.collateral(), deposit);

    let (data, _) = ballast.view_margin();
    let margin = margin::decode_margin(&data).unwrap();
    assert_eq!(margin, read_as_the_sdk(&sdk_margin(&data)));
    assert_eq!(margin.position_count, 0);
    assert_eq!(margin.collateral, deposit);
    let health = margin::trading_health(&margin, iter::empty()).unwrap();
    assert_eq!(health.equity().micros(), deposit);
    assert_eq!(health.withdrawable().micros(), deposit);
    assert_eq!(health.notional().micros(), 0);
    assert_eq!(health.maintenance().micros(), 0);
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn the_reader_decodes_hawkeyes_views_as_phoenixs_sdk_does() {
    let mut ballast = Ballast::funded("viewed");
    let eth = ballast.lots_for("ETH", 3);
    ballast.trade("ETH", Side::Ask, eth);
    let sol = ballast.lots_for("SOL", 1);
    ballast.trade("SOL", Side::Bid, sol);

    let (data, _) = ballast.view_margin();
    let margin = margin::decode_margin(&data).unwrap();
    let sdk = sdk_margin(&data);
    assert_eq!(margin, read_as_the_sdk(&sdk));
    assert_eq!(margin.position_count, 2);
    let assets = ballast.asset_views();
    for (asset, sdk) in &assets {
        assert_eq!(*asset, asset_as_the_sdk(sdk));
    }
    // The positions are the trader account's, valued at base lots × mark price × tick
    // size; the pinned markets carry all of the margin.
    for ((asset, _), symbol) in assets.iter().zip(SYMBOLS) {
        assert_eq!(asset.base_lots, ballast.position(symbol), "{symbol}");
        let tick_size = ballast.market(symbol).tick_size;
        assert_eq!(
            i128::from(asset.position_value),
            i128::from(asset.base_lots)
                * i128::from(asset.mark_price_ticks)
                * i128::from(tick_size),
            "{symbol}"
        );
    }
    let sides: Vec<i64> = assets
        .iter()
        .map(|(asset, _)| asset.base_lots.signum())
        .collect();
    assert_eq!(sides, [1, -1, 0]);
    let initial: u64 = assets
        .iter()
        .map(|(_, sdk)| sdk.initial_margin_quote_lots)
        .sum();
    let maintenance: u64 = assets
        .iter()
        .map(|(_, sdk)| sdk.maintenance_margin_quote_lots)
        .sum();
    assert_eq!(initial, sdk.initial_margin_quote_lots);
    assert_eq!(maintenance, sdk.maintenance_margin_quote_lots);

    // The health is Phoenix's figures in micro-dollars, each rounded the safe way: at one
    // micro-dollar per quote lot, exactly.
    let views: Vec<AssetMargin> = assets.iter().map(|(asset, _)| *asset).collect();
    let health = margin::trading_health(&margin, &views).unwrap();
    let notional: i128 = assets
        .iter()
        .map(|(_, sdk)| i128::from(sdk.position_value_quote_lots).abs())
        .sum();
    let read = [
        health.equity(),
        health.withdrawable(),
        health.maintenance(),
        health.initial(),
        health.notional(),
    ]
    .map(|usd| i128::from(usd.micros()));
    let [equity, withdrawable, maintenance, initial, total] = read;
    assert!(equity <= i128::from(sdk.effective_collateral_quote_lots));
    assert!(withdrawable <= i128::from(sdk.withdrawable_collateral_quote_lots));
    assert!(maintenance >= i128::from(sdk.maintenance_margin_quote_lots));
    assert!(initial >= i128::from(sdk.initial_margin_quote_lots));
    assert!(total >= notional);
    assert_eq!(
        read,
        [
            i128::from(sdk.effective_collateral_quote_lots),
            i128::from(sdk.withdrawable_collateral_quote_lots),
            i128::from(sdk.maintenance_margin_quote_lots),
            i128::from(sdk.initial_margin_quote_lots),
            notional,
        ]
    );
    // Without a market the account holds, the health is refused.
    assert_eq!(
        margin::trading_health(&margin, &views[1..]),
        Err(PhoenixError::UnpinnedPosition.into())
    );
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_reduction_only_ever_reduces_the_position() {
    let mut ballast = Ballast::funded("reducing");
    let opened = ballast.lots_for("ETH", 3);
    ballast.trade("ETH", Side::Ask, opened);
    let eth = ballast.market("ETH").asset_id;
    let (data, _) = ballast.view_asset(eth);
    let short = margin::decode_asset(&data, eth).unwrap();
    assert!(short.base_lots < 0, "{short:?}");
    assert_eq!(short.base_lots, ballast.position("ETH"));
    let side = short.reducing_side().unwrap();
    assert_eq!(side, Side::Bid);
    let mark = ballast.mark("ETH");
    let limit = mark * 105 / 100;

    // Buying back half the short, at most 5% above the mark price.
    let half = short.base_lots.unsigned_abs() / 2;
    ballast.reduce("ETH", side, half, limit).unwrap();
    let rest = short.base_lots + i64::try_from(half).unwrap();
    assert_eq!(ballast.position("ETH"), rest);

    // At a limit the book does not reach, the order succeeds and fills nothing: only the
    // position tells.
    ballast.reduce("ETH", side, half, mark / 2).unwrap();
    assert_eq!(ballast.position("ETH"), rest);

    // On the other side the order would add to the position: Phoenix refuses it.
    let logs = phoenix_error(ballast.reduce("ETH", Side::Ask, 1, mark / 2));
    assert!(
        logged(&logs, "OrderReduceOnlyIncreaseExposure"),
        "{logs:#?}"
    );

    // Twice what is left: the order closes the position and goes no further.
    ballast
        .reduce("ETH", side, 2 * rest.unsigned_abs(), limit)
        .unwrap();
    assert_eq!(ballast.position("ETH"), 0);

    // Without a position any order would open one: Phoenix refuses it too.
    let logs = phoenix_error(ballast.reduce("ETH", side, 1, limit));
    assert!(
        logged(&logs, "OrderReduceOnlyIncreaseExposure"),
        "{logs:#?}"
    );
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn cancel_all_cancels_the_resting_orders_of_a_market() {
    let mut ballast = Ballast::funded("cancelling");
    let sol = ballast.market("SOL").clone();
    let mark = ballast.mark("SOL");
    // A bid far below the mark price: it rests on the book.
    let order = LimitOrderParams::builder()
        .trader(ballast.wallet.pubkey())
        .trader_account(ballast.trader)
        .perp_asset_map(address(&PERP_ASSET_MAP))
        .orderbook(sol.orderbook)
        .spline_collection(sol.splines)
        .global_trader_index(vec![address(&GLOBAL_TRADER_INDEX)])
        .active_trader_buffer(vec![address(&ACTIVE_TRADER_BUFFER)])
        .side(Side::Bid)
        .price_in_ticks(mark / 2)
        .num_base_lots(100)
        .symbol("SOL")
        .post_only(false)
        .build()
        .unwrap();
    let order = create_place_limit_order_ix(order).unwrap();
    let budget = ComputeBudgetInstruction::set_compute_unit_limit(ORDER_COMPUTE_UNITS);
    ballast.send(&[budget, order.into()]);
    let resting = |ballast: &Ballast| {
        let (data, _) = ballast.view_asset(sol.asset_id);
        margin::decode_asset(&data, sol.asset_id).unwrap()
    };
    let before = resting(&ballast);
    assert!(before.has_position_or_orders, "{before:?}");
    assert!(before.initial > 0 && before.maintenance > 0, "{before:?}");
    assert_eq!(before.base_lots, 0);

    ballast.cancel_all("SOL");
    let after = resting(&ballast);
    assert!(!after.has_position_or_orders, "{after:?}");
    assert_eq!((after.initial, after.maintenance), (0, 0));
}

#[test]
#[ignore = "needs the mainnet snapshot: make fork-test"]
fn a_withdrawal_is_paid_or_queued_and_the_crank_pays_it() {
    let mut ballast = Ballast::funded("withdrawing");
    let trader = ballast.phoenix_trader();

    // More than Phoenix lets the trader withdraw: it refuses, whatever the budget.
    let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
    for budget in [0, limits.max_budget] {
        ballast.fork.phoenix().set_withdraw_budget(budget).unwrap();
        let too_much = ballast.withdrawal(DEPOSIT + 1);
        let logs = phoenix_error(ballast.try_send(&[too_much]));
        assert!(
            logged(&logs, "insufficient withdrawable collateral"),
            "{logs:#?}"
        );
    }

    // Within the budget, Phoenix pays at once.
    let paid = 100 * DOLLAR;
    let (withdrawal, _) = ballast.withdraw(paid);
    assert_eq!(withdrawal, Withdrawal::Paid(paid));
    assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), paid);
    let collateral = ballast.collateral();
    assert_eq!(collateral, i64::try_from(DEPOSIT - paid).unwrap());

    // Without budget it queues the request and pays nothing, and so does the crank.
    ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
    let queued = 10 * DOLLAR;
    let (withdrawal, _) = ballast.withdraw(queued);
    assert_eq!(withdrawal, Withdrawal::Queued);
    let request = ballast.fork.phoenix().queued_withdrawal(&trader).unwrap();
    assert_eq!(request, Some(queued));
    let (crank, _) = ballast.crank();
    assert_eq!(crank, Withdrawal::Queued);

    // Once the budget has refilled, the crank pays the request, and the enqueueing fee
    // comes out of the collateral.
    let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
    let slots = (queued + limits.enqueueing_fee).div_ceil(limits.replenish_per_slot) + 1;
    ballast
        .fork
        .warp(Duration::from_millis(slots * 400))
        .unwrap();
    ballast.fork.phoenix().restamp().unwrap();
    let (crank, _) = ballast.crank();
    assert_eq!(crank, Withdrawal::Paid(queued));
    let request = ballast.fork.phoenix().queued_withdrawal(&trader).unwrap();
    assert_eq!(request, None);
    let fee = i64::try_from(queued + limits.enqueueing_fee).unwrap();
    assert_eq!(ballast.collateral(), collateral - fee);

    // Ember unwraps what came back, one for one.
    ballast.unwrap(paid + queued);
    assert_eq!(ballast.balance(&PHOENIX_USDC_MINT), 0);
    assert_eq!(ballast.balance(&USDC_MINT), paid + queued);
}
