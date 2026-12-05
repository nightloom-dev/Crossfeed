//! The owner's operations on the trading venue on the host (ADR 0008): `deposit_margin`,
//! `withdraw_margin`, `claim_margin`, `place_order`, `reduce_position` and `cancel_orders` on
//! Phoenix. What each checks, when the trading envelope refuses, and the event each emits.
//!
//! Off-chain a CPI does nothing: Ember wraps and unwraps nothing, Phoenix moves no token and
//! fills no order, and Hawkeye's views set no return data. So a deposit or a claim records 0
//! moved, measured from the account's USDC, which nothing touched; a withdrawal reads as
//! queued, since Phoenix paid nothing into the account; and a test says what each view would
//! have returned ([`TestEnv::will_return`]), which the instruction reads as if Hawkeye had just
//! set it. A payout and its unwrap, and Phoenix's own refusals, need the venues themselves: the
//! fork, with an SBF build (ADR 0003).
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use core::fmt::Debug;

use ballast_math::{Bps, Mode, Settings, TradingBand, TradingHealth, Usd};
use ballast_program::error::BallastError;
use ballast_program::events::{
    self, FundsMoved, FundsOperation, Health, Moved, OrderAction, OrderSent,
};
use ballast_program::instruction::{AccountSpec, Tag};
use ballast_program::state::{BallastAccount, PendingSettings, PendingWithdrawal};
use ballast_program::venues::phoenix::accounts::{Ember, Market as MarketAccounts};
use ballast_program::venues::phoenix::address::{ETERNAL, HAWKEYE, PHOENIX_USDC_MINT, USDC_MINT};
use ballast_program::venues::phoenix::{MAX_MARKETS, PhoenixError, ops};
use bytemuck::Pod;
use common::autopilot::{PROCESSED, Request, our_request, withdraw_queue};
use common::fixtures::{
    ACCOUNT, amount, ballast_with, emitting, event, order, owner, read, settings, state,
    without_arguments,
};
use common::phoenix::{self, MARKETS, Market, PHOENIX_USDC_ACCOUNT, TRADER, USDC_ACCOUNT};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use phoenix_rise_ix::hawkeye::{HAWKEYE_RETURN_VERSION, ViewMarginReturn};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

const NOW: i64 = 1_765_000_000;

/// $1 of USDC, in base units: what a margin operation of the fixtures moves.
const DOLLAR: u64 = 1_000_000;

/// The sides of an order, as its arguments give them.
const BUY: u8 = 0;
const SELL: u8 = 1;

/// The six operations.
const OPERATIONS: [Tag; 6] = [
    Tag::DepositMargin,
    Tag::WithdrawMargin,
    Tag::ClaimMargin,
    Tag::PlaceOrder,
    Tag::ReducePosition,
    Tag::CancelOrders,
];

/// The operations that can add risk, so read the trader's health after them and check the
/// trading envelope.
const ADDING_RISK: [Tag; 2] = [Tag::WithdrawMargin, Tag::PlaceOrder];

/// The operations that only take risk away, or change nothing at the venue.
const TAKING_RISK_AWAY: [Tag; 4] = [
    Tag::DepositMargin,
    Tag::ClaimMargin,
    Tag::ReducePosition,
    Tag::CancelOrders,
];

/// The operations that move margin through the account's token accounts.
const MARGIN: [Tag; 3] = [Tag::DepositMargin, Tag::WithdrawMargin, Tag::ClaimMargin];

/// The operations on one market.
const ORDERS: [Tag; 3] = [Tag::PlaceOrder, Tag::ReducePosition, Tag::CancelOrders];

/// The account's state with `settings` in force and nothing pending, Phoenix opened on the
/// three markets.
fn with_phoenix(settings: &Settings) -> BallastAccount {
    phoenix::opened(state(settings, PendingSettings::NONE))
}

/// A trader as Hawkeye's views report it, in dollars.
#[derive(Clone, Copy, Debug)]
struct Trader {
    /// The effective collateral, which the program reads as equity.
    equity: i64,
    /// The maintenance margin; the initial margin is twice that.
    maintenance: u64,
    /// The value of the position in each pinned market, in the configuration's order, at the
    /// mark; 0 for none.
    positions: [i64; MAX_MARKETS],
}

