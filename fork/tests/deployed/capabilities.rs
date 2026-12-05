//! A trader Phoenix stopped (T-41), through every instruction of the program that reaches
//! Phoenix. Phoenix's risk authority can freeze a trader or make it reduce-only at any time
//! (`docs/research/phoenix.md` §2.8). Frozen, a trader may neither deposit nor withdraw nor
//! place an order that adds risk; reduce-only, it may move margin but still not add risk;
//! orders that reduce risk fill in both (`fork/tests/phoenix_trading.rs`).
//!
//! Here the program's SBF build sends each of its instructions that reach Phoenix to a trader
//! in each state, and the tests pin what Phoenix answers. What Phoenix refuses fails whole:
//! the program's error is Phoenix's, no event is emitted, and nothing moves on either venue or
//! in the account's token accounts. What it lets through lands as for an active trader.
//!
//! The autopilot does not see a stopped trader (OD-5, ADR 0009): the rule still chooses a
//! top-up for a frozen one, which Phoenix refuses, and no other remedy runs in its place. The
//! keeper alerts on the refusal (ADR 0012).

use ballast_fork::phoenix::TraderCapabilityFlags;
use ballast_fork::{Receipt, Signer as _};
use ballast_program::error::BallastError;
use ballast_program::events::{OrderSent, WithdrawalFinished, WithdrawalUnpaid};
use ballast_program::instruction::Tag;
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;
use ballast_program::venues::phoenix::address::{PHOENIX_USDC_MINT, USDC_MINT};

use crate::account::{Ballast, SYMBOLS};
use crate::autopilot::{
    AT_THE_CAP, CLOSE_TO_THE_CAP, EXCESS_MARGIN, FAR_FROM_THE_CAP, Plan, RALLY, SOL_RALLY,
    crank_and_finish, crash, debt, fill_withdraw_budget, keeper, margin, positions, protection,
    set_up, uncross,
};
use crate::client::{Places, TOKEN, amount, code, refused, refused_with};
use crate::trading::{BUY, MARGIN, SELL, market, order, wait, wait_out_cooldown, with_margin};

/// Phoenix's refusal of what the trader's capabilities do not allow: margin in or out of a
/// frozen trader.
const CAPABILITY_DENIED: (u32, &str) = (16_385, "TraderCapabilityDenied");
/// Phoenix's refusal of an order that would add risk to a trader that may only reduce it.
const REDUCE_ONLY_VIOLATION: (u32, &str) = (24_580, "OrderReduceOnlyViolation");
/// The margin the owner moves in and out of a stopped trader: $100.
const MOVED: u64 = 100 * TOKEN;

/// A state Phoenix's risk authority can put a trader in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Restriction {
    /// No margin in or out, and no order that adds risk.
    Frozen,
    /// Margin in and out, and no order that adds risk.
    ReduceOnly,
}

impl Restriction {
    /// Both states, each test's loop.
    const BOTH: [Self; 2] = [Self::Frozen, Self::ReduceOnly];

    /// Phoenix's capability flags for the state.
    fn flags(self) -> TraderCapabilityFlags {
        match self {
            Self::Frozen => TraderCapabilityFlags::frozen(),
            Self::ReduceOnly => TraderCapabilityFlags::reduce_only(),
        }
    }

    /// Whether margin may move in and out of a trader in the state.
    const fn moves_margin(self) -> bool {
        matches!(self, Self::ReduceOnly)
    }

    /// The name of the account a test puts in the state, for `what` it tests.
    fn name(self, what: &str) -> String {
        format!("capabilities: {what}, {self:?}")
    }
}

/// Puts the account's trader in `restriction`, as Phoenix's risk authority does.
fn restrict(ballast: &mut Ballast, restriction: Restriction) {
    let trader = ballast.trader();
    ballast
        .fork
        .phoenix()
        .set_capabilities(&trader, restriction.flags())
        .unwrap();
    assert_eq!(
        ballast.fork.phoenix().capabilities(&trader).unwrap(),
        restriction.flags()
    );
}

