//! The autopilot's withdrawals from Phoenix paid late (threat model T-42 (b)). A return or a
//! repayment that Phoenix's withdraw queue holds is paid by its crank, which anyone runs, after
//! the market may have moved. Before it pays, Phoenix checks the trader's margin again, as for
//! a withdrawal of its own: it pays the request whole if the margin still allows it, and
//! otherwise drops it whole (`InsufficientMargin`), with nothing paid and nothing taken. It never
//! pays part of a request.
//!
//! So a late payout never takes the trader below what Phoenix lets it withdraw down to. The
//! rule answers what the move left on the next reading, as it would without a withdrawal.

use ballast_fork::{Fork, Scale};
use ballast_program::error::BallastError;
use ballast_program::events::{WithdrawalFinished, WithdrawalUnpaid};
use ballast_program::instruction::Tag;
use ballast_program::instructions::finish_withdrawal::PAYOUT_WINDOW_SLOTS;

use ballast_program::venues::phoenix::address::USDC_MINT;
use klend_interface::state::LendingMarket;

use crate::account::Ballast;
use crate::autopilot::{
    EXCESS_MARGIN, crank_and_finish, debt, fill_withdraw_budget, keeper, margin, protection, set_up,
};
use crate::capabilities::Holdings;
use crate::client::{Places, TOKEN, code, refused};
use crate::trading::wait;

/// What the market does while the return waits: SOL up 10%, which the trader's margin still
/// allows the return through.
const ALLOWED: Scale = Scale::percent(110);
/// SOL up 15%: after it, the return would leave the trader with less than Phoenix lets it
/// withdraw down to.
const TOO_FAR: Scale = Scale::percent(115);

/// [`EXCESS_MARGIN`]'s account with its return waiting in Phoenix's queue, Phoenix's budget
/// spent, and then SOL moved by `rally`, the book uncrossed, and the budget back. Returns
/// the amount the return requested.
fn queued_then(ballast: &mut Ballast, rally: Scale) -> u64 {
    ballast.fork.phoenix().set_withdraw_budget(0).unwrap();
    let receipt = ballast
        .send_as(&keeper(), Tag::ReturnExcess, &Places::new())
        .unwrap();
    let (_, protected) = protection(ballast, &receipt);
    assert_eq!(protected.queued, 1);
    move_sol(&mut ballast.fork, rally);
    fill_withdraw_budget(ballast);
    protected.amount.get()
}

/// Moves SOL's mark price by `scale`, and uncrosses its book as takers do while a price moves.
fn move_sol(fork: &mut Fork, scale: Scale) {
    fork.phoenix().scale_mark_price("SOL", scale).unwrap();
    fork.phoenix().uncross("SOL").unwrap();
}

/// The account's payout account for `finish_withdrawal`: its own of wrapped USDC.
fn payout(ballast: &Ballast) -> Places {
    Places::new().with(
        "payout_account",
        ballast.places.get("phoenix_usdc_account").unwrap(),
    )
}

/// SOL up 10% while the return waits: the trader's margin still allows it. The crank pays it
/// whole, its enqueueing fee out of the margin, and `finish_withdrawal` repays Kamino with all
/// of it. The rally left the trader below the band, and the rule tops it up, as it would have
/// without the return.
///
/// Threat: T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_late_payout_the_margin_still_allows_is_paid_whole() {
    let mut ballast = set_up("withdrawals: late, allowed", &EXCESS_MARGIN);
    let keeper = keeper();
    let requested = queued_then(&mut ballast, ALLOWED);
    let fee = ballast
        .fork
        .phoenix()
        .withdrawal_limits()
        .unwrap()
        .enqueueing_fee;
    let (debt_before, margin_before) = (debt(&mut ballast), margin(&mut ballast));

    let payout = payout(&ballast);
    let receipt = crank_and_finish(&mut ballast, &keeper, &payout).unwrap();
    let finished: WithdrawalFinished = ballast.emitted(&receipt);
    assert_eq!(
        (
            finished.requested.get(),
            finished.unwrapped.get(),
            finished.repaid.get()
        ),
        (requested, requested, requested)
    );
    assert_eq!(
        margin(&mut ballast),
        margin_before - i64::try_from(requested + fee).unwrap()
    );
    assert!(debt(&mut ballast) + requested <= debt_before + 1);
    assert_eq!(ballast.state().withdrawal.get(), None);

    let receipt = ballast
        .send_as(&keeper, Tag::TopUpTrading, &Places::new())
        .unwrap();
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.remedy, Tag::TopUpTrading as u8);
}

