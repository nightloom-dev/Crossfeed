//! `finish_withdrawal`, anyone, in every mode: the second step of a withdrawal a remedy asked
//! for and the trading venue queued (ADR 0009). It repays lending debt with what the venue
//! paid, or clears the record of a payout that never came.
//!
//! It runs in every mode, since it completes a decision taken under `Protect`, and in the
//! transactions the remedies run in: the composition guard applies to it ([`crate::guard`]).
//! The guard also lets Lighthouse's instructions, which wallets add to check what they sign,
//! run beside it and beside no remedy: an owner may finish from a wallet.
//! It checks every account first: the caller, the account, the event accounts, the account's
//! USDC token account, its associated one ([`Frame`]), and the venues' accounts. It then:
//! 1. refuses unless the account records a withdrawal of the autopilot's
//!    ([`BallastError::NoPendingWithdrawal`]);
//! 2. refuses while the trading venue's queue holds a request of the trader's
//!    ([`BallastError::WithdrawalNotPaid`]): the crank has not paid it yet;
//! 3. reads the payout account, which the caller names among the account's token accounts of
//!    Phoenix's wrapped USDC: whoever runs the crank chooses where Phoenix pays;
//! 4. if it holds at least the amount requested, the venue paid: it turns that amount into
//!    the account's USDC, repays lending debt with what reached it, and clears the record. It
//!    repays nothing if the lending venue closed the obligation or the account owes nothing,
//!    and at most the debt: the rest stays in the account. Where what reached it would leave
//!    less debt than the lending venue lets a repayment leave, it repays the whole debt if the
//!    account holds it, or leaves that floor ([`lending::Repayment::repay_if_owed`]);
//! 5. if not, and the payout was not missed before, it notes the slot: the venue may have
//!    dropped the request, or paid it into another account;
//! 6. if not, and it was missed at least [`PAYOUT_WINDOW_SLOTS`] slots ago, it clears the
//!    record without repaying; otherwise it refuses ([`BallastError::PayoutNotFound`]).
//!
//! The window lets a keeper find a payout the crank sent to another account before anyone can
//! clear the record, and a dropped request costs lending protection at most the window.
//! Repaying only takes risk away, so nothing is checked after, as after the owner's `repay`.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none, checked before anything is read.
//!
//! Emits [`crate::events::WithdrawalFinished`] when it clears the record, and
//! [`crate::events::WithdrawalUnpaid`] when it first misses the payout.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::autopilot::{self, ACCOUNT, CALLER, DEBT, EVENTS, Frame, LENDING, USDC_ACCOUNT, framed};
use super::owner::no_arguments;
use crate::checked;
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{WithdrawalFinished, WithdrawalUnpaid};
use crate::guard;
use crate::instruction::{AccountSpec, Tag, in_a_row, merge, place_of, places};
use crate::state::{AutopilotWithdrawal, PendingWithdrawal};
use crate::venues::phoenix::accounts::WITHDRAW_QUEUE_ACCOUNT;
use crate::venues::phoenix::protect::PAYOUT;
use crate::venues::{lending, trading};

/// How many slots after `finish_withdrawal` first misses the payout it may clear the record
/// without it: about a minute.
pub const PAYOUT_WINDOW_SLOTS: u64 = 150;

/// The accounts, in order, each once ([`merge`]): the caller and the account; the lending
/// venue's accounts ([`LENDING`]); its accounts of a repayment ([`DEBT`]); Phoenix's accounts
/// that unwrap the payout, the payout account among them ([`PAYOUT`]); Phoenix's withdraw
/// queue; the event accounts.
pub const ACCOUNTS: [AccountSpec; 33] = merge(&[
    &[CALLER, ACCOUNT],
    &LENDING,
    &DEBT,
    &PAYOUT,
    &[WITHDRAW_QUEUE_ACCOUNT],
    &EVENTS,
]);

const LEN: usize = framed(&ACCOUNTS);
const TOKEN_ACCOUNTS: [Option<usize>; 1] = [place_of(&ACCOUNTS, USDC_ACCOUNT.name)];
const LENDING_AT: usize = in_a_row(&ACCOUNTS, &LENDING);
const REPAY: [usize; DEBT.len()] = places(&ACCOUNTS, &DEBT);
const UNWRAP: [usize; PAYOUT.len()] = places(&ACCOUNTS, &PAYOUT);
const QUEUE: usize = in_a_row(&ACCOUNTS, &[WITHDRAW_QUEUE_ACCOUNT]);