/// What the account holds on both venues and in its token accounts, and what it recorded:
/// what a refused instruction leaves as it was.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Holdings {
    /// What it owes Kamino.
    pub(crate) debt: u64,
    /// Its margin on Phoenix.
    pub(crate) margin: i64,
    /// Its position on each pinned market.
    pub(crate) positions: Vec<i64>,
    /// Its USDC.
    pub(crate) usdc: u64,
    /// Its Phoenix's USDC.
    pub(crate) wrapped: u64,
    /// Its request in Phoenix's withdraw queue.
    pub(crate) queued: Option<u64>,
    /// The autopilot's withdrawal it records, by amount and remedy.
    pub(crate) recorded: Option<(u64, u8)>,
    /// How many events it has emitted.
    pub(crate) events: u64,
}

impl Holdings {
    /// What `ballast`'s account holds now.
    pub(crate) fn of(ballast: &mut Ballast) -> Self {
        let trader = ballast.trader();
        let state = ballast.state();
        Self {
            debt: debt(ballast),
            margin: margin(ballast),
            positions: positions(ballast),
            usdc: ballast.balance(&USDC_MINT),
            wrapped: ballast.balance(&PHOENIX_USDC_MINT),
            queued: ballast.fork.phoenix().queued_withdrawal(&trader).unwrap(),
            recorded: state
                .withdrawal
                .get()
                .map(|withdrawal| (withdrawal.amount, withdrawal.remedy)),
            events: state.event_count.get(),
        }
    }
}

/// The account's position on `symbol`'s market, in base lots.
pub(crate) fn position(ballast: &mut Ballast, symbol: &str) -> i64 {
    let trader = ballast.trader();
    ballast.fork.phoenix().position(&trader, symbol).unwrap()
}

/// The owner's orders and cancellations on a stopped trader: an order that adds risk is
/// refused in both states and one that takes it away fills in both, through `place_order` as
/// through `reduce_position`; a cancellation runs in both.
///
/// Threat: T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_stopped_trader_only_reduces_by_the_owners_orders() {
    for restriction in Restriction::BOTH {
        let mut ballast = with_margin(&restriction.name("orders"));
        let (sol, mark, tick_size) = market(&mut ballast, "SOL");
        let lots = MARGIN / 2 / (mark * tick_size);
        ballast
            .send(Tag::PlaceOrder, &sol, &order(SELL, lots, mark * 9 / 10))
            .unwrap();
        restrict(&mut ballast, restriction);
        let short = position(&mut ballast, "SOL");
        let before = Holdings::of(&mut ballast);

        let more = ballast.send(Tag::PlaceOrder, &sol, &order(SELL, 1, mark * 9 / 10));
        refused_with(more, REDUCE_ONLY_VIOLATION);
        assert_eq!(Holdings::of(&mut ballast), before, "{restriction:?}");

        let quarter = short.unsigned_abs() / 4;
        for tag in [Tag::PlaceOrder, Tag::ReducePosition] {
            ballast
                .send(tag, &sol, &order(BUY, quarter, mark * 11 / 10))
                .unwrap_or_else(|error| panic!("{restriction:?}, {}: {error:#?}", tag.name()));
        }
        assert_eq!(
            position(&mut ballast, "SOL"),
            short + i64::try_from(2 * quarter).unwrap(),
            "{restriction:?}"
        );

        ballast
            .send(Tag::CancelOrders, &sol, &[])
            .unwrap_or_else(|error| panic!("{restriction:?}: {error:#?}"));
    }
}