/// SOL up 15% while the return waits: paid, it would leave the trader with less margin than
/// Phoenix lets it withdraw down to. The crank drops it whole, with nothing paid and no fee,
/// and `finish_withdrawal` beside it notes the miss. The margin is still above the band, but
/// the record keeps a new return waiting until the window passes, so nothing is resent at
/// once. After the window the record clears with nothing repaid, and the rule returns what
/// the margin now allows, less than before, which Phoenix pays at once.
///
/// Threat: T-42.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_late_payout_the_margin_no_longer_allows_is_dropped_whole() {
    let mut ballast = set_up("withdrawals: late, too far", &EXCESS_MARGIN);
    let keeper = keeper();
    let requested = queued_then(&mut ballast, TOO_FAR);
    let before = Holdings::of(&mut ballast);

    let payout = payout(&ballast);
    let receipt = crank_and_finish(&mut ballast, &keeper, &payout).unwrap();
    assert!(
        receipt
            .logs
            .iter()
            .any(|log| log.contains("Dropped withdrawal request: InsufficientMargin")),
        "{:#?}",
        receipt.logs
    );
    let unpaid: WithdrawalUnpaid = ballast.emitted(&receipt);
    assert_eq!(
        (unpaid.remedy, unpaid.requested.get()),
        (Tag::ReturnExcess as u8, requested)
    );
    assert_eq!(
        Holdings::of(&mut ballast),
        Holdings {
            queued: None,
            events: before.events + 1,
            ..before
        }
    );

    let (error, logs) = refused(ballast.send_as(&keeper, Tag::ReturnExcess, &Places::new()));
    assert_eq!(error, code(BallastError::WithdrawalPending), "{logs:#?}");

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
        (requested, 0, 0)
    );
    assert_eq!(ballast.state().withdrawal.get(), None);

    let receipt = ballast
        .send_as(&keeper, Tag::ReturnExcess, &Places::new())
        .unwrap();
    let (_, protected) = protection(&ballast, &receipt);
    assert_eq!(protected.queued, 0);
    assert!(protected.amount.get() < requested, "{protected:#?}");
}

/// Sets the JLP market's smallest value a position may keep after a partial repayment
/// (`min_net_value_in_obligation_sf`) a dollar above what repaying `requested` leaves of the
/// debt: klend then refuses that repayment (`NetValueRemainingTooSmall`), as it does on
/// mainnet when interest leaves less than a cent after a repayment of the debt as it was.
fn floor_above_what_is_left(ballast: &mut Ballast, requested: u64) {
    let left = debt(ballast) - requested;
    let address = ballast.fork.address("kamino.jlp_market").unwrap();
    let mut market = ballast.fork.account(&address).unwrap();
    let at = 8 + core::mem::offset_of!(LendingMarket, min_net_value_in_obligation_sf);
    let dollars_sf = (u128::from(left + TOKEN) << 60) / u128::from(TOKEN);
    market.data[at..at + 16].copy_from_slice(&dollars_sf.to_le_bytes());
    ballast.fork.set_account(address, market).unwrap();
}

/// A payout that would leave less of the debt than klend lets a repayment leave, with the
/// whole debt in the account's token account: `finish_withdrawal` repays the whole debt, more
/// than the payout, rather than fail at every try.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_payout_that_would_leave_too_little_debt_repays_all_of_it() {
    let mut ballast = set_up("withdrawals: dust, held", &EXCESS_MARGIN);
    let keeper = keeper();
    let requested = queued_then(&mut ballast, ALLOWED);
    floor_above_what_is_left(&mut ballast, requested);
    let owed = debt(&mut ballast);
    ballast.fund(&USDC_MINT, owed);

    let payout = payout(&ballast);
    let receipt = crank_and_finish(&mut ballast, &keeper, &payout).unwrap();
    let finished: WithdrawalFinished = ballast.emitted(&receipt);
    assert_eq!(finished.unwrapped.get(), requested);
    assert!(finished.repaid.get() >= owed, "{owed}: {finished:#?}");
    assert_eq!(debt(&mut ballast), 0);
    assert_eq!(
        ballast.balance(&USDC_MINT),
        owed + requested - finished.repaid.get()
    );
    assert_eq!(ballast.state().withdrawal.get(), None);
}

/// The same payout without the whole debt in the account: `finish_withdrawal` repays what
/// leaves klend's floor and a unit, keeps the rest of the payout in the account's token
/// account, and clears the record.
#[test]
#[ignore = "needs the mainnet snapshot and the SBF build: make fork-test"]
fn a_payout_that_would_leave_too_little_debt_leaves_the_floor() {
    let mut ballast = set_up("withdrawals: dust, short", &EXCESS_MARGIN);
    let keeper = keeper();
    let requested = queued_then(&mut ballast, ALLOWED);
    floor_above_what_is_left(&mut ballast, requested);
    let owed = debt(&mut ballast);

    let payout = payout(&ballast);
    let receipt = crank_and_finish(&mut ballast, &keeper, &payout).unwrap();
    let finished: WithdrawalFinished = ballast.emitted(&receipt);
    let repaid = finished.repaid.get();
    assert_eq!(finished.unwrapped.get(), requested);
    assert!(
        0 < repaid && repaid < requested,
        "{requested}: {finished:#?}"
    );
    // The floor: a dollar above what the payout would have left, in USDC near a dollar.
    let left = debt(&mut ballast);
    let would_have_left = owed - requested;
    assert!(
        would_have_left + TOKEN <= left && left < would_have_left + 2 * TOKEN,
        "{owed} {requested} {left}"
    );
    assert_eq!(ballast.balance(&USDC_MINT), requested - repaid);
    assert_eq!(ballast.state().withdrawal.get(), None);
}