impl Trader {
    /// What Hawkeye's views return of the trader, in the order the program reads them.
    fn views(&self) -> Vec<(Pubkey, Vec<u8>)> {
        let held = self.positions.iter().filter(|value| **value != 0).count();
        let margin = phoenix::margin(self.equity, self.maintenance, u16::try_from(held).unwrap());
        let positions: Vec<_> = MARKETS
            .iter()
            .zip(self.positions)
            .map(|(market, value)| phoenix::position(market, value))
            .collect();
        set_by(HAWKEYE, phoenix::views(&margin, &positions))
    }
}

/// `views` as return data `program` set.
fn set_by(program: Pubkey, views: Vec<Vec<u8>>) -> Vec<(Pubkey, Vec<u8>)> {
    views.into_iter().map(|view| (program, view)).collect()
}

/// $10,000 of equity against $1,000 of maintenance margin: 1,000%, above the fixtures'
/// minimum of 600%. Its one position is a SOL long worth $20,000.
const HEALTHY: Trader = Trader {
    equity: 10_000,
    maintenance: 1_000,
    positions: [20_000, 0, 0],
};

/// $6,000 against $1,000: at the minimum.
const AT_MINIMUM: Trader = Trader {
    equity: 6_000,
    ..HEALTHY
};

/// $5,999 against $1,000: a dollar below the minimum.
const BELOW_MINIMUM: Trader = Trader {
    equity: 5_999,
    ..HEALTHY
};

/// $900 against $1,000: below the maintenance margin, so Phoenix may liquidate it.
const LIQUIDATABLE: Trader = Trader {
    equity: 900,
    ..HEALTHY
};

/// $10,000 and no position: nothing at risk.
const NOTHING_AT_RISK: Trader = Trader {
    equity: 10_000,
    maintenance: 0,
    positions: [0; MAX_MARKETS],
};

/// Trading health in dollars, as the program reads it from Hawkeye's views: equity, the
/// maintenance and initial margins, the positions' notional, and what may be withdrawn.
fn dollars(
    equity: i64,
    maintenance: i64,
    initial: i64,
    notional: i64,
    withdrawable: i64,
) -> TradingHealth {
    let usd = |dollars: i64| Usd::from_micros(dollars.checked_mul(1_000_000).unwrap());
    TradingHealth::new(
        usd(equity),
        usd(maintenance),
        usd(initial),
        usd(notional),
        usd(withdrawable),
    )
    .unwrap()
}

/// [`HEALTHY`] as the program reads it.
fn healthy() -> TradingHealth {
    dollars(10_000, 1_000, 2_000, 20_000, 8_000)
}

/// A call of `tag` on one market of the trading venue.
struct Call {
    tag: Tag,
    state: BallastAccount,
    market: Market,
    data: Vec<u8>,
    /// The return data Hawkeye's views would set, each with the program that set it, in the
    /// order the instruction reads them. Queued for every call; only an operation that adds
    /// risk reads it.
    views: Vec<(Pubkey, Vec<u8>)>,
    /// What Phoenix's withdraw queue holds after a withdrawal's CPI, which off-chain moves
    /// nothing: `None` for the trader's one request for the amount asked, as Phoenix queues it.
    queue: Option<Vec<Request>>,
}

impl Call {
    /// `tag` for the account with the fixtures' settings and Phoenix opened, on the first
    /// market (SOL): $1 of margin, a buy of 10 base lots up to 16,800 ticks, or a reduce-only
    /// sell of 10 down to 16,000; Hawkeye reports a [`HEALTHY`] trader.
    fn new(tag: Tag) -> Self {
        let data = match tag {
            Tag::DepositMargin | Tag::WithdrawMargin => amount(tag, DOLLAR),
            Tag::PlaceOrder => order(tag, BUY, 10, 16_800),
            Tag::ReducePosition => order(tag, SELL, 10, 16_000),
            Tag::ClaimMargin | Tag::CancelOrders => without_arguments(tag),
            _ => unreachable!("not a trading operation"),
        };
        Self {
            tag,
            state: with_phoenix(&settings()),
            market: MARKETS[0],
            data,
            views: HEALTHY.views(),
            queue: None,
        }
    }

    fn with_state(self, state: &BallastAccount) -> Self {
        Self {
            state: *state,
            ..self
        }
    }

