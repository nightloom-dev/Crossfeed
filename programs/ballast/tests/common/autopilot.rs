//! The autopilot's permissionless instructions as the program receives them on the host
//! (ADR 0009): an account with both venues open and its token accounts the associated ones;
//! the USDC reserve lending the USDC Phoenix takes, refreshed with every price check and far
//! from its limits; the instructions sysvar of the transaction; Phoenix's withdraw queue as
//! Phoenix writes it; the token account that holds a queued withdrawal's payout; Phoenix's
//! perp asset map, with the markets' oracle prices a reduction reads; and what Hawkeye's views
//! return before and after the action.
//!
//! A remedy's accounts are built by name from the groups that list them, each the first
//! group's, as the program merges its lists ([`by_name`]). The places of markets the
//! configuration does not pin hold this program, read-only, as the runtime passes it.
//!
//! Off-chain a CPI does nothing: a borrow pays nothing in and a deposit takes nothing out, so
//! the amounts a remedy measures are zero, and the venues' health after is what klend's
//! accounts and the queued views hold.

use std::collections::HashMap;

use ballast_program::instruction::{AccountSpec, Tag};
use ballast_program::state::{
    AutopilotWithdrawal, BallastAccount, PendingSettings, PendingWithdrawal,
};
use ballast_program::token::ASSOCIATED_TOKEN_ID;
use ballast_program::venues::kamino::{PriceChecks, SYSVAR_INSTRUCTIONS_ID};
use ballast_program::venues::phoenix::address::{
    ETERNAL, PHOENIX_USDC_MINT, SPL_TOKEN, USDC_MINT, WITHDRAW_QUEUE,
};
use ballast_program::venues::phoenix::asset_map::Oracles;
use ballast_program::venues::phoenix::queue::{QUEUE_DISCRIMINANT, QUEUE_LEN};
use ballast_program::venues::phoenix::{MAX_MARKETS, PhoenixConfig};
use klend_interface::state::{PodU128, Reserve};
use phoenix_rise_ix::hawkeye::{ViewAssetReturn, ViewMarginReturn};
use pinocchio::pubkey::Pubkey;
use solana_address::Address;
use solana_instruction::{BorrowedAccountMeta, BorrowedInstruction};

use super::fixtures::{ACCOUNT, ballast_with, event_authority, program, settings, state};
use super::kamino::{self, DOLLAR, HEALTHY, ReserveKeys, USDC, Values};
use super::phoenix::{self, MARKETS, Market, PHOENIX_USDC_HELD, TRADER, USDC_HELD};
use super::{Account, TestEnv};

/// Whoever calls a remedy: a keeper's wallet.
pub const KEEPER: Pubkey = [0x4B; 32];

/// The keeper, signing.
pub fn keeper() -> Account {
    Account::wallet(KEEPER).signer()
}

/// The account's associated token account of `mint`, as the Solana SDK finds it.
pub fn associated(mint: &Pubkey) -> Pubkey {
    let (address, _) = Address::find_program_address(
        &[&ACCOUNT, &SPL_TOKEN, mint],
        &Address::new_from_array(ASSOCIATED_TOKEN_ID),
    );
    address.to_bytes()
}

/// The account's associated token account of USDC, holding what the fixtures hold.
pub fn usdc_account() -> Account {
    Account::token(associated(&USDC_MINT), USDC_MINT, ACCOUNT, USDC_HELD)
}

/// The account's associated token account of Phoenix's wrapped USDC, holding what the
/// fixtures hold.
pub fn phoenix_usdc_account() -> Account {
    payout_account(PHOENIX_USDC_HELD)
}

/// A token account of Phoenix's wrapped USDC at `key`, the account's, holding `held`: where the
/// crank may pay a queued withdrawal.
pub fn wrapped_usdc_at(key: Pubkey, held: u64) -> Account {
    Account::token(key, PHOENIX_USDC_MINT, ACCOUNT, held)
}

/// The account's associated token account of Phoenix's wrapped USDC, holding `held`: where the
/// crank pays unless its caller names another.
pub fn payout_account(held: u64) -> Account {
    wrapped_usdc_at(associated(&PHOENIX_USDC_MINT), held)
}