/// The owner's margin on a stopped trader: it moves in and out of a reduce-only one, and
/// Phoenix refuses both ways for a frozen one, with nothing moved.
///
/// Threat: T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn margin_moves_unless_the_trader_is_frozen() {
    for restriction in Restriction::BOTH {
        let mut ballast = with_margin(&restriction.name("margin"));
        wait_out_cooldown(&mut ballast.fork);
        restrict(&mut ballast, restriction);
        ballast.fund(&USDC_MINT, MOVED);
        let before = Holdings::of(&mut ballast);

        let deposit = ballast.send(Tag::DepositMargin, &Places::new(), &amount(MOVED));
        if restriction.moves_margin() {
            deposit.unwrap();
            assert_eq!(
                margin(&mut ballast),
                before.margin + i64::try_from(MOVED).unwrap()
            );
            assert_eq!(ballast.balance(&USDC_MINT), 0);
        } else {
            refused_with(deposit, CAPABILITY_DENIED);
            assert_eq!(Holdings::of(&mut ballast), before);
        }

        wait_out_cooldown(&mut ballast.fork);
        let before = Holdings::of(&mut ballast);
        let withdrawal = ballast.send(Tag::WithdrawMargin, &Places::new(), &amount(MOVED));
        if restriction.moves_margin() {
            withdrawal.unwrap();
            assert_eq!(ballast.balance(&USDC_MINT), MOVED);
            assert_eq!(
                margin(&mut ballast),
                before.margin - i64::try_from(MOVED).unwrap()
            );
        } else {
            refused_with(withdrawal, CAPABILITY_DENIED);
            assert_eq!(Holdings::of(&mut ballast), before);
        }
    }
}

/// A withdrawal of the owner's that Phoenix queued before it stopped the trader. Once the
/// budget allows, the crank pays it to a reduce-only trader, less Phoenix's fee, and the
/// owner claims it. For a frozen trader the crank drops it (`CapabilityRevoked`): the margin
/// stays on Phoenix, whole, and there is nothing to claim.
///
/// Threat: T-41, T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_queued_withdrawal_is_paid_unless_the_trader_is_frozen() {
    for restriction in Restriction::BOTH {
        let mut ballast = with_margin(&restriction.name("queued"));
        let trader = ballast.trader();
        wait_out_cooldown(&mut ballast.fork);
        let limits = ballast.fork.phoenix().withdrawal_limits().unwrap();
        ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
        let requested = MARGIN / 4;
        ballast
            .send(Tag::WithdrawMargin, &Places::new(), &amount(requested))
            .unwrap();

        restrict(&mut ballast, restriction);
        ballast
            .fork
            .phoenix()
            .set_withdraw_budget(limits.max_budget)
            .unwrap();
        let before = Holdings::of(&mut ballast);
        assert_eq!(before.queued, Some(requested));
        let crank = ballast
            .fork
            .phoenix()
            .consume_withdraw_queue(&trader)
            .unwrap();
        let after = Holdings::of(&mut ballast);
        assert_eq!(after.queued, None);
        let claim = ballast.send(Tag::ClaimMargin, &Places::new(), &[]);

        if restriction.moves_margin() {
            let charged = i64::try_from(requested + limits.enqueueing_fee).unwrap();
            assert_eq!(after.margin, before.margin - charged);
            assert_eq!(after.wrapped, requested);
            claim.unwrap();
            assert_eq!(ballast.balance(&USDC_MINT), requested);
        } else {
            assert!(
                crank
                    .logs
                    .iter()
                    .any(|log| log.contains("Dropped withdrawal request: CapabilityRevoked")),
                "{:#?}",
                crank.logs
            );
            assert_eq!(
                after,
                Holdings {
                    queued: None,
                    ..before
                }
            );
            let (error, logs) = refused(claim);
            assert_eq!(error, code(BallastError::ZeroAmount), "{logs:#?}");
        }
    }
}