    fn on(self, market: Market) -> Self {
        Self { market, ..self }
    }

    fn with_data(self, data: Vec<u8>) -> Self {
        Self { data, ..self }
    }

    fn viewing(self, trader: Trader) -> Self {
        self.with_views(trader.views())
    }

    fn with_views(self, views: Vec<(Pubkey, Vec<u8>)>) -> Self {
        Self { views, ..self }
    }

    fn with_queue(self, requests: Vec<Request>) -> Self {
        Self {
            queue: Some(requests),
            ..self
        }
    }

    /// The amount a margin operation's data asks for: its last eight bytes.
    fn requested(&self) -> u64 {
        let (_, amount) = self.data.split_last_chunk::<8>().unwrap();
        u64::from_le_bytes(*amount)
    }

    /// The venue's accounts of the call, by name, in the order the instruction takes them.
    fn specs(&self) -> &'static [AccountSpec] {
        match self.tag {
            Tag::DepositMargin => &ops::DEPOSIT_MARGIN,
            Tag::WithdrawMargin => &ops::WITHDRAW_MARGIN,
            Tag::ClaimMargin => &Ember::ACCOUNTS,
            Tag::PlaceOrder => &ops::PLACE_ORDER,
            _ => &MarketAccounts::ACCOUNTS,
        }
    }

    /// Runs the call with the venue's accounts that `change` makes.
    fn run_with(&self, change: impl FnOnce(&mut Vec<Account>)) -> Outcome {
        let mut venue = phoenix::accounts(self.specs(), &self.market);
        if self.tag == Tag::WithdrawMargin {
            let requests = self
                .queue
                .clone()
                .unwrap_or_else(|| vec![our_request(self.requested())]);
            let at = self.place("withdraw_queue");
            venue[at] = Account {
                writable: venue[at].writable,
                ..withdraw_queue(&requests)
            };
        }
        change(&mut venue);
        let accounts = [vec![owner(), ballast_with(&self.state)], venue].concat();
        let entries = emitting(accounts.into_iter().map(Entry::from));
        let env = TestEnv::at(NOW);
        for (program, view) in &self.views {
            env.will_return(*program, view.clone());
        }
        run(&entries, &self.data, &env)
    }

    fn run(&self) -> Outcome {
        self.run_with(|_| {})
    }

    /// Where the call takes the venue's account `name`.
    fn place(&self, name: &str) -> usize {
        self.specs()
            .iter()
            .position(|spec| spec.name == name)
            .unwrap()
    }

    /// Runs the call with `account` in the place of the venue's account `name`, as writable
    /// as the call takes that place.
    fn run_replacing(&self, name: &str, account: Account) -> Outcome {
        let at = self.place(name);
        self.run_with(|venue| {
            venue[at] = Account {
                writable: venue[at].writable,
                ..account
            };
        })
    }

    /// Asserts that the call succeeded and emitted `expected` as the account's event number 2;
    /// that it read every view if the operation adds risk and none otherwise; and that the
    /// account changed only in its count of events.
    fn assert_emitted<E: Pod + Debug + PartialEq>(&self, outcome: &Outcome, expected: &E) {
        let what = self.tag.name();
        assert_eq!(outcome.result, Ok(()), "{what}");
        assert_eq!(outcome.events.len(), 1, "{what}");
        assert_eq!(&event::<E>(&outcome.events[0]), expected, "{what}");
        let unread = if ADDING_RISK.contains(&self.tag) {
            0
        } else {
            self.views.len()
        };
        assert_eq!(outcome.unread_return_data, unread, "{what}: views not read");
        let mut after = self.state;
        after.event_count = 2.into();
        assert_eq!(read(&outcome.accounts[1]), after, "{what}");
    }

    /// Asserts that the call succeeded and emitted what `moved` records.
    fn assert_moved(&self, outcome: &Outcome, moved: &Moved) {
        let expected = FundsMoved::new(&ACCOUNT, 2, TestEnv::moment(NOW), moved);
        self.assert_emitted(outcome, &expected);
    }

    /// Asserts that the call succeeded and emitted `action` with `order` on the call's market,
    /// and `health`.
    fn assert_sent(
        &self,
        outcome: &Outcome,
        action: OrderAction,
        order: events::Order,
        health: Health,
    ) {
        let expected = OrderSent::new(
            &ACCOUNT,
            2,
            TestEnv::moment(NOW),
            action,
            self.market.asset_id,
            order,
            health,
        );
        self.assert_emitted(outcome, &expected);
    }

    /// Asserts that the call was refused with `error`, left the account as it was and
    /// emitted nothing.
    fn assert_refused(&self, outcome: &Outcome, error: impl Into<ProgramError>) {
        let what = self.tag.name();
        assert_eq!(outcome.result, Err(error.into()), "{what}");
        assert_eq!(read(&outcome.accounts[1]), self.state, "{what}");
        assert_eq!(outcome.events, NO_EVENTS, "{what}");
    }
}

