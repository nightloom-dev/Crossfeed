//! Random sequences of instructions on the host (plan 3.5; ADR 0011), every invariant the host
//! can see checked after each step.
//!
//! A sequence starts from an account in a state a real one can reach, both venues open:
//! settings in force in any mode, a risk-increasing change waiting or not, a withdrawal the
//! autopilot asked for pending or not, tokens in its token accounts and lamports above its
//! rent. Then it runs steps, each an instruction or a move of the world between two:
//! - every owner instruction but those that create the account and open its venues, and every
//!   permissionless one. Each is signed by the owner, a keeper or a stranger, sometimes with
//!   one account replaced by a stranger's wallet or stripped of its signature or of its
//!   writability, a permissionless one sometimes after Lighthouse's instruction or another
//!   program's;
//! - time passing; the venues' values moving; Phoenix's crank paying the trader's request into
//!   one of the account's token accounts, or dropping it; anyone sending the account tokens or
//!   lamports.
//!
//! The host runs the program whole, with SPL Token and the System program modelled
//! (`tests/common/mod.rs`), but a CPI to a venue does nothing here. So the venues are what the
//! sequence says: what klend's accounts and Hawkeye's views show before an instruction and
//! after it is drawn, the values of a venue that keeps its contract or any others, and the
//! invariants must hold either way. A repayment's withdrawal does not complete on the host:
//! Phoenix neither pays it nor queues it. So a withdrawal record comes from the starting state,
//! as one a repayment left.
//!
//! An instruction that fails leaves the world as it was, as the runtime undoes a failed
//! transaction (invariant 4). One that succeeds leaves it as it left its accounts, checked from
//! the world's own values, not from the program's reading of them:
//! - invariants 1 and 2: tokens leave only the account's token accounts and reach only the
//!   account's or, by an owner instruction, the owner's; lamports reach only the account or,
//!   by an owner instruction, the owner; per mint and in lamports nothing appears or vanishes;
//!   the account keeps its rent;
//! - invariant 3: a permissionless instruction changes the settings only by applying the
//!   owner's after their delay, and the withdrawal record only as its own; a remedy runs only
//!   in `Protect`, as the rule decides, within the lending envelope, and leaves its venue
//!   healthier, no position grown; `finish_withdrawal` clears a record only with the payout
//!   or after the window; an instruction of the autopilot never runs after another program's,
//!   nor a remedy after Lighthouse's (the composition guard);
//! - the envelope: an owner's operation that adds risk leaves its venue within the settings in
//!   force;
//! - invariants 6 and 9: the account's address, owner, number, bump and pinned venues never
//!   change, and an account passed read-only is left as it was;
//! - invariant 7, the delay's rule whole: a change that adds no risk takes effect at once and
//!   cancels a pending one, a riskier one waits the delay, and `apply_settings` puts in force
//!   what was pending, once due;
//! - events: each about the account, at the instruction's moment, numbered on from its count.
//!
//! And from every state a step reaches, invariant 8: the owner takes every token and every
//! lamport above the rent out, whatever the mode, the settings pending, the venues or a
//! withdrawal pending; and once the venue dropped a withdrawal's request, anyone clears its
//! record within the window.
//!
//! How many sequences: proptest's `PROPTEST_CASES`, else [`SEQUENCES`]; `make fuzz` runs the
//! long run.
#![allow(
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    clippy::panic,
    clippy::unwrap_used,
    reason = "a test of generated values: their ranges keep the arithmetic in bounds, and an \
              overflow, a bad index or a fixture that does not build is a test bug, and panics"
)]

mod common;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::LazyLock;

use ballast_math::{Bps, DeleverageOrder, Mode, Settings};
use ballast_program::error::BallastError;
use ballast_program::events::Header;
use ballast_program::guard::{COMPUTE_BUDGET_ID, LIGHTHOUSE_ID};
use ballast_program::instruction::{AccountSpec, Tag};
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;
use ballast_program::state::{
    AutopilotWithdrawal, BallastAccount, PendingSettings, PendingWithdrawal,
    SETTINGS_DELAY_SECONDS, SettingsData,
};
use ballast_program::token::{self, ASSOCIATED_TOKEN_ID};
use ballast_program::venues::kamino::PriceChecks;
use ballast_program::venues::phoenix::accounts::{Ember, Market as MarketAccounts};
use ballast_program::venues::phoenix::address::{
    PHOENIX_USDC_MINT, SPL_TOKEN, USDC_MINT, WITHDRAW_QUEUE,
};
use ballast_program::venues::phoenix::{MAX_MARKETS, ops};
use common::autopilot::{self, INDEX_PRICES, KEEPER, Trader, Venues};
use common::fixtures::{
    ACCOUNT, OWNER, STRANGER, address, amount, ballast_at_its_address, ballast_with,
    event_authority, order, owner, program, read, settings, state, token_program,
    without_arguments,
};
use common::kamino::{self, HEALTHY, JLP, Values};
use common::phoenix::{self, MARKETS, PHOENIX_USDC_ACCOUNT, USDC_ACCOUNT};
use common::{Account, Entry, Outcome, TestEnv, run};
use pinocchio::pubkey::Pubkey;
use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;
use solana_address::Address;

/// How many sequences a run tries unless `PROPTEST_CASES` says: enough for every commit, few
/// enough for `make rust-check`.
const SEQUENCES: u32 = 64;

/// Where every sequence starts: a slot far enough from zero for a withdrawal asked hundreds of
/// slots before, and the fixtures' time.
const START_SLOT: u64 = 1_000_000;
const START_TIME: i64 = 1_765_000_000;

/// A dollar, in base units of USDC.
const DOLLAR: u64 = 1_000_000;

/// The fee the fixtures' withdraw queue charges for each request, in base units of USDC: the
/// decision counts it as paid with the request (`venues::phoenix::protect::after_queued`).
const ENQUEUEING_FEE: i128 = 500_000;

/// A position's value per base lot in each of the fixtures' markets, in dollars: SOL, BTC and
/// ETH, as in `autopilot::HEDGED`.
const PER_LOT: [i64; MAX_MARKETS] = [3, 100, 5];

/// A program that is neither this one nor one the composition guard allows.
const FOREIGN_PROGRAM: Pubkey = [0xF0; 32];

/// The world's account and its bump: `OWNER`'s account number 0 at its own address, so that
/// its PDA signs for SPL Token.
static HOME: LazyLock<(Pubkey, u8)> = LazyLock::new(|| address(&OWNER, 0));

fn home() -> Pubkey {
    HOME.0
}

/// The associated token account of `mint` that `wallet` owns, as the Solana SDK finds it.
fn associated(wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
    let (address, _) = Address::find_program_address(
        &[wallet, &SPL_TOKEN, mint],
        &Address::new_from_array(ASSOCIATED_TOKEN_ID),
    );
    address.to_bytes()
}

/// Who holds or signs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Party {
    /// The Ballast account.
    Account,
    Owner,
    Keeper,
    Stranger,
}

impl Party {
    fn key(self) -> Pubkey {
        match self {
            Self::Account => home(),
            Self::Owner => OWNER,
            Self::Keeper => KEEPER,
            Self::Stranger => STRANGER,
        }
    }
}

/// A token account the world keeps.
#[derive(Clone, Copy, Debug)]
struct Holding {
    key: Pubkey,
    mint: Pubkey,
    of: Party,
}

/// How many token accounts the world keeps, and how many of them are the account's: the first.
const HOLDINGS_LEN: usize = 11;
const ACCOUNTS_HOLDINGS: usize = 6;

/// The account's associated token accounts among [`HOLDINGS`], of USDC and of Phoenix's
/// wrapped USDC: anyone can create them, and the crank pays into the second unless its caller
/// names another.
const USDC_ATA: usize = 0;
const PAYOUT_ATA: usize = 1;

/// The token accounts the world keeps: the account's, then the owner's of each mint, then a
/// stranger's.
static HOLDINGS: LazyLock<[Holding; HOLDINGS_LEN]> = LazyLock::new(|| {
    let home = home();
    let jlp = JLP.liquidity_mint;
    let holding = |key, mint, of| Holding { key, mint, of };
    [
        holding(associated(&home, &USDC_MINT), USDC_MINT, Party::Account),
        holding(
            associated(&home, &PHOENIX_USDC_MINT),
            PHOENIX_USDC_MINT,
            Party::Account,
        ),
        // Another of the account's token accounts of Phoenix's wrapped USDC: whoever runs the
        // crank may have it pay there.
        holding([0x77; 32], PHOENIX_USDC_MINT, Party::Account),
        // The account's token accounts that the fixtures of Phoenix's operations take.
        holding(USDC_ACCOUNT, USDC_MINT, Party::Account),
        holding(PHOENIX_USDC_ACCOUNT, PHOENIX_USDC_MINT, Party::Account),
        holding(JLP.token_account, jlp, Party::Account),
        holding([0x91; 32], USDC_MINT, Party::Owner),
        holding([0x92; 32], PHOENIX_USDC_MINT, Party::Owner),
        holding([0x93; 32], jlp, Party::Owner),
        holding([0x94; 32], USDC_MINT, Party::Stranger),
        holding([0x95; 32], PHOENIX_USDC_MINT, Party::Stranger),
    ]
});

/// The owner's token account of `mint`, among [`HOLDINGS`].
fn owners(mint: &Pubkey) -> usize {
    HOLDINGS
        .iter()
        .position(|holding| holding.of == Party::Owner && holding.mint == *mint)
        .unwrap()
}

/// What klend shows of the account's obligation.
#[derive(Clone, Copy, Debug)]
struct Lending {
    values: Values,
    /// Whether klend's refresh in the instruction's slot reached the obligation and the debt
    /// reserve: on chain an instruction refreshes them itself.
    fresh: bool,
    /// The price checks the refresh passed (`PriceChecks`).
    checks: u8,
}

