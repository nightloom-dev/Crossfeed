//! Griefing the autopilot (plan 3.3; threat model T-25, T-26, T-28): calls as often as anyone
//! likes, calls for dust, calls at the very edge of a trigger.
//!
//! No keeper is paid in this version (ADR 0009), so a call gains its caller nothing, and costs
//! the account only what the remedies themselves cost: a venue's fees, a reduction's slippage.
//! So a remedy must act only when the rule says, by exactly what it says, and leave nothing for
//! a second call to do.
//!
//! As in `tests/autopilot.rs`, a CPI does nothing off-chain: a test says what Hawkeye's views
//! return before the action and after it, and builds the obligation as klend would leave it. A
//! repayment the rule names ends at its withdrawal on the host, which Phoenix neither pays nor
//! queues there (`WithdrawalNotQueued`): that is how a test sees it triggered.
#![allow(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "test fixtures: a bad index or a fixture that does not build is a test bug, and \
              panics"
)]

mod common;

use ballast_program::error::BallastError;
use ballast_program::instruction::Tag;
use ballast_program::venues::phoenix::PhoenixError;
use common::autopilot::{self, AT_CAP, FREE, HEDGED, REDUCED, Trader, Venues};
use common::fixtures::{read, without_arguments};
use common::kamino::{self, DOLLAR, HEALTHY, Values};
use common::phoenix::{self, MARKETS};
use common::{Account, Entry, NO_EVENTS, Outcome, TestEnv, run};
use klend_interface::state::PodU128;
use phoenix_rise_ix::hawkeye::ViewMarginReturn;
use pinocchio::program_error::ProgramError;

const NOW: i64 = 1_765_000_000;

/// Where every remedy takes the Ballast account.
const ACCOUNT_PLACE: usize = 1;

/// The trader below the fixtures' minimum of 600%: $1,000 of equity against $200 of
/// maintenance margin, 500%. Reaching the target of 900% takes $800.
const BELOW: (i64, u64) = (1_000, 200);

/// The trader after the top-up's $800: at its target of 900%.
const TOPPED_UP: (i64, u64) = (1_800, 200);

/// What Hawkeye's views return for a trader whose margin is `margin`, with a long of $5,000 on
/// the first market.
fn views_of(margin: &ViewMarginReturn) -> Vec<Vec<u8>> {
    phoenix::views(margin, &[phoenix::position(&MARKETS[0], 5_000)])
}

/// `margin` with `units` of USDC more equity, in base units: Phoenix's effective collateral.
fn plus(margin: ViewMarginReturn, units: i64) -> ViewMarginReturn {
    ViewMarginReturn {
        effective_collateral_quote_lots: margin
            .effective_collateral_quote_lots
            .checked_add(units)
            .unwrap(),
        ..margin
    }
}

/// Runs `tag` on `accounts`, Hawkeye's views returning each of `reads` in turn.
fn remedy(tag: Tag, accounts: &[Account], reads: &[Vec<Vec<u8>>]) -> Outcome {
    let env = TestEnv::at(NOW);
    for read in reads {
        phoenix::will_view(&env, read);
    }
    let entries: Vec<Entry> = accounts.iter().cloned().map(Entry::from).collect();
    run(&entries, &without_arguments(tag), &env)
}

/// Asserts that `outcome` is refused with `error`, changed nothing of `accounts`, and emitted
/// nothing.
fn assert_refused(outcome: &Outcome, accounts: &[Account], error: impl Into<ProgramError>) {
    assert_eq!(outcome.result, Err(error.into()));
    assert_eq!(outcome.accounts, accounts);
    assert_eq!(outcome.events, NO_EVENTS);
}

/// The accounts of `tag` with `venues`, the account's state as `outcome` left it.
fn after(outcome: &Outcome, tag: Tag, venues: Venues) -> Vec<Account> {
    let venues = Venues {
        state: read(&outcome.accounts[ACCOUNT_PLACE]),
        ..venues
    };
    autopilot::accounts(tag, &venues)
}

/// A top-up brings the trader to its target, not just over its minimum, and borrows within the
/// lending venue's trigger: after it, no remedy has anything to do, the top-up included. So a
/// protection cannot be split into many small ones, nor followed by one that moves the money
/// back.
///
/// Threat: T-25, T-28.
#[test]
fn after_a_top_up_no_remedy_has_anything_to_do() {
    let tag = Tag::TopUpTrading;
    let accounts = autopilot::accounts(tag, &Venues::healthy(tag));
    let first = remedy(
        tag,
        &accounts,
        &[
            autopilot::views(BELOW.0, BELOW.1),
            autopilot::views(TOPPED_UP.0, TOPPED_UP.1),
        ],
    );
    assert_eq!(first.result, Ok(()));

    // What the top-up left: the obligation with the $800 it borrowed, 60% of the way to
    // liquidation against a trigger of 75%; the trader at 900%.
    let left = Values {
        debt: 4_800,
        ..HEALTHY
    };
    for tag in [Tag::TopUpTrading, Tag::RepayLending, Tag::ReturnExcess] {
        let accounts = after(&first, tag, Venues::at(tag, left));
        let outcome = remedy(
            tag,
            &accounts,
            &[autopilot::views(TOPPED_UP.0, TOPPED_UP.1)],
        );
        assert_refused(&outcome, &accounts, BallastError::NotTriggered);
    }
    let topped_up = Trader {
        equity: TOPPED_UP.0,
        maintenance: TOPPED_UP.1,
        ..HEDGED
    };
    let accounts = after(
        &first,
        Tag::ReduceTrading,
        Venues::at(Tag::ReduceTrading, left),
    );
    let outcome = remedy(Tag::ReduceTrading, &accounts, &[topped_up.views()]);
    assert_refused(&outcome, &accounts, BallastError::NotTriggered);
}