/// What a deposit or a claim records off-chain: USDC, 0 moved, since nothing touched the
/// account's USDC, and no health.
fn nothing_moved(tag: Tag) -> Moved {
    let operation = match tag {
        Tag::DepositMargin => FundsOperation::DepositMargin,
        Tag::ClaimMargin => FundsOperation::ClaimMargin,
        _ => unreachable!("not a deposit or a claim"),
    };
    Moved {
        operation,
        mint: USDC_MINT,
        amount: 0,
        queued: false,
        health: Health::NONE,
    }
}

/// What a withdrawal of `amount` records off-chain: queued, since Phoenix paid nothing, for
/// the amount requested, with `health` checked.
fn queued(amount: u64, health: &TradingHealth) -> Moved {
    Moved {
        operation: FundsOperation::WithdrawMargin,
        mint: USDC_MINT,
        amount,
        queued: true,
        health: Health::trading(health),
    }
}

/// What an [`OrderSent`] records of an order.
const fn sent(side: u8, base_lots: u64, price_limit: u64) -> events::Order {
    events::Order {
        side,
        base_lots,
        price_limit,
    }
}

// What each operation records -----------------------------------------------------------------

#[test]
fn deposits_and_claims_move_usdc_and_read_no_health() {
    for tag in [Tag::DepositMargin, Tag::ClaimMargin] {
        let call = Call::new(tag);
        call.assert_moved(&call.run(), &nothing_moved(tag));
    }
}

/// Threat: T-42.
#[test]
fn a_queued_withdrawal_records_the_amount_requested_and_the_health_after_it() {
    // Phoenix paid nothing, so the request waits for the crank. Hawkeye still reports the
    // $10,000, and the program counts the dollar as gone.
    let call = Call::new(Tag::WithdrawMargin);
    let after = dollars(9_999, 1_000, 2_000, 20_000, 7_999);
    call.assert_moved(&call.run(), &queued(DOLLAR, &after));
}

/// Phoenix paid nothing, and its queue does not hold the trader's one active request for the
/// amount asked: whatever Phoenix did, the withdrawal is refused, as the autopilot's is, before
/// any view is read (review B-1).
///
/// Threat: T-42.
#[test]
fn a_withdrawal_phoenix_neither_paid_nor_queued_is_refused() {
    let another_traders = Request {
        trader: [7; 32],
        ..our_request(DOLLAR)
    };
    let paid = Request {
        state: PROCESSED,
        ..our_request(DOLLAR)
    };
    for requests in [
        vec![],
        vec![another_traders],
        vec![our_request(DOLLAR - 1)],
        vec![paid],
        vec![our_request(DOLLAR), our_request(DOLLAR)],
    ] {
        let call = Call::new(Tag::WithdrawMargin).with_queue(requests.clone());
        let outcome = call.run();
        call.assert_refused(&outcome, PhoenixError::WithdrawalNotQueued);
        assert_eq!(outcome.unread_return_data, call.views.len(), "{requests:?}");
    }
    // Behind another trader's request, the trader's own is queued.
    let call =
        Call::new(Tag::WithdrawMargin).with_queue(vec![another_traders, our_request(DOLLAR)]);
    let after = dollars(9_999, 1_000, 2_000, 20_000, 7_999);
    call.assert_moved(&call.run(), &queued(DOLLAR, &after));
}