/// Runs the instruction.
///
/// # Errors
/// - [`BallastError::InvalidInstructionData`] if there are arguments;
/// - an error of [`Frame::new`], of either venue, or of the venues' accounts;
/// - an error of [`guard::check`];
/// - [`BallastError::NoPendingWithdrawal`] without a withdrawal of the autopilot's;
/// - [`BallastError::WithdrawalNotPaid`] while the queue holds a request of the trader's;
/// - an error of the unwrap or of the repayment;
/// - [`BallastError::PayoutNotFound`] if the payout account does not hold the payout and the
///   window since it was first missed has not passed.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    no_arguments(args)?;
    let frame = Frame::new(Tag::FinishWithdrawal, accounts, LEN, &TOKEN_ACCOUNTS, env)?;
    let repay_accounts = checked::gather(accounts, &REPAY)?;
    let unwrap_accounts = checked::gather(accounts, &UNWRAP)?;
    let queue = accounts.get(QUEUE).ok_or(BallastError::WrongAccountCount)?;
    // Copied out, so that no borrow of the account is held while the venues run.
    let (record, lending_venue, trading_venue, queued) = {
        let state = frame.read()?;
        let trading_venue = trading::Venue::of(&state)?;
        (
            state.withdrawal.get(),
            lending::Venue::of(&state)?,
            trading_venue,
            trading_venue.queued(&state, queue)?,
        )
    };
    let lending = lending_venue.session(autopilot::group(accounts, LENDING_AT, LENDING.len())?)?;
    let repayment = lending.repayment(frame.account(), &repay_accounts)?;
    let payout = trading_venue.payout(frame.account(), &unwrap_accounts)?;
    guard::check(lending.instructions_sysvar(), Tag::FinishWithdrawal)?;

    let record = record.ok_or(BallastError::NoPendingWithdrawal)?;
    if queued.any() {
        return Err(BallastError::WithdrawalNotPaid.into());
    }
    let now = env.now()?;
    let (unwrapped, repaid) = if payout.held()? >= record.amount {
        let unwrapped = payout.unwrap(record.amount)?;
        (
            unwrapped,
            repayment.repay_if_owed(unwrapped.min(record.amount))?,
        )
    } else {
        match record.unpaid_since {
            None => {
                frame.write()?.withdrawal = PendingWithdrawal::of(&AutopilotWithdrawal {
                    unpaid_since: Some(now.slot),
                    ..record
                });
                let clearable_from = now.slot.saturating_add(PAYOUT_WINDOW_SLOTS);
                return frame.emit(
                    |seq| {
                        WithdrawalUnpaid::new(
                            frame.key(),
                            seq,
                            now,
                            frame.caller(),
                            record.remedy,
                            [record.amount, clearable_from],
                        )
                    },
                    env,
                );
            }
            Some(since) if now.slot.saturating_sub(since) >= PAYOUT_WINDOW_SLOTS => (0, 0),
            Some(_) => return Err(BallastError::PayoutNotFound.into()),
        }
    };
    frame.write()?.withdrawal = PendingWithdrawal::NONE;
    frame.emit(
        |seq| {
            WithdrawalFinished::new(
                frame.key(),
                seq,
                now,
                frame.caller(),
                record.remedy,
                [record.amount, unwrapped, repaid],
            )
        },
        env,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::venues::phoenix::protect::PAYOUT_ACCOUNT;

    #[test]
    fn the_unwrap_pays_into_the_account_the_repayment_takes_from() {
        let usdc_account = place_of(&ACCOUNTS, USDC_ACCOUNT.name);
        assert_eq!(TOKEN_ACCOUNTS, [usdc_account]);
        assert!(REPAY.iter().any(|place| Some(*place) == usdc_account));
        assert!(UNWRAP.iter().any(|place| Some(*place) == usdc_account));
        // It is described as the associated token account the frame checks.
        assert!(ACCOUNTS.contains(&USDC_ACCOUNT));
    }

    #[test]
    fn the_payout_account_is_the_callers_choice() {
        let payout = place_of(&ACCOUNTS, PAYOUT_ACCOUNT.name).unwrap();
        assert_eq!(ACCOUNTS[payout], PAYOUT_ACCOUNT);
        assert!(UNWRAP.contains(&payout));
        // No other token account of the wrapped USDC: not the associated one the remedies
        // withdraw into.
        assert_eq!(
            place_of(&ACCOUNTS, autopilot::PHOENIX_USDC_ACCOUNT.name),
            None
        );
        assert!(!TOKEN_ACCOUNTS.contains(&Some(payout)));
    }

    #[test]
    fn the_queue_is_only_read() {
        assert_eq!(ACCOUNTS[QUEUE], WITHDRAW_QUEUE_ACCOUNT);
        assert!(!ACCOUNTS[QUEUE].writable);
    }

    #[test]
    fn the_frame_finds_its_accounts() {
        assert_eq!(LEN, ACCOUNTS.len());
        assert_eq!(ACCOUNTS.first(), Some(&CALLER));
        assert_eq!(ACCOUNTS.last(), EVENTS.last());
        assert_eq!(LENDING_AT, 2);
    }
}