/// The record of a withdrawal of `amount` that `remedy` asked for in `slot`, its payout first
/// missed in `unpaid_since`, if it was.
pub fn recorded(
    amount: u64,
    slot: u64,
    unpaid_since: Option<u64>,
    remedy: Tag,
) -> PendingWithdrawal {
    PendingWithdrawal::of(&AutopilotWithdrawal {
        unpaid_since,
        ..AutopilotWithdrawal::asked(amount, slot, remedy as u8)
    })
}

/// An obligation above the fixtures' trigger: $6,500 of debt against $8,000 at liquidation,
/// 81% of the way against 75%. Repaying $500 brings it to the trigger, $1,700 to the target of
/// 60%.
pub const ABOVE_TRIGGER: Values = Values {
    debt: 6_500,
    ..HEALTHY
};

/// An obligation at the fixtures' borrow cap of 50%: $5,000 of debt against $10,000 of
/// collateral, nothing left to borrow. A trader below its minimum is then reduced.
pub const AT_CAP: Values = Values {
    debt: 5_000,
    ..HEALTHY
};

/// A trader with $700 free above its target of 900%: $2,500 of equity against $200 of
/// maintenance margin. With the lending venue [`ABOVE_TRIGGER`], the rule repays $700.
pub const FREE: (i64, u64) = (2_500, 200);

/// A trader above the fixtures' maximum of 1,500%: $4,000 of equity against $200, 2,000%, with
/// $2,200 free above its target. With the lending venue healthy, the rule returns $2,200.
pub const ABOVE_MAX: (i64, u64) = (4_000, 200);

/// What the rule repays from [`FREE`], in base units of USDC: $700.
pub const REPAID: u64 = 700_000_000;

/// The autopilot's withdrawal of [`REPAID`], asked by `repay_lending` 20 slots ago, its payout
/// not missed yet.
pub fn our_withdrawal() -> PendingWithdrawal {
    recorded(REPAID, TestEnv::SLOT - 20, None, Tag::RepayLending)
}

/// The account's state: the fixtures' settings in force, both venues open.
pub fn opened() -> BallastAccount {
    kamino::opened(phoenix::opened(state(&settings(), PendingSettings::NONE)))
}

/// [`opened`], with Phoenix open on the first `markets` of the fixtures' markets only.
pub fn opened_on(markets: usize) -> BallastAccount {
    let mut state = state(&settings(), PendingSettings::NONE);
    state.open_venue(&phoenix::config(markets)).unwrap();
    kamino::opened(state)
}

/// The keys of the debt reserve a remedy borrows from: the fixtures' USDC reserve, lending
/// the USDC Phoenix takes, the account's token account of it its associated one.
pub fn debt_keys() -> ReserveKeys {
    ReserveKeys {
        liquidity_mint: USDC_MINT,
        token_account: associated(&USDC_MINT),
        ..USDC
    }
}

/// The debt reserve as klend leaves a refresh in [`TestEnv::SLOT`] with every price check:
/// USDC at a dollar, a billion of it free to lend, no limit near and no fee; `edit` then
/// changes klend's fields.
pub fn debt_reserve_with(edit: impl FnOnce(&mut Reserve)) -> Account {
    kamino::reserve_with(&debt_keys(), |reserve| {
        reserve.last_update.slot = TestEnv::SLOT;
        reserve.last_update.price_status = PriceChecks::ALL.bits();
        reserve.liquidity.market_price_sf = PodU128::from_primitive(DOLLAR);
        reserve.liquidity.mint_decimals = 6;
        reserve.liquidity.total_available_amount = 1_000_000_000_000_000;
        reserve.config.borrow_factor_pct = 100;
        reserve.config.borrow_limit = u64::MAX;
        reserve.config.borrow_limit_outside_elevation_group = u64::MAX;
        edit(reserve);
    })
}

/// The debt reserve of [`debt_reserve_with`], unchanged.
pub fn debt_reserve() -> Account {
    debt_reserve_with(|_| {})
}