#[test]
fn each_order_records_what_was_sent_to_the_market_its_accounts_name() {
    // The asset id is the pinned market's, which the program read from the order book when
    // the venue opened. Only an order that may add to a position reads the health.
    for market in MARKETS {
        for tag in ORDERS {
            let (action, order, health) = match tag {
                Tag::PlaceOrder => (
                    OrderAction::Placed,
                    sent(BUY, 10, 16_800),
                    Health::trading(&healthy()),
                ),
                Tag::ReducePosition => (OrderAction::Reduced, sent(SELL, 10, 16_000), Health::NONE),
                _ => (OrderAction::Cancelled, events::Order::NONE, Health::NONE),
            };
            let call = Call::new(tag).on(market);
            call.assert_sent(&call.run(), action, order, health);
        }
    }
}

#[test]
fn either_side_may_be_placed_or_reduced() {
    // A reduce-only buy closes part of a short.
    for (tag, action, health) in [
        (
            Tag::PlaceOrder,
            OrderAction::Placed,
            Health::trading(&healthy()),
        ),
        (Tag::ReducePosition, OrderAction::Reduced, Health::NONE),
    ] {
        for side in [BUY, SELL] {
            let call = Call::new(tag).with_data(order(tag, side, 7, 15_000));
            call.assert_sent(&call.run(), action, sent(side, 7, 15_000), health);
        }
    }
}

// The trading envelope ------------------------------------------------------------------------

/// Threat: T-57.
#[test]
fn a_withdrawal_or_an_order_that_leaves_equity_below_the_minimum_is_refused() {
    for trader in [BELOW_MINIMUM, LIQUIDATABLE] {
        for tag in ADDING_RISK {
            let call = Call::new(tag).viewing(trader);
            call.assert_refused(&call.run(), BallastError::BelowTradingMinimum);
        }
    }
}

#[test]
fn equity_may_reach_the_minimum() {
    let call = Call::new(Tag::PlaceOrder).viewing(AT_MINIMUM);
    let at_minimum = dollars(6_000, 1_000, 2_000, 20_000, 4_000);
    call.assert_sent(
        &call.run(),
        OrderAction::Placed,
        sent(BUY, 10, 16_800),
        Health::trading(&at_minimum),
    );
}

/// Threat: T-42.
#[test]
fn a_queued_withdrawal_counts_as_paid() {
    // Hawkeye reports $10,000 after the request, as if nothing left: Phoenix keeps the
    // collateral until the crank pays. Counted as paid, $4,000 leaves exactly 600%; a base
    // unit more is refused.
    const FOUR_THOUSAND: u64 = 4_000 * DOLLAR;
    let call = Call::new(Tag::WithdrawMargin).with_data(amount(Tag::WithdrawMargin, FOUR_THOUSAND));
    let after = dollars(6_000, 1_000, 2_000, 20_000, 4_000);
    call.assert_moved(&call.run(), &queued(FOUR_THOUSAND, &after));
    let more = FOUR_THOUSAND.checked_add(1).unwrap();
    let call = call.with_data(amount(Tag::WithdrawMargin, more));
    call.assert_refused(&call.run(), BallastError::BelowTradingMinimum);
}

/// Threat: T-42.
#[test]
fn the_owner_cannot_replace_the_autopilots_withdrawal() {
    // The autopilot's request waits in Phoenix's queue: the owner's would replace it. Deposits
    // and claims still go through: a claim takes over the payout.
    let mut state = with_phoenix(&settings());
    state.withdrawal = PendingWithdrawal::asked(DOLLAR, 477_098_085, 0x42);
    let call = Call::new(Tag::WithdrawMargin).with_state(&state);
    call.assert_refused(&call.run(), BallastError::WithdrawalPending);
    for tag in [Tag::DepositMargin, Tag::ClaimMargin] {
        let call = Call::new(tag).with_state(&state);
        call.assert_moved(&call.run(), &nothing_moved(tag));
    }
}

#[test]
fn with_nothing_at_risk_all_the_margin_may_come_out() {
    // No maintenance margin: the account is never below the minimum.
    const EVERYTHING: u64 = 10_000 * DOLLAR;
    let call = Call::new(Tag::WithdrawMargin)
        .viewing(NOTHING_AT_RISK)
        .with_data(amount(Tag::WithdrawMargin, EVERYTHING));
    let after = dollars(0, 0, 0, 0, 0);
    call.assert_moved(&call.run(), &queued(EVERYTHING, &after));
}