/// A remedy that moves margin on `plan`'s account, once `market` moved the prices, on a trader
/// in each state: it lands on a reduce-only trader, moving what the rule says, and Phoenix
/// refuses it whole on a frozen one. Returns the receipt of the reduce-only one.
fn moves_margin_unless_frozen(
    what: &str,
    plan: &Plan,
    market: fn(&mut Ballast),
    remedy: Tag,
) -> Receipt {
    let mut landed = None;
    for restriction in Restriction::BOTH {
        let mut ballast = set_up(&restriction.name(what), plan);
        let keeper = keeper();
        market(&mut ballast);
        restrict(&mut ballast, restriction);
        let before = Holdings::of(&mut ballast);

        let sent = ballast.send_as(&keeper, remedy, &Places::new());
        if !restriction.moves_margin() {
            refused_with(sent, CAPABILITY_DENIED);
            assert_eq!(Holdings::of(&mut ballast), before);
            continue;
        }
        let receipt = sent.unwrap();
        let (orders, protected) = protection(&ballast, &receipt);
        assert_eq!(orders, [] as [OrderSent; 0]);
        assert_eq!(protected.remedy, remedy as u8);
        assert_eq!(protected.queued, 0);
        let moved = protected.amount.get();
        assert!(moved > 0);
        let after = Holdings::of(&mut ballast);
        let signed = i64::try_from(moved).unwrap();
        if remedy == Tag::TopUpTrading {
            assert_eq!(after.margin, before.margin + signed);
            assert!(after.debt >= before.debt + moved);
        } else {
            assert_eq!(after.margin, before.margin - signed);
            assert!(after.debt + moved <= before.debt + 1);
        }
        assert_eq!((after.usdc, after.wrapped), (0, 0));
        landed = Some(receipt);
    }
    landed.unwrap()
}

/// A rally on a trader stopped by Phoenix. The rule chooses a top-up in both states, and not a
/// reduction (OD-5): it lands on a reduce-only trader, and fails whole on a frozen one, with
/// Kamino's borrow undone.
///
/// Threat: T-41, T-82.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_top_up_lands_unless_the_trader_is_frozen() {
    fn rally(ballast: &mut Ballast) {
        ballast
            .fork
            .phoenix()
            .scale_mark_price("SOL", SOL_RALLY)
            .unwrap();
        let (error, logs) = refused(ballast.send_as(&keeper(), Tag::ReduceTrading, &Places::new()));
        assert_eq!(error, code(BallastError::OtherRemedy), "{logs:#?}");
    }
    moves_margin_unless_frozen("top up", &FAR_FROM_THE_CAP, rally, Tag::TopUpTrading);
}

/// A crash on a trader stopped by Phoenix: the repayment from the hedge's profit lands on a
/// reduce-only trader, and fails whole on a frozen one.
///
/// Threat: T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_repayment_lands_unless_the_trader_is_frozen() {
    fn crashed(ballast: &mut Ballast) {
        fill_withdraw_budget(ballast);
        crash(ballast);
    }
    moves_margin_unless_frozen("repay", &CLOSE_TO_THE_CAP, crashed, Tag::RepayLending);
}

/// Margin above the band on a trader stopped by Phoenix: the return lands on a reduce-only
/// trader, and fails whole on a frozen one.
///
/// Threat: T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_return_lands_unless_the_trader_is_frozen() {
    moves_margin_unless_frozen(
        "return",
        &EXCESS_MARGIN,
        fill_withdraw_budget,
        Tag::ReturnExcess,
    );
}

/// A rally at the borrow cap on a trader stopped by Phoenix: the reduction lands in both
/// states, and takes the same part of every position.
///
/// Threat: T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_reduction_lands_on_a_stopped_trader() {
    for restriction in Restriction::BOTH {
        let mut ballast = set_up(&restriction.name("reduce"), &AT_THE_CAP);
        let keeper = keeper();
        ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
        uncross(&mut ballast);
        restrict(&mut ballast, restriction);
        let held = positions(&mut ballast);

        let receipt = ballast
            .send_as(&keeper, Tag::ReduceTrading, &Places::new())
            .unwrap_or_else(|error| panic!("{restriction:?}: {error:#?}"));
        let (orders, protected) = protection(&ballast, &receipt);
        assert_eq!(protected.remedy, Tag::ReduceTrading as u8);
        assert_eq!(orders.len(), SYMBOLS.len());
        for (symbol, (before, after)) in
            SYMBOLS.iter().zip(held.iter().zip(positions(&mut ballast)))
        {
            assert!(
                after.signum() == before.signum() && after.abs() < before.abs(),
                "{restriction:?}, {symbol}: {before} → {after}"
            );
        }
    }
}