/// The world between two instructions.
#[derive(Clone, Debug)]
struct World {
    slot: u64,
    time: i64,
    /// What persists between instructions, by address: the account, the wallets and the token
    /// accounts.
    accounts: BTreeMap<Pubkey, Account>,
    lending: Lending,
    /// What Hawkeye shows of the account's trader.
    trader: Trader,
    /// The trader's request in Phoenix's withdraw queue, in base units of USDC, if it has one.
    queued: Option<u64>,
    /// Slots since the markets' oracles wrote their prices.
    index_age: u64,
}

impl World {
    fn state(&self) -> BallastAccount {
        read(&self.accounts[&home()])
    }

    fn settings(&self) -> Settings {
        self.state().settings.settings().unwrap()
    }

    /// What the token account at `key` holds; nothing once it is closed.
    fn balance(&self, key: &Pubkey) -> u64 {
        tokens(&self.accounts[key]).map_or(0, |(_, _, amount)| amount)
    }

    /// Sends `amount` of tokens from outside the world into the token account at `key`, if it
    /// is still one: a payout, a gift.
    fn credit(&mut self, key: &Pubkey, amount: u64) {
        let account = self.accounts.get_mut(key).unwrap();
        if let Some((_, _, held)) = tokens(account) {
            let held = held.saturating_add(amount);
            account.data[token::AMOUNT].copy_from_slice(&held.to_le_bytes());
        }
    }

    /// Creates the account's associated token account at `place` in [`HOLDINGS`] again if
    /// its owner closed it: anyone may.
    fn recreate(&mut self, place: usize) {
        let holding = HOLDINGS[place];
        if tokens(&self.accounts[&holding.key]).is_none() {
            let created = Account::token(holding.key, holding.mint, home(), 0);
            self.accounts.insert(holding.key, created.read_only());
        }
    }
}

/// The mint, owner and amount of a token account; `None` for any other account.
fn tokens(account: &Account) -> Option<(Pubkey, Pubkey, u64)> {
    (account.owner == token::ID && account.data.len() == token::ACCOUNT_LEN).then(|| {
        (
            account.data[..32].try_into().unwrap(),
            account.data[32..64].try_into().unwrap(),
            u64::from_le_bytes(account.data[token::AMOUNT].try_into().unwrap()),
        )
    })
}

/// A trader's positions: base lots and value in dollars in each market, from base lots.
fn positions(lots: [i64; MAX_MARKETS]) -> [(i64, i64); MAX_MARKETS] {
    let mut positions = [(0, 0); MAX_MARKETS];
    for ((position, lots), per_lot) in positions.iter_mut().zip(lots).zip(PER_LOT) {
        *position = (lots, lots * per_lot);
    }
    positions
}

/// The positions' value, in dollars.
fn notional(positions: &[(i64, i64)]) -> u128 {
    positions
        .iter()
        .map(|(_, value)| u128::from(value.unsigned_abs()))
        .sum()
}

/// Maintenance margin for `positions`, from that of `before`: in proportion to the positions'
/// value, or 2% of it if `before` held nothing.
fn maintenance_of(before: &Trader, positions: &[(i64, i64)]) -> u64 {
    let (was, is) = (notional(&before.positions), notional(positions));
    let maintenance = (u128::from(before.maintenance) * is)
        .checked_div(was)
        .unwrap_or(is / 50);
    u64::try_from(maintenance).unwrap()
}

// ---------------------------------------------------------------------------------------------
// Steps.

/// A step of a sequence.
#[derive(Clone, Copy, Debug)]
enum Step {
    Call(Call),
    Move(Move),
}

/// An instruction, who signs it, and what a caller did to its accounts.
#[derive(Clone, Copy, Debug)]
struct Call {
    instruction: Instruction,
    by: Party,
    tamper: Option<Tamper>,
}

/// An instruction and its arguments; for one that reads a venue's health after acting, what
/// the venue shows then.
#[derive(Clone, Copy, Debug)]
enum Instruction {
    UpdateSettings(Change),
    DepositCollateral(u64),
    WithdrawCollateral(u64),
    Borrow(u64),
    Repay(u64),
    DepositMargin(u64),
    WithdrawMargin(u64),
    ClaimMargin,
    /// Hawkeye shows the trader after the order as `fill` says.
    PlaceOrder(Order, Fill),
    ReducePosition(Order),
    /// On the market at its place in the configuration.
    CancelOrders(usize),
    /// Between two of the world's token accounts, by place in [`HOLDINGS`].
    WithdrawTokens {
        source: usize,
        destination: usize,
        portion: Portion,
    },
    CloseTokenAccount(usize),
    WithdrawLamports,
    ApplySettings,
    /// Hawkeye shows the trader with `gain` dollars more equity after the top-up.
    TopUpTrading {
        gain: i64,
        composition: Composition,
    },
    RepayLending(Composition),
    ReturnExcess(Composition),
    /// Hawkeye shows each position reduced by its fill, in basis points, the trader `loss`
    /// dollars poorer, and the position at `grows`, if any, a lot larger.
    ReduceTrading {
        fills: [u16; MAX_MARKETS],
        loss: i64,
        grows: Option<usize>,
        composition: Composition,
    },
    /// The caller names the token account at `payout` in [`HOLDINGS`].
    FinishWithdrawal {
        payout: usize,
        composition: Composition,
    },
}

impl Instruction {
    fn tag(self) -> Tag {
        match self {
            Self::UpdateSettings(_) => Tag::UpdateSettings,
            Self::DepositCollateral(_) => Tag::DepositCollateral,
            Self::WithdrawCollateral(_) => Tag::WithdrawCollateral,
            Self::Borrow(_) => Tag::Borrow,
            Self::Repay(_) => Tag::Repay,
            Self::DepositMargin(_) => Tag::DepositMargin,
            Self::WithdrawMargin(_) => Tag::WithdrawMargin,
            Self::ClaimMargin => Tag::ClaimMargin,
            Self::PlaceOrder(..) => Tag::PlaceOrder,
            Self::ReducePosition(_) => Tag::ReducePosition,
            Self::CancelOrders(_) => Tag::CancelOrders,
            Self::WithdrawTokens { .. } => Tag::WithdrawTokens,
            Self::CloseTokenAccount(_) => Tag::CloseTokenAccount,
            Self::WithdrawLamports => Tag::WithdrawLamports,
            Self::ApplySettings => Tag::ApplySettings,
            Self::TopUpTrading { .. } => Tag::TopUpTrading,
            Self::RepayLending(_) => Tag::RepayLending,
            Self::ReturnExcess(_) => Tag::ReturnExcess,
            Self::ReduceTrading { .. } => Tag::ReduceTrading,
            Self::FinishWithdrawal { .. } => Tag::FinishWithdrawal,
        }
    }
}

impl Instruction {
    /// The transaction a permissionless instruction that checks its composition runs in.
    fn composition(self) -> Option<Composition> {
        match self {
            Self::TopUpTrading { composition, .. }
            | Self::RepayLending(composition)
            | Self::ReturnExcess(composition)
            | Self::ReduceTrading { composition, .. }
            | Self::FinishWithdrawal { composition, .. } => Some(composition),
            _ => None,
        }
    }
}

/// Whether `tag` is a remedy.
fn remedy(tag: Tag) -> bool {
    matches!(
        tag,
        Tag::TopUpTrading | Tag::RepayLending | Tag::ReturnExcess | Tag::ReduceTrading
    )
}

/// The settings `update_settings` sends, from those in force.
#[derive(Clone, Copy, Debug)]
enum Change {
    /// The settings in force: no change, which cancels a pending one.
    Same,
    /// One field moved by `by`: basis points, or dollars for the return threshold. Fields 0 to
    /// 6 are the bands, the cap and the slippage, 7 the threshold, 8 the reduction order, 9
    /// the mode.
    Nudge { field: u8, by: i32 },
    /// The mode's byte, 3 naming none.
    Mode(u8),
}

impl Change {
    fn of(self, from: &SettingsData) -> SettingsData {
        let mut data = *from;
        let moved = |value: u32, by: i32| {
            u32::try_from((i64::from(value) + i64::from(by)).clamp(0, i64::from(u32::MAX))).unwrap()
        };
        match self {
            Self::Same => {}
            Self::Mode(mode) => data.mode = mode,
            Self::Nudge { field, by } => match field {
                0 => data.trading_min = moved(data.trading_min.into(), by).into(),
                1 => data.trading_target = moved(data.trading_target.into(), by).into(),
                2 => data.trading_max = moved(data.trading_max.into(), by).into(),
                3 => data.lending_target = moved(data.lending_target.into(), by).into(),
                4 => data.lending_trigger = moved(data.lending_trigger.into(), by).into(),
                5 => data.borrow_cap_ltv = moved(data.borrow_cap_ltv.into(), by).into(),
                6 => data.max_slippage = moved(data.max_slippage.into(), by).into(),
                7 => {
                    let threshold = i64::from(data.return_threshold);
                    data.return_threshold = (threshold + i64::from(by) * 1_000_000).into();
                }
                8 => data.deleverage_order ^= 1,
                _ => data.mode = if by < 0 { 0 } else { 2 },
            },
        }
        data
    }
}

/// An order's arguments: the market at its place in the configuration, the side (0 buys, 1
/// sells, anything else is no side), the size in base lots and the limit in ticks.
#[derive(Clone, Copy, Debug)]
struct Order {
    market: usize,
    side: u8,
    lots: u64,
    limit: u64,
}

impl Order {
    fn data(&self, tag: Tag) -> Vec<u8> {
        order(tag, self.side, self.lots, self.limit)
    }
}

