//! What the program does when a venue cannot answer as usual (threat model C8): Kamino's
//! prices stale, Phoenix's mark prices stale, or Phoenix's exchange halted. The venue refuses
//! what needs what it lacks, and the program passes the refusal on: the transaction fails
//! whole, with nothing moved and no event. What does not need it lands as usual.
//!
//! - Kamino's prices stale (T-36): a borrow, and a withdrawal of collateral while indebted,
//!   need every price check; a deposit and a repayment need only a refresh. The autopilot's
//!   rule reads lending on prices liquidators could not act on as no position (ADR 0009), and
//!   protects Phoenix alone.
//! - Phoenix's mark prices older than 50 slots (T-37): Hawkeye's margin view fails, so no
//!   remedy can read the trader's health. Phoenix refuses withdrawals and orders that add risk,
//!   and liquidations too (`fork/tests/phoenix_trading.rs`); it takes deposits, reductions and
//!   cancellations.
//! - Phoenix's exchange halted, by maintenance or by a cluster restart its authority has not
//!   acknowledged (T-41): Phoenix refuses everything but cancellations, the autopilot's
//!   remedies among them, and its crank drops the withdraw queue's requests. Kamino works as
//!   usual. Once the exchange resumes, the remedy lands.
//! - Kamino's USDC reserve lent out to other borrowers (T-44): no borrow can take anything,
//!   and the rule reads no room to borrow, so it reduces the hedge where it would have topped
//!   it up.

use std::time::Duration;

use ballast_fork::{
    Fork, ForkError, KaminoObligation, KaminoReserve, Keypair, Receipt, Signer as _, keypair,
};
use ballast_program::error::BallastError;
use ballast_program::events::{LendingHealthData, WithdrawalFinished, WithdrawalUnpaid};
use ballast_program::instruction::Tag;
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;
use ballast_program::venues::kamino::reserve::Reserve;
use ballast_program::venues::phoenix::address::USDC_MINT;
use bytemuck::Zeroable as _;

use crate::account::Ballast;
use crate::autopilot::{
    AT_THE_CAP, CLOSE_TO_THE_CAP, EXCESS_MARGIN, FAR_FROM_THE_CAP, Plan, RALLY, SOL_RALLY,
    crank_and_finish, crash, fill_withdraw_budget, keeper, protection, set_up, uncross,
};
use crate::capabilities::{Holdings, position};
use crate::client::{Places, TOKEN, amount, code, refused, refused_with};
use crate::trading::{BUY, SELL, market, order, wait};

/// klend's refusal of an operation on a reserve whose price failed a check the operation
/// needs.
const RESERVE_STALE: (u32, &str) = (6_009, "ReserveStale");
/// Phoenix's refusal of what needs a mark price fresher than the market's.
const MARK_PRICE_UNAVAILABLE: (u32, &str) = (12_289, "OracleMarkPriceUnavailable");
/// Phoenix's refusal of everything but a cancellation while its exchange is halted
/// (`ExchangeStateDisallowsAction`), by what it logs.
const EXCHANGE_HALTED: (u32, &str) = (8_193, "Global configuration must be active");
/// How old a mark price may be for Phoenix to value positions on it, in slots, on mainnet.
const STALE_AFTER_SLOTS: u64 = 50;
/// What the owner moves in each operation: $10.
const MOVED: u64 = 10 * TOKEN;
/// The remedies, each of which reads both venues' health before it acts.
const REMEDIES: [Tag; 4] = [
    Tag::TopUpTrading,
    Tag::RepayLending,
    Tag::ReturnExcess,
    Tag::ReduceTrading,
];

/// Ages Kamino's prices by an hour, past every reserve's maximum age, and keeps Phoenix's
/// fresh.
fn age_kamino(ballast: &mut Ballast) {
    ballast.fork.warp(Duration::from_hours(1)).unwrap();
    ballast.fork.phoenix().restamp().unwrap();
}

