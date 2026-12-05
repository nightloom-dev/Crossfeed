//! Phoenix's withdraw queue crowded by other traders, as a run on Phoenix leaves it (threat
//! model T-42, T-60). The queue holds at most 2,048 requests, which Phoenix's crank pays in
//! order. The fork fills it with requests of traders that have no account
//! (`Phoenix::crowd_withdraw_queue`), ahead of the account's own.
//!
//! - Every remedy walks the queue for the trader's request: `top_up_trading` and
//!   `reduce_trading` twice, before and after; `return_excess` and `repay_lending` three times
//!   when Phoenix queues their withdrawal, and Phoenix walks it once more to queue it. Each
//!   still fits the ceiling `docs/reference/compute.md` names, with the queue as full as it can
//!   be for it.
//! - A full queue takes no withdrawal: Phoenix refuses it whole (`WithdrawQueueFull`), whatever
//!   its budget, the owner's and the autopilot's alike. Nothing moves. The remedies that do not
//!   withdraw run.
//! - Nor does Phoenix take a request above the most its budget holds, which the crank could
//!   never pay (`WithdrawRequestTooLarge`).

use ballast_fork::{ForkError, Receipt};
use ballast_program::instruction::Tag;
use ballast_program::venues::phoenix::address::USDC_MINT;
use ballast_program::venues::phoenix::queue::QUEUE_CAPACITY;

use crate::account::Ballast;
use crate::autopilot::{
    AT_THE_CAP, CLOSE_TO_THE_CAP, EXCESS_MARGIN, FAR_FROM_THE_CAP, Plan, RALLY, SOL_RALLY, crash,
    fill_withdraw_budget, keeper, protection, set_up, uncross,
};
use crate::budget::ceiling;
use crate::capabilities::Holdings;
use crate::client::{Places, TOKEN, amount, refused_with, units};

/// Phoenix's refusal of a withdrawal while its queue is full.
const QUEUE_FULL: (u32, &str) = (37_125, "WithdrawQueueFull");
/// Phoenix's refusal of a withdrawal above the most its budget holds.
const TOO_LARGE: (u32, &str) = (37_124, "WithdrawRequestTooLarge");
/// What Phoenix logs when it refuses one.
const REJECTED: &str = "Program log: Withdrawal request rejected: QueueFull";
/// What each request of the crowd asks for.
const REQUESTED: u64 = 1_000 * TOKEN;
/// The most a walk of the queue may cost per request it passes, the program's or Phoenix's:
/// about 16 compute units for the program's and 22 for Phoenix's on the snapshot.
const MOST_PER_REQUEST: u64 = 24;

/// A remedy, and the account and market that call for it.
struct Case {
    name: &'static str,
    plan: &'static Plan,
    market: fn(&mut Ballast),
    remedy: Tag,
    /// Whether the remedy withdraws from Phoenix, which queues it behind the crowd.
    withdraws: bool,
}

/// One case of each remedy, as `autopilot.rs` calls for it, the withdrawals queued.
const CASES: [Case; 4] = [
    Case {
        name: "full queue: top up",
        plan: &FAR_FROM_THE_CAP,
        market: |ballast| {
            ballast
                .fork
                .phoenix()
                .scale_mark_price("SOL", SOL_RALLY)
                .unwrap();
        },
        remedy: Tag::TopUpTrading,
        withdraws: false,
    },
    Case {
        name: "full queue: reduce",
        plan: &AT_THE_CAP,
        market: |ballast| {
            ballast.fork.phoenix().scale_mark_prices(RALLY).unwrap();
            uncross(ballast);
        },
        remedy: Tag::ReduceTrading,
        withdraws: false,
    },
    Case {
        name: "full queue: return",
        plan: &EXCESS_MARGIN,
        market: |ballast| ballast.fork.phoenix().set_withdraw_budget(0).unwrap(),
        remedy: Tag::ReturnExcess,
        withdraws: true,
    },
    Case {
        name: "full queue: repay",
        plan: &CLOSE_TO_THE_CAP,
        market: |ballast| {
            ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
            crash(ballast);
        },
        remedy: Tag::RepayLending,
        withdraws: true,
    },
];

/// Sends `remedy` as a keeper does, and checks that it ran.
fn remedy(ballast: &mut Ballast, remedy: Tag) -> Receipt {
    let receipt = ballast.send_as(&keeper(), remedy, &Places::new()).unwrap();
    assert_eq!(protection(ballast, &receipt).1.remedy, remedy as u8);
    receipt
}