/// Threat: T-41.
#[test]
fn deposits_claims_reductions_and_cancellations_are_taken_whatever_the_health() {
    // The account is past the envelope, or about to be liquidated: the owner must still be
    // able to bring it back. None of these reads the trader's health.
    for trader in [BELOW_MINIMUM, LIQUIDATABLE] {
        for tag in TAKING_RISK_AWAY {
            let call = Call::new(tag).viewing(trader);
            let outcome = call.run();
            assert_eq!(outcome.result, Ok(()), "{}", tag.name());
            assert_eq!(
                outcome.unread_return_data,
                call.views.len(),
                "{}",
                tag.name()
            );
        }
    }
}

#[test]
fn the_envelope_holds_in_every_mode() {
    for mode in [Mode::Off, Mode::WarnOnly, Mode::Protect] {
        let settings = Settings { mode, ..settings() };
        for tag in ADDING_RISK {
            let call = Call::new(tag)
                .with_state(&with_phoenix(&settings))
                .viewing(BELOW_MINIMUM);
            call.assert_refused(&call.run(), BallastError::BelowTradingMinimum);
        }
    }
}

/// Threat: T-53.
#[test]
fn the_envelope_is_the_settings_in_force_not_the_pending_ones() {
    // A lower minimum waits for the settings delay, and applies only through
    // `apply_settings`, even once due: until then the minimum in force binds.
    let lower = Settings {
        trading: TradingBand {
            min: Bps::new(30_000),
            ..settings().trading
        },
        ..settings()
    };
    for effective_at in [NOW + 1, NOW - 1] {
        let pending = PendingSettings::scheduled((&lower).into(), effective_at);
        let state = phoenix::opened(state(&settings(), pending));
        for tag in ADDING_RISK {
            let call = Call::new(tag).with_state(&state).viewing(BELOW_MINIMUM);
            call.assert_refused(&call.run(), BallastError::BelowTradingMinimum);
        }
    }
}

// Reading Hawkeye's views ---------------------------------------------------------------------

/// Threat: T-05, T-14.
#[test]
fn health_is_read_only_from_return_data_hawkeye_set() {
    let set_by_eternal = set_by(
        ETERNAL,
        phoenix::views(&phoenix::margin(10_000, 1_000, 0), &[]),
    );
    for views in [Vec::new(), set_by_eternal] {
        for tag in ADDING_RISK {
            let call = Call::new(tag).with_views(views.clone());
            call.assert_refused(&call.run(), PhoenixError::MissingReturnData);
        }
    }
}

/// Threat: T-40.
#[test]
fn views_of_another_version_are_refused() {
    let newer = ViewMarginReturn {
        version: HAWKEYE_RETURN_VERSION.checked_add(1).unwrap(),
        ..phoenix::margin(10_000, 1_000, 0)
    };
    for tag in ADDING_RISK {
        let call = Call::new(tag).with_views(set_by(HAWKEYE, phoenix::views(&newer, &[])));
        call.assert_refused(&call.run(), PhoenixError::UnsupportedReturnVersion);
    }
}

/// Threat: T-82.
#[test]
fn a_position_outside_the_pinned_markets_is_refused() {
    // Hawkeye counts two positions; the pinned markets hold one. The other's notional would
    // be missing from the health, so the program reads none.
    let margin = phoenix::margin(10_000, 1_000, 2);
    let views = phoenix::views(&margin, &[phoenix::position(&MARKETS[0], 20_000)]);
    for tag in ADDING_RISK {
        let call = Call::new(tag).with_views(set_by(HAWKEYE, views.clone()));
        call.assert_refused(&call.run(), PhoenixError::UnpinnedPosition);
    }
}

// Accounts ------------------------------------------------------------------------------------

/// Threat: T-02.
#[test]
fn only_the_pinned_trader_account_is_operated_on() {
    // A trader account of this authority, at another address: the one pinned is the only one.
    let elsewhere = Account {
        key: [0x0F; 32],
        ..phoenix::trader_account()
    };
    assert_ne!(elsewhere.key, TRADER);
    for tag in OPERATIONS {
        if tag == Tag::ClaimMargin {
            // A claim only unwraps: it names no trader account.
            continue;
        }
        let call = Call::new(tag);
        let outcome = call.run_replacing("trader_account", elsewhere.clone());
        call.assert_refused(&outcome, PhoenixError::WrongTraderAccount);
    }
}