/// A return Phoenix queued before it stopped the trader, then the keeper's crank and
/// `finish_withdrawal` in one transaction. For a reduce-only trader the crank pays it and the
/// finish repays Kamino with all of it.
///
/// For a frozen one the crank drops it, and the finish misses the payout: it notes when, keeps
/// the record, and refuses to clear it to the window's last slot; meanwhile no remedy withdraws
/// again.
/// After the window it clears the record and repays nothing; the margin stayed on Phoenix,
/// whole. The rule then chooses the return again, and Phoenix refuses it while the freeze
/// lasts: a dropped request costs lending protection the window, and the freeze the rest.
///
/// Threat: T-41, T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_freeze_drops_a_queued_return_and_the_record_clears_after_the_window() {
    for restriction in Restriction::BOTH {
        let mut ballast = set_up(&restriction.name("finish"), &EXCESS_MARGIN);
        let keeper = keeper();
        ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
        let receipt = ballast
            .send_as(&keeper, Tag::ReturnExcess, &Places::new())
            .unwrap();
        let (_, protected) = protection(&ballast, &receipt);
        assert_eq!(protected.queued, 1);
        let requested = protected.amount.get();

        restrict(&mut ballast, restriction);
        fill_withdraw_budget(&mut ballast);
        let payout = Places::new().with(
            "payout_account",
            ballast.places.get("phoenix_usdc_account").unwrap(),
        );
        let before = Holdings::of(&mut ballast);
        assert_eq!(before.recorded, Some((requested, Tag::ReturnExcess as u8)));
        let receipt = crank_and_finish(&mut ballast, &keeper, &payout).unwrap();
        let after = Holdings::of(&mut ballast);

        if restriction.moves_margin() {
            let finished: WithdrawalFinished = ballast.emitted(&receipt);
            assert_eq!(
                (
                    finished.requested.get(),
                    finished.unwrapped.get(),
                    finished.repaid.get()
                ),
                (requested, requested, requested)
            );
            assert_eq!(after.recorded, None);
            assert!(after.debt + requested <= before.debt + 1);
            continue;
        }

        let unpaid: WithdrawalUnpaid = ballast.emitted(&receipt);
        assert_eq!(unpaid.caller, keeper.pubkey().to_bytes());
        assert_eq!(
            (unpaid.remedy, unpaid.requested.get()),
            (Tag::ReturnExcess as u8, requested)
        );
        let clearable_from = unpaid.clearable_from.get();
        assert_eq!(
            clearable_from,
            ballast.fork.clock().slot + PAYOUT_WINDOW_SLOTS
        );
        assert_eq!(
            after,
            Holdings {
                queued: None,
                events: before.events + 1,
                ..before
            }
        );

        // Until the window's last slot, the record waits for the payout.
        let (error, logs) = refused(ballast.send_as(&keeper, Tag::FinishWithdrawal, &payout));
        assert_eq!(error, code(BallastError::PayoutNotFound), "{logs:#?}");
        let (error, logs) = refused(ballast.send_as(&keeper, Tag::ReturnExcess, &Places::new()));
        assert_eq!(error, code(BallastError::WithdrawalPending), "{logs:#?}");
        wait(&mut ballast.fork, PAYOUT_WINDOW_SLOTS - 1);
        assert_eq!(ballast.fork.clock().slot, clearable_from - 1);
        let (error, logs) = refused(ballast.send_as(&keeper, Tag::FinishWithdrawal, &payout));
        assert_eq!(error, code(BallastError::PayoutNotFound), "{logs:#?}");

        wait(&mut ballast.fork, 1);
        assert_eq!(ballast.fork.clock().slot, clearable_from);
        let before = Holdings::of(&mut ballast);
        let receipt = ballast
            .send_as(&keeper, Tag::FinishWithdrawal, &payout)
            .unwrap();
        let cleared: WithdrawalFinished = ballast.emitted(&receipt);
        assert_eq!(
            (
                cleared.requested.get(),
                cleared.unwrapped.get(),
                cleared.repaid.get()
            ),
            (requested, 0, 0)
        );
        assert_eq!(
            Holdings::of(&mut ballast),
            Holdings {
                recorded: None,
                events: before.events + 1,
                ..before
            }
        );

        let again = ballast.send_as(&keeper, Tag::ReturnExcess, &Places::new());
        refused_with(again, CAPABILITY_DENIED);
    }
}