/// Each remedy, once with the queue empty and once with it as full as it can be for the
/// remedy: full for those that do not withdraw, one place left for those that do, which take
/// it. The walks cost what the requests they pass cost, and the remedy stays within its
/// ceiling.
///
/// Threat: T-42, T-76.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn every_remedy_behind_a_full_queue_stays_within_its_ceiling() {
    for case in CASES {
        let mut ballast = set_up(case.name, case.plan);
        (case.market)(&mut ballast);
        let empty = ballast.fork.clone();
        let alone = units(&remedy(&mut ballast, case.remedy));

        ballast.fork = empty;
        let ahead = if case.withdraws {
            QUEUE_CAPACITY - 1
        } else {
            QUEUE_CAPACITY
        };
        ballast
            .fork
            .phoenix()
            .crowd_withdraw_queue(ahead, REQUESTED)
            .unwrap();
        let behind = units(&remedy(&mut ballast, case.remedy));

        let trader = ballast.trader().address;
        let (len, place) = ballast
            .fork
            .phoenix()
            .withdraw_queue_place(&trader)
            .unwrap();
        let walks = if case.withdraws {
            assert_eq!((len, place), (2_048, Some(2_047)), "{}", case.name);
            4
        } else {
            assert_eq!((len, place), (2_048, None), "{}", case.name);
            2
        };
        let extra = behind - alone;
        println!(
            "{}: {alone} compute units with the queue empty, {behind} behind {ahead} requests: \
             {extra} more, {} per request a walk passes",
            case.remedy.name(),
            extra / (walks * u64::from(ahead))
        );
        assert!(
            extra <= walks * u64::from(ahead) * MOST_PER_REQUEST,
            "{}: {extra}",
            case.name
        );
        assert!(behind <= ceiling(case.remedy), "{}: {behind}", case.name);
    }
}

/// A full queue: Phoenix refuses a withdrawal whole, with its budget full, the autopilot's
/// return and repayment and the owner's alike, and nothing moves. It does not succeed while
/// neither paying nor queueing the request (review B-1). The remedies that do not withdraw run
/// (`every_remedy_behind_a_full_queue_stays_within_its_ceiling`).
///
/// Threat: T-42, T-60.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_full_queue_refuses_every_withdrawal_whole() {
    for case in CASES.iter().filter(|case| case.withdraws) {
        let name = &format!("{}, refused", case.name);
        let mut ballast = set_up(name, case.plan);
        (case.market)(&mut ballast);
        fill_withdraw_budget(&mut ballast);
        ballast
            .fork
            .phoenix()
            .crowd_withdraw_queue(QUEUE_CAPACITY, REQUESTED)
            .unwrap();
        let before = Holdings::of(&mut ballast);

        let sent = ballast.send_as(&keeper(), case.remedy, &Places::new());
        let Err(ForkError::Transaction { logs, .. }) = &sent else {
            panic!("{name}: expected Phoenix to refuse, got {sent:?}");
        };
        assert!(logs.iter().any(|log| log == REJECTED), "{name}: {logs:#?}");
        refused_with(sent, QUEUE_FULL);
        assert_eq!(Holdings::of(&mut ballast), before, "{name}");

        let sent = ballast.send(Tag::WithdrawMargin, &Places::new(), &amount(100 * TOKEN));
        refused_with(sent, QUEUE_FULL);
        assert_eq!(Holdings::of(&mut ballast), before, "{name}: the owner's");
    }
}

/// The queue's other limit: a request above the most Phoenix's budget holds, which the crank
/// could never pay. Phoenix refuses it whole (`WithdrawRequestTooLarge`) with its budget full
/// and its queue empty, and nothing moves (review B-1).
///
/// Threat: T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_request_above_phoenixs_budget_is_refused_whole() {
    let mut ballast = Ballast::opened("full queue: too large");
    fill_withdraw_budget(&mut ballast);
    let max_budget = ballast
        .fork
        .phoenix()
        .withdrawal_limits()
        .unwrap()
        .max_budget;
    let margin = max_budget + 200_000 * TOKEN;
    ballast.fund(&USDC_MINT, margin);
    ballast
        .send(Tag::DepositMargin, &Places::new(), &amount(margin))
        .unwrap();
    let before = Holdings::of(&mut ballast);
    assert_eq!(before.margin, i64::try_from(margin).unwrap());

    let sent = ballast.send(Tag::WithdrawMargin, &Places::new(), &amount(max_budget + 1));
    refused_with(sent, TOO_LARGE);
    assert_eq!(Holdings::of(&mut ballast), before);
}