/// The instructions sysvar of a transaction of `instructions`, each a program and its data,
/// running the one at `current`.
pub fn instructions_sysvar(instructions: &[(Pubkey, Vec<u8>)], current: u16) -> Account {
    let programs: Vec<Address> = instructions
        .iter()
        .map(|(program_id, _)| Address::new_from_array(*program_id))
        .collect();
    let borrowed: Vec<BorrowedInstruction<'_>> = instructions
        .iter()
        .zip(&programs)
        .map(|((_, data), program_id)| BorrowedInstruction {
            program_id,
            accounts: Vec::<BorrowedAccountMeta<'_>>::new(),
            data,
        })
        .collect();
    let mut data = solana_instructions_sysvar::construct_instructions_data(&borrowed).unwrap();
    solana_instructions_sysvar::store_current_index_checked(&mut data, current).unwrap();
    Account {
        data,
        ..Account::sysvar(SYSVAR_INSTRUCTIONS_ID, 0)
    }
}

/// The instructions sysvar of a transaction that runs only the remedy `tag`.
pub fn alone(tag: Tag) -> Account {
    instructions_sysvar(&[(ballast_program::ID, vec![tag as u8])], 0)
}

/// A request in Phoenix's withdraw queue: its trader account, its amount in quote lots, its
/// state (`Queued` is 1).
#[derive(Clone, Copy, Debug)]
pub struct Request {
    pub trader: Pubkey,
    pub amount: u64,
    pub state: u8,
}

/// The state of a request waiting for the crank.
pub const QUEUED: u8 = 1;
/// The state of a request the crank paid.
pub const PROCESSED: u8 = 4;

/// Phoenix's withdraw queue holding `requests`, from its first node, with Phoenix's fees of
/// today: 0.50 USDC each. The layout `venues::phoenix::queue` reads, whose tests check it
/// against Phoenix's own.
pub fn withdraw_queue(requests: &[Request]) -> Account {
    let mut data = vec![0; QUEUE_LEN];
    data[..8].copy_from_slice(&QUEUE_DISCRIMINANT);
    data[64..72].copy_from_slice(&500_000_u64.to_le_bytes());
    data[72..80].copy_from_slice(&500_000_u64.to_le_bytes());
    let count = u32::try_from(requests.len()).unwrap();
    for (at, request) in (1..=count).zip(requests) {
        let node = 144 + 104 * usize::try_from(at - 1).unwrap();
        let next = if at < count { at + 1 } else { 0 };
        data[node..node + 4].copy_from_slice(&(at - 1).to_le_bytes());
        data[node + 4..node + 8].copy_from_slice(&next.to_le_bytes());
        data[node + 8..node + 40].copy_from_slice(&request.trader);
        data[node + 72..node + 80].copy_from_slice(&request.amount.to_le_bytes());
        data[node + 98] = request.state;
    }
    if count > 0 {
        data[120..124].copy_from_slice(&1_u32.to_le_bytes());
        data[124..128].copy_from_slice(&count.to_le_bytes());
    }
    data[128..136].copy_from_slice(&u64::from(count).to_le_bytes());
    Account::owned(WITHDRAW_QUEUE, ETERNAL, data)
}

/// The account's request in the queue: `amount` in base units of USDC, waiting.
pub fn our_request(amount: u64) -> Request {
    Request {
        trader: TRADER,
        amount,
        state: QUEUED,
    }
}

/// What a remedy reads, as the test sets it up.
#[derive(Clone, Debug)]
pub struct Venues {
    /// The account's state.
    pub state: BallastAccount,
    /// The lending market.
    pub market: Account,
    /// The obligation, as klend's refresh left it.
    pub obligation: Account,
    /// The debt reserve, likewise.
    pub debt_reserve: Account,
    /// The instructions sysvar.
    pub sysvar: Account,
    /// Phoenix's withdraw queue.
    pub queue: Account,
    /// The token account `finish_withdrawal` reads the payout in.
    pub payout: Account,
    /// Phoenix's perp asset map, where a reduction reads the markets' index prices.
    pub asset_map: Account,
}

impl Venues {
    /// Both venues open on the fixtures' settings, the obligation at `values`, nothing queued,
    /// the remedy `tag` alone in its transaction.
    pub fn at(tag: Tag, values: Values) -> Self {
        Self {
            state: opened(),
            market: kamino::market(),
            obligation: kamino::obligation_at(values, |_| {}),
            debt_reserve: debt_reserve(),
            sysvar: alone(tag),
            queue: withdraw_queue(&[]),
            payout: payout_account(PHOENIX_USDC_HELD),
            asset_map: asset_map(&oracles_in(TestEnv::SLOT)),
        }
    }