/// Ages Phoenix's mark prices one slot past what its margin view takes, and keeps Kamino's
/// fresh.
fn age_phoenix(ballast: &mut Ballast) {
    ballast
        .fork
        .warp(Duration::from_millis((STALE_AFTER_SLOTS + 1) * 400))
        .unwrap();
    ballast.fork.kamino().restamp().unwrap();
}

/// One of the owner's operations on the venues.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Owner {
    DepositCollateral,
    WithdrawCollateral,
    Borrow,
    Repay,
    DepositMargin,
    WithdrawMargin,
    /// An order that adds to the SOL short.
    AddRisk,
    /// An order that buys some of the SOL short back.
    Reduce,
    /// A cancellation of the orders on SOL's market.
    Cancel,
}

impl Owner {
    const ALL: [Self; 9] = [
        Self::DepositCollateral,
        Self::WithdrawCollateral,
        Self::Borrow,
        Self::Repay,
        Self::DepositMargin,
        Self::WithdrawMargin,
        Self::AddRisk,
        Self::Reduce,
        Self::Cancel,
    ];

    /// Funds the account with what the operation moves in.
    fn fund(self, ballast: &mut Ballast) {
        match self {
            Self::DepositCollateral => {
                let jlp = ballast
                    .places
                    .get("collateral_liquidity_mint")
                    .unwrap()
                    .to_bytes();
                ballast.fund(&jlp, TOKEN);
            }
            Self::Repay | Self::DepositMargin => {
                ballast.fund(&USDC_MINT, MOVED);
            }
            _ => {}
        }
    }

    /// Sends the operation on the account.
    fn send(self, ballast: &mut Ballast) -> Result<Receipt, ForkError> {
        let tag = match self {
            Self::DepositCollateral => Tag::DepositCollateral,
            Self::WithdrawCollateral => Tag::WithdrawCollateral,
            Self::Borrow => Tag::Borrow,
            Self::Repay => Tag::Repay,
            Self::DepositMargin => Tag::DepositMargin,
            Self::WithdrawMargin => Tag::WithdrawMargin,
            Self::AddRisk | Self::Reduce | Self::Cancel => {
                let (sol, mark, _) = market(ballast, "SOL");
                return match self {
                    Self::AddRisk => {
                        ballast.send(Tag::PlaceOrder, &sol, &order(SELL, 1, mark * 9 / 10))
                    }
                    Self::Reduce => {
                        ballast.send(Tag::ReducePosition, &sol, &order(BUY, 1, mark * 12 / 10))
                    }
                    _ => ballast.send(Tag::CancelOrders, &sol, &[]),
                };
            }
        };
        let moved = if self == Self::DepositCollateral || self == Self::WithdrawCollateral {
            TOKEN
        } else {
            MOVED
        };
        ballast.send(tag, &Places::new(), &amount(moved))
    }
}

/// Sends each of the owner's operations on its own, from the same state of the account's
/// fork, and checks what each gets: what `refusal` names for it, with nothing moved, or, for
/// none, a landing.
fn each_owner_operation(
    ballast: &mut Ballast,
    refusal: impl Fn(Owner) -> Option<(u32, &'static str)>,
) {
    let start = ballast.fork.clone();
    for operation in Owner::ALL {
        ballast.fork = start.clone();
        operation.fund(ballast);
        let before = Holdings::of(ballast);
        let sent = operation.send(ballast);
        match refusal(operation) {
            None => {
                sent.unwrap_or_else(|error| panic!("{operation:?}: {error:#?}"));
            }
            Some(expected) => {
                refused_with(sent, expected);
                assert_eq!(Holdings::of(ballast), before, "{operation:?}");
            }
        }
    }
    ballast.fork = start;
}

/// Kamino's prices an hour old: klend refuses the owner's borrow and withdrawal of collateral,
/// which need every price check, with nothing moved; deposits and repayments land, and so does
/// everything on Phoenix.
///
/// Threat: T-36.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn stale_kamino_prices_stop_only_what_adds_lending_risk() {
    let mut ballast = set_up("outages: kamino stale, owner", &FAR_FROM_THE_CAP);
    age_kamino(&mut ballast);
    each_owner_operation(&mut ballast, |operation| {
        matches!(operation, Owner::Borrow | Owner::WithdrawCollateral).then_some(RESERVE_STALE)
    });
}