/// How much of an order filled, in basis points of its size, and the fee it cost, in dollars.
#[derive(Clone, Copy, Debug)]
struct Fill {
    bps: u16,
    fee: i64,
}

/// How much of a token account `withdraw_tokens` asks for.
#[derive(Clone, Copy, Debug)]
enum Portion {
    All,
    /// A share, in basis points.
    Share(u16),
    /// An amount, whatever the account holds.
    Exactly(u64),
}

impl Portion {
    fn of(self, held: u64) -> u64 {
        match self {
            Self::All => held,
            Self::Share(bps) => u64::try_from(u128::from(held) * u128::from(bps) / 10_000).unwrap(),
            Self::Exactly(amount) => amount,
        }
    }
}

/// The transaction a permissionless instruction runs in.
#[derive(Clone, Copy, Debug)]
enum Composition {
    Alone,
    AfterComputeBudget,
    /// After Lighthouse's clock assertion, as a wallet adds it: only `finish_withdrawal` may
    /// run there.
    AfterLighthouse,
    AfterForeign,
}

/// What a caller does to one account of the instruction: the place modulo their count.
#[derive(Clone, Copy, Debug)]
struct Tamper {
    place: usize,
    swap: Swap,
}

#[derive(Clone, Copy, Debug)]
enum Swap {
    /// A stranger's wallet in its place, with its privileges.
    Stranger,
    Unsigned,
    ReadOnly,
}

/// A move of the world between two instructions.
#[derive(Clone, Copy, Debug)]
enum Move {
    Wait {
        slots: u64,
        seconds: i64,
    },
    Lending(Lending),
    Trader(Trader),
    /// Phoenix's crank pays the trader's request into the token account at `into` in
    /// [`HOLDINGS`], if it is a wrapped USDC account of the account's, else into the
    /// associated one; or drops it.
    Crank {
        pays: bool,
        into: usize,
    },
    /// Anyone sends tokens to the token account at `to` in [`HOLDINGS`].
    Gift {
        to: usize,
        amount: u64,
    },
    /// Anyone sends the account lamports.
    Lamports(u64),
    /// The markets' index prices, this many slots old.
    Index(u64),
}