/// A reduction brings the trader back above its minimum: a second finds nothing to close.
///
/// Threat: T-25, T-28.
#[test]
fn after_a_reduction_another_has_nothing_to_close() {
    let tag = Tag::ReduceTrading;
    let accounts = autopilot::accounts(tag, &Venues::at(tag, AT_CAP));
    let first = remedy(
        tag,
        &accounts,
        &[autopilot::reduction_views(&HEDGED, &REDUCED)],
    );
    assert_eq!(first.result, Ok(()));

    // The trader at 899%, $989 against $110; the obligation where it was, at its borrow cap.
    let accounts = after(&first, tag, Venues::at(tag, AT_CAP));
    let outcome = remedy(tag, &accounts, &[REDUCED.views()]);
    assert_refused(&outcome, &accounts, BallastError::NotTriggered);
}

/// A remedy starts a unit of USDC past its trigger, and not at the trigger itself: a caller
/// cannot round a venue into a remedy.
///
/// Threat: T-22, T-25.
#[test]
fn a_trigger_is_crossed_by_a_unit_or_not_at_all() {
    // The trader at its minimum of 600%: $1,200 against $200.
    let tag = Tag::TopUpTrading;
    let accounts = autopilot::accounts(tag, &Venues::healthy(tag));
    let at_minimum = phoenix::margin(1_200, 200, 1);
    let outcome = remedy(tag, &accounts, &[views_of(&at_minimum)]);
    assert_refused(&outcome, &accounts, BallastError::NotTriggered);
    let below = plus(at_minimum, -1);
    let outcome = remedy(
        tag,
        &accounts,
        &[views_of(&below), autopilot::views(TOPPED_UP.0, TOPPED_UP.1)],
    );
    assert_eq!(outcome.result, Ok(()));

    // The obligation at its trigger of 75%: $6,000 of debt against $8,000 at liquidation, the
    // trader with $700 free above its target. The least debt klend counts more is above it.
    let tag = Tag::RepayLending;
    let at_trigger = Values {
        debt: 6_000,
        ..HEALTHY
    };
    let accounts = autopilot::accounts(tag, &Venues::at(tag, at_trigger));
    let outcome = remedy(tag, &accounts, &[autopilot::views(FREE.0, FREE.1)]);
    assert_refused(&outcome, &accounts, BallastError::NotTriggered);
    let above = Venues {
        obligation: kamino::obligation_at(at_trigger, |obligation| {
            obligation.borrow_factor_adjusted_debt_value_sf =
                PodU128::from_primitive(6_000 * DOLLAR + 1);
        }),
        ..Venues::at(tag, at_trigger)
    };
    let accounts = autopilot::accounts(tag, &above);
    let outcome = remedy(tag, &accounts, &[autopilot::views(FREE.0, FREE.1)]);
    assert_refused(&outcome, &accounts, PhoenixError::WithdrawalNotQueued);

    // The trader at its maximum of 1,500%: $3,000 against $200.
    let tag = Tag::ReturnExcess;
    let accounts = autopilot::accounts(tag, &Venues::healthy(tag));
    let at_maximum = phoenix::margin(3_000, 200, 1);
    let outcome = remedy(tag, &accounts, &[views_of(&at_maximum)]);
    assert_refused(&outcome, &accounts, BallastError::NotTriggered);
    let outcome = remedy(tag, &accounts, &[views_of(&plus(at_maximum, 1))]);
    assert_refused(&outcome, &accounts, PhoenixError::WithdrawalNotQueued);
}

/// Margin above the maximum returns from the settings' threshold up, $50 in the fixtures, and
/// never as dust below it.
///
/// Threat: T-25.
#[test]
fn margin_returns_from_the_threshold_up() {
    let tag = Tag::ReturnExcess;
    let accounts = autopilot::accounts(tag, &Venues::healthy(tag));
    // Against $1 of maintenance margin, $59 of equity is far above the maximum of 1,500%, with
    // $50 free above the target of 900%: the threshold itself, which the rule returns.
    let at_threshold = phoenix::margin(59, 1, 1);
    let outcome = remedy(tag, &accounts, &[views_of(&at_threshold)]);
    assert_refused(&outcome, &accounts, PhoenixError::WithdrawalNotQueued);
    // A unit less is dust.
    let outcome = remedy(tag, &accounts, &[views_of(&plus(at_threshold, -1))]);
    assert_refused(&outcome, &accounts, BallastError::NotTriggered);
}

/// No keeper fee in this version (ADR 0009): a remedy that runs pays its caller nothing, and
/// moves nothing out of the account itself.
///
/// Threat: T-17, T-26.
#[test]
fn a_remedy_pays_its_caller_nothing() {
    let tag = Tag::TopUpTrading;
    let accounts = autopilot::accounts(tag, &Venues::healthy(tag));
    let outcome = remedy(
        tag,
        &accounts,
        &[
            autopilot::views(BELOW.0, BELOW.1),
            autopilot::views(TOPPED_UP.0, TOPPED_UP.1),
        ],
    );
    assert_eq!(outcome.result, Ok(()));
    // Every account as it was, the account's count of events aside.
    for (place, (before, after)) in accounts.iter().zip(&outcome.accounts).enumerate() {
        if place == ACCOUNT_PLACE {
            assert_eq!(after.lamports, before.lamports);
        } else {
            assert_eq!(after, before, "{}", tag.accounts()[place].name);
        }
    }
}