/// A rally with Kamino's prices an hour old. On fresh prices the rule tops Phoenix up with a
/// borrow (`autopilot.rs` `a_rally_tops_up_the_hedge_with_a_borrow`); on stale ones it reads
/// lending as no position, so neither a top-up nor a repayment is its action, and it reduces
/// the hedge, which needs nothing of Kamino.
///
/// Threat: T-36.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn with_kamino_prices_stale_the_autopilot_protects_phoenix_alone() {
    let mut ballast = set_up("outages: kamino stale, rally", &FAR_FROM_THE_CAP);
    let keeper = keeper();
    age_kamino(&mut ballast);
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();

    for remedy in [Tag::TopUpTrading, Tag::RepayLending, Tag::ReturnExcess] {
        let (error, logs) = refused(ballast.send_as(&keeper, remedy, &Places::new()));
        assert_eq!(
            error,
            code(BallastError::OtherRemedy),
            "{}: {logs:#?}",
            remedy.name()
        );
    }
    let short = position(&mut ballast, "SOL");
    let receipt = ballast
        .send_as(&keeper, Tag::ReduceTrading, &Places::new())
        .unwrap();
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::ReduceTrading as u8);
    assert_eq!(protected.before.lending, LendingHealthData::zeroed());
    let reduced = position(&mut ballast, "SOL");
    assert!(short < reduced && reduced < 0, "{short} → {reduced}");
}

/// A rally at the borrow cap with Phoenix's mark prices 51 slots old. Every remedy reads the
/// trader's health through Hawkeye's margin view, which refuses the stale prices: none acts,
/// and nothing moves. Once the prices are fresh again, the reduction the rally calls for lands.
///
/// Threat: T-37.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_stale_phoenix_mark_leaves_the_autopilot_without_a_reading() {
    let mut ballast = set_up("outages: phoenix stale, rally", &AT_THE_CAP);
    let keeper = keeper();
    ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
    uncross(&mut ballast);
    age_phoenix(&mut ballast);
    let before = Holdings::of(&mut ballast);

    for remedy in REMEDIES {
        refused_with(
            ballast.send_as(&keeper, remedy, &Places::new()),
            MARK_PRICE_UNAVAILABLE,
        );
    }
    assert_eq!(Holdings::of(&mut ballast), before);

    ballast.fork.phoenix().restamp().unwrap();
    let receipt = ballast
        .send_as(&keeper, Tag::ReduceTrading, &Places::new())
        .unwrap();
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::ReduceTrading as u8);
}

/// Phoenix's mark prices 51 slots old: the owner's withdrawal of margin and an order that adds
/// risk fail, with nothing moved; deposits, reductions and cancellations land, and so does
/// everything on Kamino. Phoenix refuses the withdrawal itself. It takes the order, under its
/// penalties for a soft-stale oracle, but the program's envelope check after the fill reads
/// Hawkeye's margin view, which refuses the stale price, so the fill goes with the transaction.
///
/// Threat: T-37.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn on_a_stale_phoenix_mark_the_owner_may_still_reduce() {
    let mut ballast = set_up("outages: phoenix stale, owner", &FAR_FROM_THE_CAP);
    age_phoenix(&mut ballast);
    each_owner_operation(&mut ballast, |operation| match operation {
        Owner::WithdrawMargin | Owner::AddRisk => Some(MARK_PRICE_UNAVAILABLE),
        _ => None,
    });
}

/// How Phoenix's authority halts its exchange.
#[derive(Clone, Copy, Debug)]
enum Halt {
    /// Maintenance, which its authority sets and clears.
    Maintenance,
    /// A restart of the cluster, until its authority acknowledges it.
    Restart,
}