/// Threat: T-04.
#[test]
fn margin_moves_only_through_the_accounts_own_token_accounts_of_each_token() {
    let someone_elses_usdc = Account::token(USDC_ACCOUNT, USDC_MINT, [9; 32], 1);
    let own_of_the_other_token = Account::token([0x73; 32], PHOENIX_USDC_MINT, ACCOUNT, 1);
    let someone_elses_wrapped = Account::token(PHOENIX_USDC_ACCOUNT, PHOENIX_USDC_MINT, [9; 32], 1);
    let own_usdc_in_the_wrapped_place = Account::token([0x74; 32], USDC_MINT, ACCOUNT, 1);
    let cases = [
        ("usdc_account", someone_elses_usdc),
        ("usdc_account", own_of_the_other_token),
        ("phoenix_usdc_account", someone_elses_wrapped),
        ("phoenix_usdc_account", own_usdc_in_the_wrapped_place),
    ];
    for tag in MARGIN {
        let call = Call::new(tag);
        for (name, wrong) in &cases {
            let outcome = call.run_replacing(name, wrong.clone());
            call.assert_refused(&outcome, PhoenixError::WrongTokenAccount);
        }
    }
}

/// Threat: T-03, T-15.
#[test]
fn orders_go_only_to_a_pinned_market() {
    let unpinned = Market {
        orderbook: [0x87; 32],
        asset_id: 3,
    };
    for tag in ORDERS {
        let call = Call::new(tag).on(unpinned);
        call.assert_refused(&call.run(), PhoenixError::UnknownMarket);
        // The first market's order book with the second's splines.
        let call = Call::new(tag);
        let outcome = call.run_replacing("splines", MARKETS[1].splines_account());
        call.assert_refused(&outcome, PhoenixError::UnknownMarket);
    }
}

// Preconditions -------------------------------------------------------------------------------

#[test]
fn the_trading_venue_must_be_open() {
    let no_venue = state(&settings(), PendingSettings::NONE);
    let kamino_only = common::kamino::opened(no_venue);
    for state in [no_venue, kamino_only] {
        for tag in OPERATIONS {
            let call = Call::new(tag).with_state(&state);
            call.assert_refused(&call.run(), BallastError::VenueNotOpen);
        }
    }
}

#[test]
fn nothing_to_move_or_trade_is_refused() {
    for tag in [Tag::DepositMargin, Tag::WithdrawMargin] {
        let call = Call::new(tag).with_data(amount(tag, 0));
        call.assert_refused(&call.run(), BallastError::ZeroAmount);
    }
    for tag in [Tag::PlaceOrder, Tag::ReducePosition] {
        let call = Call::new(tag).with_data(order(tag, BUY, 0, 16_800));
        call.assert_refused(&call.run(), BallastError::ZeroAmount);
    }
    // A claim with nothing paid since a queued withdrawal.
    let call = Call::new(Tag::ClaimMargin);
    let nothing_paid = Account::token(PHOENIX_USDC_ACCOUNT, PHOENIX_USDC_MINT, ACCOUNT, 0);
    let outcome = call.run_replacing("phoenix_usdc_account", nothing_paid);
    call.assert_refused(&outcome, BallastError::ZeroAmount);
}

#[test]
fn an_order_needs_a_side_and_a_price_limit() {
    for tag in [Tag::PlaceOrder, Tag::ReducePosition] {
        for data in [order(tag, 2, 10, 16_800), order(tag, BUY, 10, 0)] {
            let call = Call::new(tag).with_data(data);
            call.assert_refused(&call.run(), BallastError::InvalidInstructionData);
        }
    }
}

#[test]
fn a_margin_withdrawal_names_its_amount() {
    // `u64::MAX` is not "everything" here, as it is for klend: Phoenix refuses more than the
    // trader may withdraw now, and the program cannot count it as dollars.
    let call = Call::new(Tag::WithdrawMargin).with_data(amount(Tag::WithdrawMargin, u64::MAX));
    call.assert_refused(&call.run(), PhoenixError::ValueOutOfRange);
}