    /// [`Self::at`] a [`HEALTHY`] obligation.
    pub fn healthy(tag: Tag) -> Self {
        Self::at(tag, HEALTHY)
    }

    /// [`Self::healthy`], for `finish_withdrawal`: the account records `record`, and the
    /// payout account holds `held`.
    pub fn finishing(record: PendingWithdrawal, held: u64) -> Self {
        let mut state = opened();
        state.withdrawal = record;
        Self {
            state,
            payout: payout_account(held),
            ..Self::healthy(Tag::FinishWithdrawal)
        }
    }
}

/// The accounts of `tag`, in its list's order, from `venues`: each account taken from the
/// first group that names it, as the program merges its lists, writable as the list says.
pub fn accounts(tag: Tag, venues: &Venues) -> Vec<Account> {
    let lending = [
        kamino::programs(),
        kamino::refresh_in(
            venues.market.clone(),
            venues.obligation.clone(),
            venues.debt_reserve.clone(),
        ),
        kamino::debt_of(&debt_keys()),
    ]
    .concat();
    let lending_specs = [
        &ballast_program::venues::kamino::accounts::Programs::ACCOUNTS[..],
        &ballast_program::venues::kamino::accounts::Refresh::ACCOUNTS[..],
        &ballast_program::instructions::autopilot::DEBT[..],
    ]
    .concat();
    let mut named: HashMap<&'static str, Account> = HashMap::new();
    named.insert("caller", keeper());
    named.insert("account", ballast_with(&venues.state));
    named.insert("instructions_sysvar", venues.sysvar.clone());
    named.insert("withdraw_queue", venues.queue.clone());
    named.insert("usdc_account", usdc_account());
    named.insert("phoenix_usdc_account", phoenix_usdc_account());
    named.insert("payout_account", venues.payout.clone());
    named.insert("perp_asset_map", venues.asset_map.clone());
    named.insert("event_authority", event_authority());
    named.insert("program", program());
    by_name(&mut named, &lending_specs, lending);
    // A reduction's places of markets the configuration does not pin.
    let pinned = venues
        .state
        .venue::<PhoenixConfig>()
        .map_or(0, |config| config.markets().count());
    for spec in tag.accounts() {
        let place = spec
            .name
            .strip_prefix("orderbook_")
            .or_else(|| spec.name.strip_prefix("splines_"));
        if place.is_some_and(|at| at.parse::<usize>().unwrap() >= pinned) {
            named.insert(spec.name, program());
        }
    }
    by_name_phoenix(&mut named, tag.accounts());
    tag.accounts()
        .iter()
        .map(|spec| {
            let Some(account) = named.get(spec.name).cloned() else {
                unreachable!("no fixture named {}", spec.name)
            };
            // This program in a place without a market: the runtime passes it read-only.
            if spec.writable && account.key != ballast_program::ID {
                account.writable()
            } else {
                account.read_only()
            }
        })
        .collect()
}

/// Adds `accounts`, listed by `specs`, to `named` under their names, unless a name is taken.
fn by_name(
    named: &mut HashMap<&'static str, Account>,
    specs: &[AccountSpec],
    accounts: Vec<Account>,
) {
    assert_eq!(specs.len(), accounts.len());
    for (spec, account) in specs.iter().zip(accounts) {
        named.entry(spec.name).or_insert(account);
    }
}

/// Adds Phoenix's accounts of `specs` that are not taken yet, as its fixtures build them.
fn by_name_phoenix(named: &mut HashMap<&'static str, Account>, specs: &[AccountSpec]) {
    let missing: Vec<AccountSpec> = specs
        .iter()
        .filter(|spec| !named.contains_key(spec.name))
        .copied()
        .collect();
    let accounts = phoenix::accounts(&missing, &MARKETS[0]);
    by_name(named, &missing, accounts);
}

/// What Hawkeye's views return for a trader with `equity` dollars against `maintenance`, with
/// a long of $5,000 on the first market.
pub fn views(equity: i64, maintenance: u64) -> Vec<Vec<u8>> {
    let margin: ViewMarginReturn = phoenix::margin(equity, maintenance, 1);
    phoenix::views(&margin, &[phoenix::position(&MARKETS[0], 5_000)])
}