impl Halt {
    const BOTH: [Self; 2] = [Self::Maintenance, Self::Restart];

    /// Halts the exchange.
    fn start(self, fork: &mut Fork) {
        match self {
            Self::Maintenance => fork.phoenix().set_maintenance(true),
            Self::Restart => fork.restart_cluster(),
        }
        .unwrap();
        assert!(!fork.phoenix().exchange_active().unwrap(), "{self:?}");
    }

    /// Resumes the exchange.
    fn end(self, fork: &mut Fork) {
        match self {
            Self::Maintenance => fork.phoenix().set_maintenance(false),
            Self::Restart => fork.phoenix().acknowledge_restart(),
        }
        .unwrap();
        assert!(fork.phoenix().exchange_active().unwrap(), "{self:?}");
    }
}

/// Phoenix's exchange halted: Phoenix refuses the owner's deposits, withdrawals and orders,
/// reducing ones too, with nothing moved; cancellations land, and so does everything on Kamino.
///
/// Threat: T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_halted_exchange_takes_only_cancellations_from_the_owner() {
    for halt in Halt::BOTH {
        let mut ballast = set_up(&format!("outages: {halt:?}, owner"), &FAR_FROM_THE_CAP);
        halt.start(&mut ballast.fork);
        each_owner_operation(&mut ballast, |operation| match operation {
            Owner::DepositMargin | Owner::WithdrawMargin | Owner::AddRisk | Owner::Reduce => {
                Some(EXCHANGE_HALTED)
            }
            _ => None,
        });
    }
}

/// A market that calls for `remedy` on an account set up as `plan`.
struct Call {
    plan: &'static Plan,
    market: fn(&mut Ballast),
    remedy: Tag,
}

/// SOL up 10%: Phoenix needs margin, and Kamino can lend it.
fn rally(ballast: &mut Ballast) {
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();
}

/// Every market up 15% at the borrow cap: the hedge must shrink.
fn rally_at_the_cap(ballast: &mut Ballast) {
    ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
    uncross(ballast);
}

/// JLP and every market down 30%, with Phoenix's budget to pay a withdrawal at once: the
/// hedge's profit repays Kamino.
fn crashed(ballast: &mut Ballast) {
    fill_withdraw_budget(ballast);
    crash(ballast);
}

/// Each remedy and a market that calls for it.
const CALLS: [Call; 4] = [
    Call {
        plan: &FAR_FROM_THE_CAP,
        market: rally,
        remedy: Tag::TopUpTrading,
    },
    Call {
        plan: &CLOSE_TO_THE_CAP,
        market: crashed,
        remedy: Tag::RepayLending,
    },
    Call {
        plan: &EXCESS_MARGIN,
        market: fill_withdraw_budget,
        remedy: Tag::ReturnExcess,
    },
    Call {
        plan: &AT_THE_CAP,
        market: rally_at_the_cap,
        remedy: Tag::ReduceTrading,
    },
];

/// Phoenix's exchange halted when the market calls for a remedy: the rule still chooses it,
/// since Hawkeye's views answer, and Phoenix refuses it whole, Kamino's side of it undone. Once
/// the exchange resumes, the remedy lands.
///
/// Threat: T-41.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_halted_exchange_refuses_every_remedy_until_it_resumes() {
    for halt in Halt::BOTH {
        for call in &CALLS {
            let name = format!("outages: {halt:?}, {}", call.remedy.name());
            let mut ballast = set_up(&name, call.plan);
            let keeper = keeper();
            (call.market)(&mut ballast);
            halt.start(&mut ballast.fork);
            let before = Holdings::of(&mut ballast);

            refused_with(
                ballast.send_as(&keeper, call.remedy, &Places::new()),
                EXCHANGE_HALTED,
            );
            assert_eq!(Holdings::of(&mut ballast), before, "{name}");

            halt.end(&mut ballast.fork);
            let receipt = ballast
                .send_as(&keeper, call.remedy, &Places::new())
                .unwrap_or_else(|error| panic!("{name}: {error:#?}"));
            let (_, protected) = protection(&ballast, &receipt);
            assert_eq!(protected.remedy, call.remedy as u8, "{name}");
        }
    }
}