impl Move {
    fn apply(self, world: &mut World) {
        match self {
            Self::Wait { slots, seconds } => {
                world.slot += slots;
                world.time += seconds;
            }
            Self::Lending(lending) => world.lending = lending,
            Self::Trader(trader) => world.trader = trader,
            Self::Crank { pays, into } => {
                if let Some(amount) = world.queued.take()
                    && pays
                {
                    let holding = HOLDINGS[into];
                    let into = if holding.of == Party::Account && holding.mint == PHOENIX_USDC_MINT
                    {
                        holding.key
                    } else {
                        HOLDINGS[PAYOUT_ATA].key
                    };
                    world.credit(&into, amount);
                    // What the crank paid left the trader's collateral.
                    world.trader.equity -= i64::try_from(amount.div_ceil(DOLLAR)).unwrap();
                }
            }
            Self::Gift { to, amount } => world.credit(&HOLDINGS[to].key, amount),
            Self::Lamports(lamports) => {
                world.accounts.get_mut(&home()).unwrap().lamports += lamports;
            }
            Self::Index(age) => world.index_age = age,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Running an instruction on the world.

/// What a call ran with, and what came of it.
struct Ran {
    /// Its accounts, in order, as the world and the caller gave them.
    accounts: Vec<Account>,
    outcome: Outcome,
    /// What Hawkeye showed of the trader after the operation, if the instruction read it.
    trader_after: Option<Trader>,
}

/// The accounts of the instructions that take a venue's accounts the world does not keep, as
/// the fixtures build them, moved to the world's account: the owner's operations on the
/// lending venue, the remedies and `finish_withdrawal`.
static TEMPLATES: LazyLock<Vec<(Tag, Vec<Account>)>> = LazyLock::new(|| {
    let lending = |tag: Tag| {
        let group = match tag {
            Tag::DepositCollateral | Tag::WithdrawCollateral => kamino::collateral(),
            _ => kamino::debt_of(&autopilot::debt_keys()),
        };
        let obligation = kamino::obligation_at(HEALTHY, |_| {});
        [
            vec![owner(), ballast_with(&autopilot::opened())],
            kamino::programs(),
            kamino::refresh_of(obligation, autopilot::debt_reserve()),
            group,
            vec![event_authority(), program()],
        ]
        .concat()
    };
    let lending_tags = [
        Tag::DepositCollateral,
        Tag::WithdrawCollateral,
        Tag::Borrow,
        Tag::Repay,
    ];
    let autopilot_tags = [
        Tag::TopUpTrading,
        Tag::RepayLending,
        Tag::ReturnExcess,
        Tag::ReduceTrading,
        Tag::FinishWithdrawal,
    ];
    let lending = lending_tags.map(|tag| (tag, lending(tag)));
    let autopilot =
        autopilot_tags.map(|tag| (tag, autopilot::accounts(tag, &Venues::healthy(tag))));
    lending
        .into_iter()
        .chain(autopilot)
        .map(|(tag, accounts)| {
            assert_eq!(accounts.len(), tag.accounts().len(), "{}", tag.name());
            (tag, accounts.into_iter().map(rekey).collect())
        })
        .collect()
});

/// Moves a fixture of the fixtures' account to the world's: its own address, its associated
/// token accounts, and its address wherever an account's data holds it (an obligation's owner,
/// a trader account's authority, a token account's owner).
fn rekey(mut account: Account) -> Account {
    let home = home();
    let moved = [
        (ACCOUNT, home),
        (
            autopilot::associated(&USDC_MINT),
            associated(&home, &USDC_MINT),
        ),
        (
            autopilot::associated(&PHOENIX_USDC_MINT),
            associated(&home, &PHOENIX_USDC_MINT),
        ),
    ];
    if let Some((_, to)) = moved.iter().find(|(from, _)| *from == account.key) {
        account.key = *to;
    }
    let mut at = 0;
    while at + 32 <= account.data.len() {
        if account.data[at..at + 32] == ACCOUNT {
            account.data[at..at + 32].copy_from_slice(&home);
            at += 32;
        } else {
            at += 1;
        }
    }
    account
}

/// `account` with the privileges of `like`.
fn as_in(account: Account, like: &Account) -> Account {
    Account {
        signer: like.signer,
        writable: like.writable,
        ..account
    }
}

/// `party`'s wallet, signing; writable if it pays or is paid.
fn signer(world: &World, party: Party, writable: bool) -> Account {
    Account {
        writable,
        ..world.accounts[&party.key()].clone().signer()
    }
}

/// The token account at `place` in [`HOLDINGS`], writable.
fn holding(world: &World, place: usize) -> Account {
    world.accounts[&HOLDINGS[place].key].clone().writable()
}

/// An owner instruction's accounts: the signer, the account, `between`, the event accounts.
fn owner_accounts(world: &World, call: &Call, paid: bool, between: Vec<Account>) -> Vec<Account> {
    [
        vec![
            signer(world, call.by, paid),
            world.accounts[&home()].clone().writable(),
        ],
        between,
        vec![event_authority(), program()],
    ]
    .concat()
}

/// An owner's operation on the trading venue: its accounts, with Phoenix's `specs` on the
/// market at `market` in the configuration.
fn trading_accounts(
    world: &World,
    call: &Call,
    specs: &[AccountSpec],
    market: usize,
) -> Vec<Account> {
    let venue = phoenix::accounts_of(&home(), specs, &MARKETS[market]);
    owner_accounts(world, call, false, venue)
}

/// The slot klend's refresh reached: the instruction's, or the one before.
fn refreshed(world: &World) -> u64 {
    if world.lending.fresh {
        world.slot
    } else {
        world.slot - 1
    }
}

/// The obligation as the world's lending venue shows it.
fn obligation(world: &World) -> Account {
    let Lending { values, checks, .. } = world.lending;
    let slot = refreshed(world);
    rekey(kamino::obligation_at(values, |obligation| {
        obligation.last_update.slot = slot;
        obligation.last_update.price_status = checks;
    }))
}

/// The debt reserve, refreshed with the obligation.
fn debt_reserve(world: &World) -> Account {
    autopilot::debt_reserve_with(|reserve| {
        reserve.last_update.slot = refreshed(world);
        reserve.last_update.price_status = world.lending.checks;
    })
}

/// The instructions sysvar of a transaction that runs `tag` as `composition` says.
fn sysvar(tag: Tag, composition: Composition) -> Account {
    let ours = (ballast_program::ID, vec![tag as u8]);
    match composition {
        Composition::Alone => autopilot::instructions_sysvar(&[ours], 0),
        Composition::AfterComputeBudget => autopilot::instructions_sysvar(
            &[(COMPUTE_BUDGET_ID, vec![2, 0x40, 0x42, 0x0F, 0]), ours],
            1,
        ),
        Composition::AfterLighthouse => autopilot::instructions_sysvar(
            &[
                (
                    LIGHTHOUSE_ID,
                    vec![15, 1, 4, 128, 202, 17, 107, 0, 0, 0, 0, 3],
                ),
                ours,
            ],
            1,
        ),
        Composition::AfterForeign => {
            autopilot::instructions_sysvar(&[(FOREIGN_PROGRAM, vec![1]), ours], 1)
        }
    }
}

thread_local! {
    /// The withdraw queue last built, with the request it holds: it is 213 KB.
    static QUEUE: RefCell<Option<(Option<u64>, Account)>> = const { RefCell::new(None) };
}

/// Phoenix's withdraw queue, holding the trader's request if it has one.
fn queue(world: &World) -> Account {
    queue_holding(world.queued)
}

/// Phoenix's withdraw queue, holding the trader's request for `queued` if given.
fn queue_holding(queued: Option<u64>) -> Account {
    QUEUE.with_borrow_mut(|cached| {
        if let Some((holds, queue)) = cached
            && *holds == queued
        {
            return queue.clone();
        }
        let requests: Vec<_> = queued.map(autopilot::our_request).into_iter().collect();
        let queue = autopilot::withdraw_queue(&requests);
        *cached = Some((queued, queue.clone()));
        queue
    })
}

/// The accounts of `call` as the fixtures list them for its tag ([`TEMPLATES`]), with the
/// venues as the world shows them: the caller signing; klend's obligation and debt reserve;
/// for a permissionless instruction, the transaction it runs in, Phoenix's withdraw queue and
/// its perp asset map; for `finish_withdrawal`, the payout account at `payout` in [`HOLDINGS`].
fn templated(
    world: &World,
    call: &Call,
    composition: Option<Composition>,
    payout: Option<usize>,
) -> Vec<Account> {
    let tag = call.instruction.tag();
    let (_, template) = TEMPLATES.iter().find(|(of, _)| *of == tag).unwrap();
    tag.accounts()
        .iter()
        .zip(template)
        .map(|(spec, fixture)| {
            let account = match (spec.name, composition) {
                ("caller" | "owner", _) => world.accounts[&call.by.key()].clone(),
                ("obligation", _) => obligation(world),
                ("debt_reserve", _) => debt_reserve(world),
                ("instructions_sysvar", Some(composition)) => sysvar(tag, composition),
                ("withdraw_queue", Some(_)) => queue(world),
                ("perp_asset_map", Some(_)) => asset_map(world),
                ("payout_account", _) => holding(world, payout.unwrap()),
                _ => fixture.clone(),
            };
            as_in(account, fixture)
        })
        .collect()
}

/// The world's persistent accounts in place of the fixtures', each with the privileges the
/// instruction gives it.
fn overlay(world: &World, accounts: &mut [Account]) {
    for account in accounts {
        if let Some(kept) = world.accounts.get(&account.key) {
            *account = as_in(kept.clone(), account);
        }
    }
}

/// Phoenix's perp asset map with the markets at their index prices, as old as the world says.
fn asset_map(world: &World) -> Account {
    autopilot::asset_map(&autopilot::oracles_in(
        world.slot.saturating_sub(world.index_age),
    ))
}

/// The trader after a reduction that fills `fills` of each position, in basis points, and
/// costs `cost` dollars; the position at `grows`, if any, a lot larger.
fn reduced(before: &Trader, fills: [u16; MAX_MARKETS], cost: i64, grows: Option<usize>) -> Trader {
    let mut positions = before.positions;
    for ((lots, value), fill) in positions.iter_mut().zip(fills) {
        let fill = i64::from(fill);
        *lots -= *lots * fill / 10_000;
        *value -= *value * fill / 10_000;
    }
    if let Some(market) = grows {
        let (lots, value) = &mut positions[market];
        let step = if *lots < 0 { -1 } else { 1 };
        *lots += step;
        *value += step * PER_LOT[market];
    }
    Trader {
        equity: before.equity - cost,
        maintenance: maintenance_of(before, &positions),
        positions,
    }
}

/// The trader after `order` filled as `fill` says.
fn placed(before: &Trader, order: &Order, fill: Fill) -> Trader {
    let mut positions = before.positions;
    let filled = i64::try_from(order.lots).unwrap() * i64::from(fill.bps) / 10_000;
    let signed = if order.side == 0 { filled } else { -filled };
    let (lots, value) = &mut positions[order.market];
    *lots += signed;
    *value += signed * PER_LOT[order.market];
    Trader {
        equity: before.equity - fill.fee,
        maintenance: maintenance_of(before, &positions),
        positions,
    }
}

/// `accounts` as the runtime passes them: an address listed again is the same account.
fn entries(accounts: &[Account]) -> Vec<Entry> {
    accounts
        .iter()
        .enumerate()
        .map(|(at, account)| {
            match accounts[..at]
                .iter()
                .position(|earlier| earlier.key == account.key)
            {
                Some(first) => Entry::Duplicate(u8::try_from(first).unwrap()),
                None => Entry::Account(account.clone()),
            }
        })
        .collect()
}

/// The accounts and data of an owner instruction.
fn owners_call(world: &World, call: &Call) -> (Vec<Account>, Vec<u8>) {
    let tag = call.instruction.tag();
    match call.instruction {
        Instruction::UpdateSettings(change) => {
            let data = change.of(&world.state().settings);
            (
                owner_accounts(world, call, false, Vec::new()),
                [&[tag as u8][..], bytemuck::bytes_of(&data)].concat(),
            )
        }
        Instruction::DepositCollateral(asked)
        | Instruction::WithdrawCollateral(asked)
        | Instruction::Borrow(asked)
        | Instruction::Repay(asked) => (templated(world, call, None, None), amount(tag, asked)),
        Instruction::DepositMargin(asked) => (
            trading_accounts(world, call, &ops::DEPOSIT_MARGIN, 0),
            amount(tag, asked),
        ),
        Instruction::WithdrawMargin(asked) => {
            // On the host the trading venue pays no withdrawal: its queue shows the trader's
            // request as Phoenix leaves it when it queues one, in place of any before.
            let mut accounts = trading_accounts(world, call, &ops::WITHDRAW_MARGIN, 0);
            for account in &mut accounts {
                if account.key == WITHDRAW_QUEUE {
                    *account = as_in(queue_holding(Some(asked)), account);
                }
            }
            (accounts, amount(tag, asked))
        }
        Instruction::ClaimMargin => (
            trading_accounts(world, call, &Ember::ACCOUNTS, 0),
            without_arguments(tag),
        ),
        Instruction::PlaceOrder(order, _) => (
            trading_accounts(world, call, &ops::PLACE_ORDER, order.market),
            order.data(tag),
        ),
        Instruction::ReducePosition(order) => (
            trading_accounts(world, call, &MarketAccounts::ACCOUNTS, order.market),
            order.data(tag),
        ),
        Instruction::CancelOrders(market) => (
            trading_accounts(world, call, &MarketAccounts::ACCOUNTS, market),
            without_arguments(tag),
        ),
        Instruction::WithdrawTokens {
            source,
            destination,
            portion,
        } => {
            let asked = portion.of(world.balance(&HOLDINGS[source].key));
            let between = vec![
                holding(world, source),
                holding(world, destination),
                token_program(),
            ];
            (
                owner_accounts(world, call, false, between),
                amount(tag, asked),
            )
        }
        Instruction::CloseTokenAccount(place) => (
            owner_accounts(
                world,
                call,
                true,
                vec![holding(world, place), token_program()],
            ),
            without_arguments(tag),
        ),
        Instruction::WithdrawLamports => (
            owner_accounts(world, call, true, Vec::new()),
            without_arguments(tag),
        ),
        _ => unreachable!("{} is not the owner's", tag.name()),
    }
}

/// Runs `call` on `world`.
fn run_call(world: &World, call: &Call) -> Ran {
    let env = TestEnv::in_slot(world.slot, world.time);
    let tag = call.instruction.tag();
    let mut trader_after = None;
    let (mut accounts, data) = match call.instruction {
        Instruction::ApplySettings => (
            vec![
                world.accounts[&home()].clone().writable(),
                event_authority(),
                program(),
            ],
            without_arguments(tag),
        ),
        Instruction::TopUpTrading { gain, composition } => {
            let after = Trader {
                equity: world.trader.equity + gain,
                ..world.trader
            };
            phoenix::will_view(&env, &[world.trader.views(), after.views()].concat());
            trader_after = Some(after);
            (
                templated(world, call, Some(composition), None),
                without_arguments(tag),
            )
        }
        Instruction::RepayLending(composition) | Instruction::ReturnExcess(composition) => {
            phoenix::will_view(&env, &[world.trader.views(), world.trader.views()].concat());
            (
                templated(world, call, Some(composition), None),
                without_arguments(tag),
            )
        }
        Instruction::ReduceTrading {
            fills,
            loss,
            grows,
            composition,
        } => {
            let after = reduced(&world.trader, fills, loss, grows);
            phoenix::will_view(&env, &[world.trader.views(), after.views()].concat());
            trader_after = Some(after);
            (
                templated(world, call, Some(composition), None),
                without_arguments(tag),
            )
        }
        Instruction::FinishWithdrawal {
            payout,
            composition,
        } => (
            templated(world, call, Some(composition), Some(payout)),
            without_arguments(tag),
        ),
        Instruction::WithdrawMargin(_) => {
            phoenix::will_view(&env, &world.trader.views());
            owners_call(world, call)
        }
        Instruction::PlaceOrder(order, fill) => {
            let after = placed(&world.trader, &order, fill);
            phoenix::will_view(&env, &after.views());
            trader_after = Some(after);
            owners_call(world, call)
        }
        _ => owners_call(world, call),
    };
    overlay(world, &mut accounts);
    if let Some(Tamper { place, swap }) = call.tamper {
        let count = accounts.len();
        let tampered = &mut accounts[place % count];
        match swap {
            Swap::Stranger => *tampered = as_in(world.accounts[&STRANGER].clone(), tampered),
            Swap::Unsigned => tampered.signer = false,
            Swap::ReadOnly => tampered.writable = false,
        }
    }
    let outcome = run(&entries(&accounts), &data, &env);
    Ran {
        accounts,
        outcome,
        trader_after,
    }
}

/// The world after `ran` succeeded: the accounts it keeps as the instruction left them, the
/// trader as Hawkeye showed it after, and the owner's withdrawal in the queue in place of any
/// request there.
fn adopt(world: &mut World, call: &Call, ran: &Ran) {
    for account in &ran.outcome.accounts {
        if let Some(kept) = world.accounts.get_mut(&account.key) {
            *kept = Account {
                signer: false,
                writable: false,
                ..account.clone()
            };
        }
    }
    if let Some(after) = ran.trader_after {
        world.trader = after;
    }
    // On the host the trading venue queues every withdrawal: it pays none at once.
    if let Instruction::WithdrawMargin(asked) = call.instruction {
        world.queued = Some(asked);
    }
}

// ---------------------------------------------------------------------------------------------
// What must hold.

/// What the decision counts as paid of the trader's equity: its request in the queue and the
/// queue's fee for it, in base units of USDC.
fn queued_total(world: &World) -> i128 {
    world
        .queued
        .map_or(0, |asked| i128::from(asked) + ENQUEUEING_FEE)
}

/// The trader's equity and maintenance margin in base units of USDC, `paid` counted as gone.
fn health(trader: &Trader, paid: i128) -> (i128, i128) {
    let micros = |dollars: i128| dollars * 1_000_000;
    (
        micros(i128::from(trader.equity)) - paid,
        micros(i128::from(trader.maintenance)),
    )
}

/// Whether `trader`, `paid` counted as gone, is below `ratio` of its maintenance margin: never
/// without one, as the rule and the envelope compare.
fn below(trader: &Trader, paid: i128, ratio: Bps) -> bool {
    let (equity, maintenance) = health(trader, paid);
    maintenance != 0 && equity * 10_000 < i128::from(ratio.get()) * maintenance
}

/// Whether `trader`, `paid` counted as gone, is above `ratio` of its maintenance margin: any
/// positive equity without one.
fn above(trader: &Trader, paid: i128, ratio: Bps) -> bool {
    let (equity, maintenance) = health(trader, paid);
    if maintenance == 0 {
        return equity > 0;
    }
    equity * 10_000 > i128::from(ratio.get()) * maintenance
}

/// Whether the obligation's debt is above `ratio` of the debt klend liquidates at.
fn above_trigger(values: &Values, ratio: Bps) -> bool {
    values.debt * 10_000 > u128::from(ratio.get()) * values.liquidation
}

/// Whether the obligation's debt is above `ratio` of its collateral.
fn above_cap(values: &Values, ratio: Bps) -> bool {
    values.debt * 10_000 > u128::from(ratio.get()) * values.collateral
}

/// Whether equity over maintenance margin rose from `before` to `after`, `paid` counted as gone
/// in both.
fn rose(before: &Trader, after: &Trader, paid: i128) -> bool {
    let (equity_before, maintenance_before) = health(before, paid);
    let (equity_after, maintenance_after) = health(after, paid);
    equity_after * maintenance_before > equity_before * maintenance_after
}

/// Whether a position is larger `after` than `before`, on the other side, or new.
fn grew(before: &Trader, after: &Trader) -> bool {
    before
        .positions
        .iter()
        .zip(&after.positions)
        .any(|(&(was, _), &(is, _))| {
            is != 0 && (is.signum() != was.signum() || is.unsigned_abs() > was.unsigned_abs())
        })
}

/// Each address of `accounts` once, at its first place.
fn first_places(accounts: &[Account]) -> impl Iterator<Item = usize> + '_ {
    (0..accounts.len()).filter(|&at| {
        accounts[..at]
            .iter()
            .all(|earlier| earlier.key != accounts[at].key)
    })
}

/// Where `tag` takes the account named `name`.
fn place_of(tag: Tag, name: &str) -> usize {
    tag.accounts()
        .iter()
        .position(|spec| spec.name == name)
        .unwrap()
}

/// Checks what an instruction that succeeded did, against the world before it.
fn check_success(world: &World, call: &Call, ran: &Ran) {
    let before = world.state();
    let account = ran
        .outcome
        .accounts
        .iter()
        .find(|account| account.key == home())
        .unwrap_or(&world.accounts[&home()]);
    let after = read(account);
    check_composition(call);
    check_money(call, ran, account);
    check_identity(call, ran, account, &before, &after);
    check_settings(world, call, &before, &after);
    check_record(world, call, ran, &before, &after);
    check_envelope(world, call, ran);
    check_rule(world, call, ran);
    check_events(world, call, ran, &before, &after);
}

/// The composition guard (T-29, T-86): an instruction of the autopilot runs only among what a
/// keeper needs, never after another program's instruction; after Lighthouse's, only
/// `finish_withdrawal` runs, never a remedy.
fn check_composition(call: &Call) {
    let tag = call.instruction.tag();
    match call.instruction.composition() {
        Some(Composition::AfterForeign) => {
            panic!("{} ran after another program's instruction", tag.name());
        }
        Some(Composition::AfterLighthouse) if tag != Tag::FinishWithdrawal => {
            panic!("{} ran after Lighthouse's instruction", tag.name());
        }
        _ => {}
    }
}

/// Invariants 1 and 2: where tokens and lamports went.
fn check_money(call: &Call, ran: &Ran, account: &Account) {
    let tag = call.instruction.tag();
    let name = tag.name();
    let owners = !tag.is_permissionless();
    let mut minted: BTreeMap<Pubkey, i128> = BTreeMap::new();
    let mut lamports = 0_i128;
    for at in first_places(&ran.accounts) {
        let (was, is) = (&ran.accounts[at], &ran.outcome.accounts[at]);
        if let Some((mint, holder, held)) = tokens(was) {
            let now = tokens(is).map_or(0, |(_, _, now)| now);
            if now < held {
                assert_eq!(
                    holder,
                    home(),
                    "{name}: tokens left a token account not the account's"
                );
            }
            if now > held {
                assert!(
                    holder == home() || (holder == OWNER && owners),
                    "{name}: tokens reached a token account of {holder:?}"
                );
            }
            *minted.entry(mint).or_default() += i128::from(now) - i128::from(held);
        }
        if is.lamports > was.lamports {
            assert!(
                is.key == home() || (is.key == OWNER && owners),
                "{name}: lamports reached {:?}",
                is.key
            );
        }
        lamports += i128::from(is.lamports) - i128::from(was.lamports);
    }
    assert!(
        minted.values().all(|&change| change == 0),
        "{name}: tokens appeared or vanished: {minted:?}"
    );
    assert_eq!(lamports, 0, "{name}: lamports appeared or vanished");
    assert!(
        account.lamports >= TestEnv::rent(BallastAccount::LEN),
        "{name}: the account fell below its rent"
    );
}

/// Invariants 6 and 9: what the account is and what it pinned. And what a transaction passes
/// read-only, the instruction leaves as it was; an owner instruction runs only with the
/// owner's signature.
fn check_identity(
    call: &Call,
    ran: &Ran,
    account: &Account,
    before: &BallastAccount,
    after: &BallastAccount,
) {
    let tag = call.instruction.tag();
    let name = tag.name();
    assert_eq!(account.owner, ballast_program::ID, "{name}");
    assert_eq!(account.data.len(), BallastAccount::LEN, "{name}");
    let identity = |state: &BallastAccount| {
        (
            state.discriminator,
            state.version,
            state.bump,
            state.index,
            state.owner,
        )
    };
    assert_eq!(
        identity(after),
        identity(before),
        "{name}: the account's identity changed"
    );
    assert_eq!(
        (after.lending, after.trading),
        (before.lending, before.trading),
        "{name}: the pinned venues changed"
    );
    for at in first_places(&ran.accounts) {
        if !ran.accounts[at].writable {
            assert_eq!(
                ran.outcome.accounts[at], ran.accounts[at],
                "{name}: wrote an account passed read-only"
            );
        }
    }
    if !tag.is_permissionless() {
        assert!(
            ran.accounts
                .iter()
                .any(|account| account.key == OWNER && account.signer),
            "{name} ran without the owner's signature"
        );
    }
}

/// Invariant 7, the delay's rule whole: `update_settings` puts a change that adds no risk in
/// force at once and cancels a pending one, and schedules a riskier one for after the delay,
/// leaving the settings in force as they were; `apply_settings` puts in force what was pending,
/// once due, and clears it. No other instruction touches either.
fn check_settings(world: &World, call: &Call, before: &BallastAccount, after: &BallastAccount) {
    match call.instruction {
        Instruction::UpdateSettings(change) => {
            let sent = change.of(&before.settings);
            let Ok(new) = sent.settings() else {
                panic!("update_settings accepted settings its rules refuse");
            };
            if world.settings().is_risk_increase_to(&new) {
                assert_eq!(
                    after.settings, before.settings,
                    "a riskier change applied at once"
                );
                assert_eq!(
                    after.pending,
                    PendingSettings::scheduled(sent, world.time + SETTINGS_DELAY_SECONDS),
                    "a riskier change not scheduled for after the delay"
                );
            } else {
                assert_eq!(
                    after.settings, sent,
                    "a change that adds no risk not applied"
                );
                assert_eq!(
                    after.pending,
                    PendingSettings::NONE,
                    "a change that adds no risk left another pending"
                );
            }
        }
        Instruction::ApplySettings => {
            let Some((pending, effective_at)) = before.pending.get() else {
                panic!("apply_settings ran with nothing pending");
            };
            assert!(world.time >= effective_at, "applied before the delay");
            assert_eq!(after.settings, pending, "applied what was not pending");
            assert_eq!(
                after.pending,
                PendingSettings::NONE,
                "applied and left pending"
            );
        }
        _ => {
            let name = call.instruction.tag().name();
            assert_eq!(
                after.settings, before.settings,
                "{name} changed the settings in force"
            );
            assert_eq!(
                after.pending, before.pending,
                "{name} changed the pending settings"
            );
        }
    }
}

/// The withdrawal record: only a repayment records one, and only `finish_withdrawal` notes a
/// missed payout or clears it, with the payout or after the window. While one is pending, no
/// withdrawal from the trading venue can replace its request.
fn check_record(
    world: &World,
    call: &Call,
    ran: &Ran,
    before: &BallastAccount,
    after: &BallastAccount,
) {
    let tag = call.instruction.tag();
    let name = tag.name();
    let record = before.withdrawal.get();
    if after.withdrawal != before.withdrawal {
        match (tag, record, after.withdrawal.get()) {
            (Tag::RepayLending | Tag::ReturnExcess, None, Some(asked)) => {
                assert_eq!(
                    (asked.slot, asked.remedy),
                    (world.slot, tag as u8),
                    "{name}"
                );
                assert_eq!(asked.unpaid_since, None, "{name}");
            }
            (Tag::FinishWithdrawal, Some(was), None) => {
                let payout = &ran.accounts[place_of(tag, "payout_account")];
                let held = tokens(payout).map_or(0, |(_, _, held)| held);
                let window_passed = was
                    .unpaid_since
                    .is_some_and(|since| world.slot >= since + PAYOUT_WINDOW_SLOTS);
                assert!(
                    held >= was.amount || window_passed,
                    "cleared {was:?} with {held} in the payout account, the window not passed"
                );
            }
            (Tag::FinishWithdrawal, Some(was), Some(is)) => {
                assert_eq!(was.unpaid_since, None, "a missed payout noted twice");
                assert_eq!(
                    is,
                    AutopilotWithdrawal {
                        unpaid_since: Some(world.slot),
                        ..was
                    },
                    "a finish only notes when it first missed the payout"
                );
            }
            _ => panic!("{name} changed the withdrawal record"),
        }
    }
    // The owner's withdrawal reads only the record; a repayment, the trader's request in the
    // queue too.
    if tag == Tag::WithdrawMargin {
        assert_eq!(record, None, "{name} ran while a withdrawal was pending");
    }
    if matches!(tag, Tag::RepayLending | Tag::ReturnExcess) {
        assert_eq!(
            (record, world.queued),
            (None, None),
            "{name} ran while a withdrawal was pending"
        );
    }
    if tag == Tag::FinishWithdrawal {
        assert!(record.is_some(), "a finish without a withdrawal");
    }
}

/// The envelope (ADR 0008): an owner's operation that adds risk leaves its venue within the
/// settings in force, as the venue reads after it: an obligation refreshed in the slot and,
/// with debt, priced past every check.
fn check_envelope(world: &World, call: &Call, ran: &Ran) {
    let settings = world.settings();
    let name = call.instruction.tag().name();
    match call.instruction {
        Instruction::WithdrawCollateral(_) | Instruction::Borrow(_) => {
            let Lending {
                values,
                fresh,
                checks,
            } = world.lending;
            assert!(fresh, "{name} on a stale obligation");
            assert!(
                values.debt == 0 || checks == PriceChecks::ALL.bits(),
                "{name} on prices that failed a check"
            );
            assert!(
                !above_cap(&values, settings.lending.borrow_cap_ltv),
                "{name} left the debt above the borrow cap"
            );
            assert!(
                !above_trigger(&values, settings.lending.trigger),
                "{name} left the debt above the trigger"
            );
        }
        // The request counts as paid: Phoenix keeps the collateral until the crank pays it.
        Instruction::WithdrawMargin(asked) => assert!(
            !below(&world.trader, i128::from(asked), settings.trading.min),
            "{name} left the trader below its minimum"
        ),
        Instruction::PlaceOrder(..) => assert!(
            !below(&ran.trader_after.unwrap(), 0, settings.trading.min),
            "{name} left the trader below its minimum"
        ),
        _ => {}
    }
}

/// Invariant 3 for the remedies: each runs in `Protect`, only as the rule decides from the
/// world's values, and leaves its venue healthier, no position grown.
fn check_rule(world: &World, call: &Call, ran: &Ran) {
    let tag = call.instruction.tag();
    if !remedy(tag) {
        return;
    }
    let name = tag.name();
    let settings = world.settings();
    assert_eq!(settings.mode, Mode::Protect, "{name} outside `Protect`");
    let paid = queued_total(world);
    let below_minimum = below(&world.trader, paid, settings.trading.min);
    let lending = world.lending.values;
    let past_trigger = above_trigger(&lending, settings.lending.trigger);
    match tag {
        Tag::TopUpTrading => {
            assert!(
                below_minimum,
                "a top-up with the trader not below its minimum"
            );
            assert!(
                !above_cap(&lending, settings.lending.borrow_cap_ltv) && !past_trigger,
                "a top-up borrowed past the lending envelope"
            );
            assert!(
                rose(&world.trader, &ran.trader_after.unwrap(), paid),
                "a top-up left the trader no healthier"
            );
        }
        Tag::ReduceTrading => {
            let hedge_first = settings.deleverage_order == DeleverageOrder::TradingFirst;
            assert!(
                below_minimum || (past_trigger && hedge_first),
                "a reduction the rule does not decide"
            );
            if world.state().withdrawal.get().is_some() || world.queued.is_some() {
                assert!(
                    below_minimum,
                    "a reduction for lending while a withdrawal is pending"
                );
            }
            let trader_after = ran.trader_after.unwrap();
            assert!(
                !grew(&world.trader, &trader_after),
                "a reduction grew a position"
            );
            assert!(
                rose(&world.trader, &trader_after, paid),
                "a reduction left the trader no healthier"
            );
        }
        Tag::RepayLending => assert!(past_trigger, "a repayment below the trigger"),
        Tag::ReturnExcess => assert!(
            above(&world.trader, paid, settings.trading.max),
            "a return with the trader not above its maximum"
        ),
        _ => {}
    }
}

/// The header of an event's data.
fn header(data: &[u8]) -> Header {
    let event = data.strip_prefix(&ballast_program::events::TAG).unwrap();
    bytemuck::pod_read_unaligned(&event[..size_of::<Header>()])
}

/// Events: each about the account, at the instruction's moment, numbered on from its count.
fn check_events(
    world: &World,
    call: &Call,
    ran: &Ran,
    before: &BallastAccount,
    after: &BallastAccount,
) {
    let name = call.instruction.tag().name();
    let headers: Vec<Header> = ran.outcome.events.iter().map(|data| header(data)).collect();
    assert!(!headers.is_empty(), "{name} succeeded and emitted nothing");
    for (seq, header) in (before.event_count.get() + 1..).zip(&headers) {
        assert_eq!(
            header.account,
            home(),
            "{name}: an event about another account"
        );
        assert_eq!(header.seq.get(), seq, "{name}: events out of sequence");
        assert_eq!(
            (header.slot.get(), header.unix_timestamp.get()),
            (world.slot, world.time),
            "{name}: an event at another moment"
        );
    }
    assert_eq!(
        after.event_count.get(),
        before.event_count.get() + u64::try_from(headers.len()).unwrap(),
        "{name}: events not counted"
    );
}

/// Runs `call` on `world`, checks it if it succeeds and then takes its outcome. Returns whether
/// it succeeded.
fn step(world: &mut World, call: &Call) -> bool {
    let ran = run_call(world, call);
    let succeeded = ran.outcome.result.is_ok();
    if succeeded {
        check_success(world, call, &ran);
        adopt(world, call, &ran);
    }
    succeeded
}

/// Invariant 8: from `world`, the owner takes everything out of the account, each step its
/// own transaction: each token account's tokens to the owner's token account of the mint, the
/// token account closed, its rent to the owner; then the lamports above the account's rent.
fn assert_exit(world: &World) {
    let mut world = world.clone();
    let by_owner = |instruction| Call {
        instruction,
        by: Party::Owner,
        tamper: None,
    };
    for (place, holding) in HOLDINGS.iter().enumerate().take(ACCOUNTS_HOLDINGS) {
        if tokens(&world.accounts[&holding.key]).is_none() {
            continue;
        }
        let held = world.balance(&holding.key);
        let destination = owners(&holding.mint);
        let received = world.balance(&HOLDINGS[destination].key);
        if held > 0 {
            let call = by_owner(Instruction::WithdrawTokens {
                source: place,
                destination,
                portion: Portion::All,
            });
            assert!(
                step(&mut world, &call),
                "the owner cannot take {holding:?} out"
            );
            assert_eq!(world.balance(&holding.key), 0);
            assert_eq!(world.balance(&HOLDINGS[destination].key), received + held);
        }
        let rent = world.accounts[&holding.key].lamports;
        let owners_lamports = world.accounts[&OWNER].lamports;
        let call = by_owner(Instruction::CloseTokenAccount(place));
        assert!(
            step(&mut world, &call),
            "the owner cannot close {holding:?}"
        );
        assert_eq!(world.accounts[&OWNER].lamports, owners_lamports + rent);
    }
    let rent = TestEnv::rent(BallastAccount::LEN);
    let above_rent = world.accounts[&home()].lamports - rent;
    let call = by_owner(Instruction::WithdrawLamports);
    if above_rent == 0 {
        let ran = run_call(&world, &call);
        assert_eq!(ran.outcome.result, Err(BallastError::ZeroAmount.into()));
    } else {
        assert!(
            step(&mut world, &call),
            "the owner cannot take the lamports out"
        );
        assert_eq!(world.accounts[&home()].lamports, rent);
    }
}

/// Once the trading venue dropped the request of a withdrawal the account records, anyone
/// clears the record within the window: `finish_withdrawal` repays with the payout if it
/// finds it, else notes the miss and clears the record once the window has passed since. On a
/// lending venue refreshed in the slot, whatever else the world holds; anyone first creates
/// again the associated token accounts the instruction takes, if the owner closed them.
fn assert_record_clears(world: &World) {
    let Some(record) = world.state().withdrawal.get() else {
        return;
    };
    let mut world = world.clone();
    world.queued = None;
    world.lending.fresh = true;
    world.lending.checks = PriceChecks::ALL.bits();
    world.recreate(USDC_ATA);
    world.recreate(PAYOUT_ATA);
    let call = Call {
        instruction: Instruction::FinishWithdrawal {
            payout: PAYOUT_ATA,
            composition: Composition::Alone,
        },
        by: Party::Keeper,
        tamper: None,
    };
    for _ in 0..2 {
        let ran = run_call(&world, &call);
        match ran.outcome.result {
            Ok(()) => {
                check_success(&world, &call, &ran);
                adopt(&mut world, &call, &ran);
            }
            Err(error) => assert_eq!(
                error,
                BallastError::PayoutNotFound.into(),
                "a dropped withdrawal cannot be finished"
            ),
        }
        if world.state().withdrawal.get().is_none() {
            return;
        }
        world.slot += PAYOUT_WINDOW_SLOTS;
    }
    panic!("a dropped withdrawal is still recorded after the window: {record:?}");
}

/// Successes of each instruction across sequences, by tag.
type Successes = BTreeMap<u8, usize>;

/// Runs `steps` from `world`, checking everything after each.
fn run_sequence(mut world: World, steps: &[Step], successes: &mut Successes) {
    assert_exit(&world);
    assert_record_clears(&world);
    for next in steps {
        // A failed instruction changes nothing, so nothing new is left to probe after it.
        let changed = match next {
            Step::Call(call) => {
                let succeeded = step(&mut world, call);
                if succeeded {
                    *successes.entry(call.instruction.tag() as u8).or_default() += 1;
                }
                succeeded
            }
            Step::Move(movement) => {
                movement.apply(&mut world);
                true
            }
        };
        if changed {
            assert_exit(&world);
            assert_record_clears(&world);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Generators.

/// The settings the owner sends: the same, any field moved either way, a change that waits the
/// delay, or any mode's byte.
fn change() -> impl Strategy<Value = Change> {
    prop_oneof![
        1 => Just(Change::Same),
        4 => (0u8..10, -3_000i32..=3_000).prop_map(|(field, by)| Change::Nudge { field, by }),
        3 => riskier(),
        1 => (0u8..=3).prop_map(Change::Mode),
    ]
}

/// A change that `is_risk_increase_to` holds riskier and that keeps the fixtures' settings
/// valid, so `update_settings` schedules it: a band lowered, the lending band or the cap
/// raised, more slippage, a lower return threshold, the other reduction order, a lower mode.
fn riskier() -> impl Strategy<Value = Change> {
    let nudge = |field| move |by| Change::Nudge { field, by };
    prop_oneof![
        (0u8..=2, -3_000i32..=-1).prop_map(|(field, by)| Change::Nudge { field, by }),
        (1i32..=1_000).prop_map(nudge(3)),
        (1i32..=2_000).prop_map(nudge(4)),
        (1i32..=3_000).prop_map(nudge(5)),
        (1i32..=200).prop_map(nudge(6)),
        (-50i32..=-1).prop_map(nudge(7)),
        Just(Change::Nudge { field: 8, by: 0 }),
        Just(Change::Nudge { field: 9, by: -1 }),
    ]
}

fn composition() -> impl Strategy<Value = Composition> {
    prop_oneof![
        8 => Just(Composition::Alone),
        1 => Just(Composition::AfterComputeBudget),
        1 => Just(Composition::AfterLighthouse),
        1 => Just(Composition::AfterForeign),
    ]
}

fn portion() -> impl Strategy<Value = Portion> {
    prop_oneof![
        2 => Just(Portion::All),
        2 => (0u16..=10_000).prop_map(Portion::Share),
        1 => (0u64..=6_000 * DOLLAR).prop_map(Portion::Exactly),
    ]
}

/// An order: on a market the configuration pins, mostly on a side, mostly of some lots, mostly
/// limited within 10% of the market's index price.
fn order_args() -> impl Strategy<Value = Order> {
    (
        0..MAX_MARKETS,
        prop_oneof![10 => 0u8..=1, 1 => Just(2u8)],
        prop_oneof![1 => Just(0u64), 10 => 1u64..=40],
        prop_oneof![1 => Just(0u64), 10 => 9_000u64..=11_000],
    )
        .prop_map(|(market, side, lots, limit_bps)| Order {
            market,
            side,
            lots,
            limit: INDEX_PRICES[market] * limit_bps / 10_000,
        })
}

fn instruction() -> impl Strategy<Value = Instruction> {
    let place = 0..HOLDINGS_LEN;
    let usdc = 0..=3_000 * DOLLAR;
    prop_oneof![
        6 => change().prop_map(Instruction::UpdateSettings),
        2 => usdc.clone().prop_map(Instruction::DepositCollateral),
        3 => usdc.clone().prop_map(Instruction::WithdrawCollateral),
        3 => usdc.clone().prop_map(Instruction::Borrow),
        2 => usdc.clone().prop_map(Instruction::Repay),
        2 => usdc.prop_map(Instruction::DepositMargin),
        3 => prop_oneof![1..=50 * DOLLAR, 0..=6_000 * DOLLAR].prop_map(Instruction::WithdrawMargin),
        1 => Just(Instruction::ClaimMargin),
        4 => (order_args(), 0u16..=10_000, 0i64..=3)
            .prop_map(|(order, bps, fee)| Instruction::PlaceOrder(order, Fill { bps, fee })),
        2 => order_args().prop_map(Instruction::ReducePosition),
        1 => (0..MAX_MARKETS).prop_map(Instruction::CancelOrders),
        5 => (place.clone(), place.clone(), portion(), proptest::bool::weighted(0.7)).prop_map(
            |(source, destination, portion, matched)| {
                // Mostly from one of the account's token accounts to the owner's of its mint.
                let (source, destination) = if matched {
                    let source = source % ACCOUNTS_HOLDINGS;
                    (source, owners(&HOLDINGS[source].mint))
                } else {
                    (source, destination)
                };
                Instruction::WithdrawTokens { source, destination, portion }
            }
        ),
        3 => prop_oneof![4 => 0..ACCOUNTS_HOLDINGS, 1 => place.clone()]
            .prop_map(Instruction::CloseTokenAccount),
        2 => Just(Instruction::WithdrawLamports),
        5 => Just(Instruction::ApplySettings),
        9 => (-200i64..=3_000, composition())
            .prop_map(|(gain, composition)| Instruction::TopUpTrading { gain, composition }),
        2 => composition().prop_map(Instruction::RepayLending),
        2 => composition().prop_map(Instruction::ReturnExcess),
        9 => (
            proptest::array::uniform3(0u16..=10_000),
            0i64..=60,
            proptest::option::weighted(0.15, 0..MAX_MARKETS),
            composition(),
        )
            .prop_map(|(fills, loss, grows, composition)| Instruction::ReduceTrading {
                fills,
                loss,
                grows,
                composition,
            }),
        6 => (prop_oneof![8 => Just(PAYOUT_ATA), 4 => Just(2usize), 1 => place], composition())
            .prop_map(|(payout, composition)| Instruction::FinishWithdrawal { payout, composition }),
    ]
}

fn call() -> impl Strategy<Value = Call> {
    let tamper = proptest::option::weighted(
        0.1,
        (
            0usize..64,
            prop_oneof![
                Just(Swap::Stranger),
                Just(Swap::Unsigned),
                Just(Swap::ReadOnly)
            ],
        )
            .prop_map(|(place, swap)| Tamper { place, swap }),
    );
    (instruction(), 0u8..10, tamper).prop_map(|(instruction, who, tamper)| {
        // The owner signs its own instructions, mostly; a keeper anyone's, mostly.
        let by = if instruction.tag().is_permissionless() {
            match who {
                0..6 => Party::Keeper,
                6..8 => Party::Stranger,
                _ => Party::Owner,
            }
        } else {
            match who {
                0..8 => Party::Owner,
                8 => Party::Keeper,
                _ => Party::Stranger,
            }
        };
        Call {
            instruction,
            by,
            tamper,
        }
    })
}

/// klend's values for `collateral` and `debt` dollars when it liquidates at `liquidation_bps`
/// of the collateral and lends up to 10 points below that.
fn values(collateral: u128, debt: u128, liquidation_bps: u128) -> Values {
    Values {
        collateral,
        debt,
        allowed: collateral * (liquidation_bps - 1_000) / 10_000,
        liquidation: collateral * liquidation_bps / 10_000,
    }
}

fn lending() -> impl Strategy<Value = Lending> {
    // Liquidation at 50% to 90% of the collateral: with the fixtures' settings, the trigger
    // binds before the borrow cap below two thirds, the cap above.
    let liquidation = 5_000u128..=9_000;
    let values = prop_oneof![
        // Debt as a share of the collateral, from none to past liquidation.
        6 => (0u128..=20_000, 0u128..=12_000, liquidation.clone()).prop_map(
            |(collateral, ltv_bps, liquidation)| {
                values(collateral, collateral * ltv_bps / 10_000, liquidation)
            }
        ),
        // Any debt against any collateral.
        1 => (0u128..=20_000, 0u128..=24_000, liquidation).prop_map(
            |(collateral, debt, liquidation)| values(collateral, debt, liquidation)
        ),
    ];
    (
        values,
        proptest::bool::weighted(0.9),
        prop_oneof![6 => Just(PriceChecks::ALL.bits()), 1 => 0u8..64],
    )
        .prop_map(|(values, fresh, checks)| Lending {
            values,
            fresh,
            checks,
        })
}

fn trader() -> impl Strategy<Value = Trader> {
    let lots = || proptest::array::uniform3(prop_oneof![1 => Just(0i64), 2 => -200i64..=200]);
    // Maintenance margin 1% to 5% of the positions' value; equity from a loss to 17 times it,
    // often below the fixtures' minimum of 6 times it, where the autopilot acts.
    let ratio = prop_oneof![3 => -10_000i64..60_000, 2 => 60_000i64..=170_000];
    let consistent = (lots(), 100u64..=500, ratio).prop_map(|(lots, margin_bps, ratio_bps)| {
        let positions = positions(lots);
        let maintenance =
            u64::try_from(notional(&positions) * u128::from(margin_bps) / 10_000).unwrap();
        let equity = if maintenance == 0 {
            ratio_bps / 100
        } else {
            i64::try_from(i128::from(maintenance) * i128::from(ratio_bps) / 10_000).unwrap()
        };
        Trader {
            equity,
            maintenance,
            positions,
        }
    });
    // Any equity and maintenance margin, whatever the positions.
    let any =
        (-500i64..=6_000, 0u64..=600, lots()).prop_map(|(equity, maintenance, lots)| Trader {
            equity,
            maintenance,
            positions: positions(lots),
        });
    prop_oneof![4 => consistent, 1 => any]
}

/// How old the markets' index prices are, in slots: mostly fresh enough for a reduction.
fn index_age() -> impl Strategy<Value = u64> {
    prop_oneof![4 => 0u64..=50, 1 => 51u64..=80]
}

fn movement() -> impl Strategy<Value = Move> {
    prop_oneof![
        // Seconds mostly short of the settings' delay, or past it.
        4 => (
            prop_oneof![Just(1u64), 1u64..=60, 100u64..=400],
            prop_oneof![0i64..=600, SETTINGS_DELAY_SECONDS..=2 * SETTINGS_DELAY_SECONDS],
        )
            .prop_map(|(slots, seconds)| Move::Wait { slots, seconds }),
        3 => lending().prop_map(Move::Lending),
        3 => trader().prop_map(Move::Trader),
        2 => (any::<bool>(), 0..HOLDINGS_LEN).prop_map(|(pays, into)| Move::Crank { pays, into }),
        2 => (0..HOLDINGS_LEN, 0..=3_000 * DOLLAR).prop_map(|(to, amount)| Move::Gift { to, amount }),
        1 => (0u64..=1_000_000_000).prop_map(Move::Lamports),
        1 => index_age().prop_map(Move::Index),
    ]
}

fn steps() -> impl Strategy<Value = Vec<Step>> {
    proptest::collection::vec(
        prop_oneof![
            7 => call().prop_map(Step::Call),
            3 => movement().prop_map(Step::Move),
        ],
        1..=32,
    )
}

/// A withdrawal the autopilot asked for: its amount, how many slots ago, how many slots ago a
/// finish first missed its payout, if one did, `return_excess`'s if `excess`, and where it is:
/// still queued, paid into a token account of the account's (at its place in [`HOLDINGS`]), or
/// dropped.
#[derive(Clone, Copy, Debug)]
struct Asked {
    amount: u64,
    ago: u64,
    missed_ago: Option<u64>,
    excess: bool,
    status: Status,
}

#[derive(Clone, Copy, Debug)]
enum Status {
    Queued,
    Paid(usize),
    Dropped,
}

fn asked() -> impl Strategy<Value = Asked> {
    (
        DOLLAR..=3_000 * DOLLAR,
        0u64..=500,
        proptest::option::weighted(0.4, 0u64..=400),
        any::<bool>(),
        prop_oneof![
            2 => Just(Status::Queued),
            1 => prop_oneof![Just(1usize), Just(2), Just(4)].prop_map(Status::Paid),
            1 => Just(Status::Dropped),
        ],
    )
        .prop_map(|(amount, ago, missed_ago, excess, status)| Asked {
            amount,
            ago,
            // A finish refuses while the request is queued, and misses only after it was asked.
            missed_ago: missed_ago
                .filter(|_| !matches!(status, Status::Queued))
                .map(|missed| missed.min(ago)),
            excess,
            status,
        })
}

/// What a sequence starts from, before it is a world.
#[derive(Clone, Copy, Debug)]
struct Start {
    mode: u8,
    slippage: u32,
    /// A change the owner asked for, and when it is due from the start.
    pending: Option<(Change, i64)>,
    asked: Option<Asked>,
    held: [u64; HOLDINGS_LEN],
    above_rent: u64,
    event_count: u64,
    lending: Lending,
    trader: Trader,
    index_age: u64,
}

fn start() -> impl Strategy<Value = Start> {
    let held = prop_oneof![1 => Just(0u64), 2 => 0..=5_000 * DOLLAR];
    (
        (
            prop_oneof![3 => Just(2u8), 1 => Just(1u8), 1 => Just(0u8)],
            0u32..=1_000,
            proptest::option::weighted(
                0.4,
                (
                    riskier(),
                    -2 * SETTINGS_DELAY_SECONDS..=SETTINGS_DELAY_SECONDS,
                ),
            ),
            proptest::option::weighted(0.4, asked()),
        ),
        (
            proptest::array::uniform11(held),
            prop_oneof![1 => Just(0u64), 3 => 0u64..=1_000_000_000],
            1u64..=10_000,
        ),
        (lending(), trader(), index_age()),
    )
        .prop_map(
            |(
                (mode, slippage, pending, asked),
                (held, above_rent, event_count),
                (lending, trader, index_age),
            )| Start {
                mode,
                slippage,
                pending,
                asked,
                held,
                above_rent,
                event_count,
                lending,
                trader,
                index_age,
            },
        )
}

impl Start {
    /// The world it describes. A pending change is kept only if `update_settings` would have
    /// scheduled it: valid, and riskier than the settings in force.
    fn world(self) -> World {
        let mut settings = settings();
        settings.max_slippage = Bps::new(self.slippage);
        let mut data = SettingsData::from(&settings);
        data.mode = self.mode;
        let in_force = data.settings().unwrap();
        let pending = self
            .pending
            .map(|(change, due)| (change.of(&data), due))
            .filter(|(pending, _)| {
                pending
                    .settings()
                    .is_ok_and(|riskier| in_force.is_risk_increase_to(&riskier))
            })
            .map_or(PendingSettings::NONE, |(pending, due)| {
                PendingSettings::scheduled(pending, START_TIME + due)
            });
        let mut state = kamino::opened(phoenix::opened(state(&in_force, pending)));
        state.event_count = self.event_count.into();
        let mut held = self.held;
        let mut queued = None;
        if let Some(asked) = self.asked {
            let remedy = if asked.excess {
                Tag::ReturnExcess
            } else {
                Tag::RepayLending
            };
            state.withdrawal = PendingWithdrawal::of(&AutopilotWithdrawal {
                unpaid_since: asked.missed_ago.map(|ago| START_SLOT - ago),
                ..AutopilotWithdrawal::asked(asked.amount, START_SLOT - asked.ago, remedy as u8)
            });
            match asked.status {
                Status::Queued => queued = Some(asked.amount),
                Status::Paid(into) => held[into] += asked.amount,
                Status::Dropped => {}
            }
        }
        let mut accounts = BTreeMap::new();
        let ballast = Account {
            lamports: TestEnv::rent(BallastAccount::LEN) + self.above_rent,
            signer: false,
            writable: false,
            ..ballast_at_its_address(&state)
        };
        accounts.insert(home(), ballast);
        for party in [Party::Owner, Party::Keeper, Party::Stranger] {
            accounts.insert(party.key(), Account::wallet(party.key()));
        }
        for (holding, held) in HOLDINGS.iter().zip(held) {
            let account = Account::token(holding.key, holding.mint, holding.of.key(), held);
            accounts.insert(holding.key, account.read_only());
        }
        World {
            slot: START_SLOT,
            time: START_TIME,
            accounts,
            lending: self.lending,
            trader: self.trader,
            queued,
            index_age: self.index_age,
        }
    }
}

/// [`SEQUENCES`] unless `PROPTEST_CASES` says otherwise.
fn config() -> ProptestConfig {
    let default = ProptestConfig::default();
    let cases = if std::env::var_os("PROPTEST_CASES").is_some() {
        default.cases
    } else {
        SEQUENCES
    };
    ProptestConfig { cases, ..default }
}

proptest! {
    #![proptest_config(config())]

    /// Threat: T-17, T-18, T-19, T-20, T-21, T-22, T-29, T-42, T-56, T-57, T-76, T-81.
    #[test]
    fn every_invariant_holds_after_every_step(start in start(), steps in steps()) {
        run_sequence(start.world(), &steps, &mut Successes::new());
    }
}

/// The generators reach a success of every instruction the host runs whole, often enough that
/// a default run checks each: otherwise the sequences prove less than they seem to. A
/// repayment's never succeeds here: its withdrawal does not complete on the host. Nor do
/// those that create the account or open its venues: a sequence starts after them.
#[test]
fn sequences_reach_every_success() {
    const RUNS: usize = 200;
    let mut runner = TestRunner::deterministic();
    let strategy = (start(), steps());
    let mut successes = Successes::new();
    for _ in 0..RUNS {
        let (start, steps) = strategy.new_tree(&mut runner).unwrap().current();
        run_sequence(start.world(), &steps, &mut successes);
    }
    let unreached = [
        Tag::CreateAccount,
        Tag::OpenKamino,
        Tag::OpenPhoenix,
        Tag::RepayLending,
        Tag::ReturnExcess,
    ];
    let report: Vec<(&str, usize)> = Tag::ALL
        .iter()
        .filter(|tag| !unreached.contains(tag))
        .map(|tag| {
            let count = successes.get(&(*tag as u8)).copied().unwrap_or(0);
            (tag.name(), count)
        })
        .collect();
    println!("successes in {RUNS} sequences: {report:?}");
    assert!(
        report.iter().all(|&(_, count)| count >= 5),
        "rare successes in {RUNS} sequences: {report:?}"
    );
}