/// A trader as Hawkeye's views report it: dollars of equity and of maintenance margin, and in
/// each of the fixtures' markets, in order, its position: base lots, long if positive, and
/// their value in dollars, of the same sign.
#[derive(Clone, Copy, Debug)]
pub struct Trader {
    pub equity: i64,
    pub maintenance: u64,
    pub positions: [(i64, i64); MAX_MARKETS],
}

impl Trader {
    /// What Hawkeye's views of the trader return, in the order the program reads them, with
    /// the fixtures' three markets pinned.
    pub fn views(&self) -> Vec<Vec<u8>> {
        self.views_on(MAX_MARKETS)
    }

    /// As [`Self::views`], with the first `pinned` markets pinned.
    pub fn views_on(&self, pinned: usize) -> Vec<Vec<u8>> {
        let held = self.positions.iter().filter(|(lots, _)| *lots != 0).count();
        let margin = phoenix::margin(self.equity, self.maintenance, u16::try_from(held).unwrap());
        let positions: Vec<ViewAssetReturn> = MARKETS
            .iter()
            .zip(self.positions)
            .map(|(market, (lots, value))| phoenix::holding(market, lots, value))
            .collect();
        let mut views = phoenix::views(&margin, &positions);
        views.truncate(1 + pinned);
        views
    }
}

/// The index prices of the fixtures' markets, SOL, BTC and ETH, in ticks.
pub const INDEX_PRICES: [u64; MAX_MARKETS] = [16_000, 1_000_000, 3_000];

/// The fixtures' markets' oracle prices, in order: each market's oracles all at its index
/// price ([`INDEX_PRICES`]), written in `slot`.
pub fn oracles_in(slot: u64) -> [Oracles; MAX_MARKETS] {
    INDEX_PRICES.map(|index| phoenix::oracles(index, slot))
}

/// Phoenix's perp asset map with the fixtures' markets, in order, each with its `oracles`.
pub fn asset_map(oracles: &[Oracles; MAX_MARKETS]) -> Account {
    let entries: Vec<(&Market, Oracles)> = MARKETS.iter().zip(*oracles).collect();
    phoenix::asset_map(&entries)
}

/// A trader below the fixtures' minimum of 600%, at 500%: $1,000 of equity against $200 of
/// maintenance margin, with a long of 1,000 lots of SOL worth $3,000 and a short of 400 lots of
/// ETH worth $2,000. With the lending venue [`AT_CAP`], the rule closes 45.08% of each
/// position: what reaches the target of 900% at the settings' slippage of 0.5%.
pub const HEDGED: Trader = Trader {
    equity: 1_000,
    maintenance: 200,
    positions: [(1_000, 3_000), (0, 0), (-400, -2_000)],
};

/// [`HEDGED`] once the reduction filled: 451 lots of SOL sold and 181 of ETH bought back, at
/// $11 of slippage. $989 of equity against $110, 899%.
pub const REDUCED: Trader = Trader {
    equity: 989,
    maintenance: 110,
    positions: [(549, 1_647), (0, 0), (-219, -1_095)],
};

/// A trader within the fixtures' band, at 1,100%: $2,200 of equity against $200, hedging as
/// [`HEDGED`] does. With the lending venue [`ABOVE_TRIGGER`], its $400 free above the target do
/// not repay the $500 that bring lending back to its trigger, so the rule closes 73.24% of the
/// hedge: what frees the $1,700 that repay lending to its target.
pub const HEDGED_IN_BAND: Trader = Trader {
    equity: 2_200,
    ..HEDGED
};

/// [`HEDGED_IN_BAND`] once the reduction filled: 733 lots of SOL sold and 293 of ETH bought
/// back.
pub const HEDGE_REDUCED: Trader = Trader {
    equity: 2_182,
    maintenance: 54,
    positions: [(267, 801), (0, 0), (-107, -535)],
};

/// What Hawkeye's views return in a reduction of `before` that leaves `after`: the trader
/// before, then after.
pub fn reduction_views(before: &Trader, after: &Trader) -> Vec<Vec<u8>> {
    [before.views(), after.views()].concat()
}

/// As [`reduction_views`], with Phoenix open on the first two markets only: a trader without a
/// position in the third.
pub fn two_market_reduction_views(before: &Trader, after: &Trader) -> Vec<Vec<u8>> {
    [before.views_on(2), after.views_on(2)].concat()
}