/// A return Phoenix queued before its exchange halted. During the halt the crank drops the
/// request (`ExchangeInactive`), as it does for a frozen trader: nothing is paid, and the margin
/// stays on Phoenix, whole. `finish_withdrawal` records the miss, refuses to clear the record
/// inside the window, and clears it after, repaying nothing. The rule's next return is refused
/// while the halt lasts, and lands once the exchange resumes.
///
/// Threat: T-41, T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_halt_drops_a_queued_return_and_the_record_clears_after_the_window() {
    for halt in Halt::BOTH {
        let name = format!("outages: {halt:?}, queued return");
        let mut ballast = set_up(&name, &EXCESS_MARGIN);
        let keeper = keeper();
        ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
        let receipt = ballast
            .send_as(&keeper, Tag::ReturnExcess, &Places::new())
            .unwrap();
        let (_, protected) = protection(&ballast, &receipt);
        assert_eq!(protected.queued, 1, "{name}");
        let requested = protected.amount.get();

        halt.start(&mut ballast.fork);
        fill_withdraw_budget(&mut ballast);
        let payout = Places::new().with(
            "payout_account",
            ballast.places.get("phoenix_usdc_account").unwrap(),
        );
        let before = Holdings::of(&mut ballast);
        let receipt = crank_and_finish(&mut ballast, &keeper, &payout)
            .unwrap_or_else(|error| panic!("{name}: {error:#?}"));
        assert!(
            receipt
                .logs
                .iter()
                .any(|log| log.contains("Dropped withdrawal request: ExchangeInactive")),
            "{name}: {:#?}",
            receipt.logs
        );
        let unpaid: WithdrawalUnpaid = ballast.emitted(&receipt);
        assert_eq!(
            (unpaid.remedy, unpaid.requested.get()),
            (Tag::ReturnExcess as u8, requested),
            "{name}"
        );
        assert_eq!(
            Holdings::of(&mut ballast),
            Holdings {
                queued: None,
                events: before.events + 1,
                ..before
            },
            "{name}"
        );
        let (error, logs) = refused(ballast.send_as(&keeper, Tag::FinishWithdrawal, &payout));
        assert_eq!(
            error,
            code(BallastError::PayoutNotFound),
            "{name}: {logs:#?}"
        );

        wait(&mut ballast.fork, PAYOUT_WINDOW_SLOTS);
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
            (requested, 0, 0),
            "{name}"
        );
        assert_eq!(ballast.state().withdrawal.get(), None, "{name}");

        refused_with(
            ballast.send_as(&keeper, Tag::ReturnExcess, &Places::new()),
            EXCHANGE_HALTED,
        );
        halt.end(&mut ballast.fork);
        let receipt = ballast
            .send_as(&keeper, Tag::ReturnExcess, &Places::new())
            .unwrap_or_else(|error| panic!("{name}: {error:#?}"));
        let (_, protected) = protection(&ballast, &receipt);
        assert_eq!(protected.remedy, Tag::ReturnExcess as u8, "{name}");
    }
}

/// What the crowd of other borrowers holds on Kamino ([`lend_out_usdc`]): one JLP for every
/// two USDC free in the reserve, which the snapshot sets. At the tests' $3.60 a JLP and
/// Kamino's 84%, the crowd may borrow half again the free liquidity.
fn crowd_collateral(fork: &mut Fork) -> u64 {
    usdc_liquidity(fork) / 2
}

/// The USDC in Kamino's reserve vault, which its borrowers may take.
fn usdc_liquidity(fork: &mut Fork) -> u64 {
    fork.kamino().liquidity(KaminoReserve::Usdc).unwrap()
}

/// Lends Kamino's free USDC out to other borrowers, as a rush of them does in a sharp move
/// (T-44): one obligation of the crowd's borrows all a borrow can receive, its fee included,
/// within the vault's liquidity. At the snapshot that liquidity is what binds, not the borrow
/// limit, the utilization limit or the daily cap, and the withdrawal queue is empty. Returns
/// the crowd, its obligation and what it received.
fn lend_out_usdc(ballast: &mut Ballast) -> (Keypair, KaminoObligation, u64) {
    let jlp = ballast.places.get("collateral_liquidity_mint").unwrap();
    let crowd = keypair("outages: the crowd");
    let fork = &mut ballast.fork;
    let collateral = crowd_collateral(fork);
    fork.set_token_balance(&crowd.pubkey(), &jlp, collateral)
        .unwrap();
    let obligation = fork.kamino().open_obligation(&crowd).unwrap();
    fork.kamino()
        .deposit(&obligation, &crowd, collateral)
        .unwrap();
    let address = fork.address(KaminoReserve::Usdc.name()).unwrap();
    let fee = Reserve::new(&fork.account(&address).unwrap().data)
        .unwrap()
        .origination_fee();
    let received = fee.receivable(usdc_liquidity(fork));
    fork.kamino().borrow(&obligation, &crowd, received).unwrap();
    (crowd, obligation, received)
}

/// Kamino's USDC reserve lent out to others: a rally the rule answers with a borrow while
/// the reserve can lend finds no room to borrow, and the rule reduces the hedge instead. The
/// top-up refuses as another remedy's, and the reduction lands. Once the crowd repays, the
/// reserve lends again.
///
/// Threat: T-44.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_dry_usdc_reserve_turns_a_top_up_into_a_reduction() {
    let mut ballast = set_up("outages: dry reserve", &FAR_FROM_THE_CAP);
    let keeper = keeper();
    let liquidity = usdc_liquidity(&mut ballast.fork);
    let (crowd, obligation, received) = lend_out_usdc(&mut ballast);
    let left = usdc_liquidity(&mut ballast.fork);
    println!(
        "the crowd borrowed ${} of ${}; {left} base units left",
        received / TOKEN,
        liquidity / TOKEN,
    );
    assert!(left < TOKEN);

    // SOL up 10%, as in `a_rally_tops_up_the_hedge_with_a_borrow`, which tops up.
    ballast
        .fork
        .phoenix()
        .scale_mark_price("SOL", SOL_RALLY)
        .unwrap();
    uncross(&mut ballast);
    let (error, logs) = refused(ballast.send_as(&keeper, Tag::TopUpTrading, &Places::new()));
    assert_eq!(error, code(BallastError::OtherRemedy), "{logs:#?}");

    let mut repaid = ballast.fork.clone();
    let before = Holdings::of(&mut ballast);
    let short = position(&mut ballast, "SOL");
    let receipt = ballast
        .send_as(&keeper, Tag::ReduceTrading, &Places::new())
        .unwrap();
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::ReduceTrading as u8);
    let lending = protected.before.lending;
    println!(
        "Kamino as the reduction read it: debt ${}, allowed ${}",
        lending.debt.get() / 1_000_000,
        lending.allowed_debt.get() / 1_000_000
    );
    assert_eq!(lending.allowed_debt, lending.debt, "{protected:#?}");
    let after = Holdings::of(&mut ballast);
    assert_eq!(after.debt, before.debt);
    assert!(position(&mut ballast, "SOL").abs() < short.abs());

    // Had the crowd repaid half first, the reserve would lend again, and the rule would top up.
    std::mem::swap(&mut ballast.fork, &mut repaid);
    ballast
        .fork
        .kamino()
        .repay(&obligation, &crowd, received / 2)
        .unwrap();
    let receipt = ballast
        .send_as(&keeper, Tag::TopUpTrading, &Places::new())
        .unwrap();
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::TopUpTrading as u8);
}
