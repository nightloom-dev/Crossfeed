//! What the owner's operations on the lending venue share (ADR 0008): `deposit_collateral`,
//! `withdraw_collateral`, `borrow` and `repay`.
//!
//! Each takes the owner, signing; the account; the lending venue's accounts for the operation;
//! the event accounts; and an amount ([`AmountArgs`]). The venue layer runs the operation on
//! the venue the lending slot holds ([`crate::venues::lending`]). After an operation that can
//! add risk, the instruction checks the lending envelope on the health the venue read after
//! it ([`envelope::lending`]), in every mode. One that only takes risk away checks nothing
//! after: an owner can always deposit or repay, even with the account outside the envelope.
//!
//! Not an instruction: the four instructions' handlers run here.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::{ACCOUNT, AmountArgs, EVENTS, Frame, OWNER};
use crate::env::Env;
use crate::envelope;
use crate::events::{FundsMoved, FundsOperation, Health, Moved};
use crate::instruction::{AccountSpec, concat};
use crate::venues::kamino::accounts::{Collateral, Debt, Programs, Refresh};
use crate::venues::lending::{Operation, Venue};

/// The accounts of a deposit or a withdrawal of collateral, in order: the owner; the account;
/// Kamino's [`Programs`], [`Refresh`] and [`Collateral`]; the event accounts.
pub const COLLATERAL_ACCOUNTS: [AccountSpec; 28] = concat(&[
    &[OWNER, ACCOUNT],
    &Programs::ACCOUNTS,
    &Refresh::ACCOUNTS,
    &Collateral::ACCOUNTS,
    &EVENTS,
]);

/// The accounts of a borrow or a repayment, in order: the owner; the account; Kamino's
/// [`Programs`], [`Refresh`] and [`Debt`]; the event accounts.
pub const DEBT_ACCOUNTS: [AccountSpec; 27] = concat(&[
    &[OWNER, ACCOUNT],
    &Programs::ACCOUNTS,
    &Refresh::ACCOUNTS,
    &Debt::ACCOUNTS,
    &EVENTS,
]);

/// Runs `operation` with `accounts`, exactly `N` of them, and `args`, an [`AmountArgs`].
///
/// # Errors
/// - an account check of [`Frame::split`];
/// - an error of [`AmountArgs::read`];
/// - an error of [`Venue::of`]: the lending slot is empty or unreadable;
/// - the venue's: an account it refuses, its own refusal, or health that is not fresh;
/// - after an operation that can add risk, an error of [`envelope::lending`].
pub fn process<const N: usize>(
    accounts: &[AccountInfo],
    args: &[u8],
    env: &impl Env,
    operation: Operation,
) -> ProgramResult {
    let (frame, venue_accounts) = Frame::split::<N>(accounts, &OWNER)?;
    let amount = AmountArgs::read(args)?;
    let now = env.now()?;
    // Copied out, so that no borrow of the account is held while the venue runs.
    let (venue, band) = {
        let state = frame.account.read()?;
        (Venue::of(&state)?, state.settings.settings()?.lending)
    };

    let outcome = venue.operate(
        operation,
        frame.account.info(),
        venue_accounts,
        amount,
        now.slot,
    )?;

    if operation.adds_risk()
        && let Some(health) = &outcome.health
    {
        envelope::lending(health, &band)?;
    }
    let moved = Moved {
        operation: funds_operation(operation),
        mint: outcome.mint,
        amount: outcome.amount,
        queued: false,
        health: outcome
            .health
            .as_ref()
            .map_or(Health::NONE, Health::lending),
    };
    frame.emit(now, env, |account, seq, now| {
        FundsMoved::new(account, seq, now, &moved)
    })
}

/// How a [`FundsMoved`] event names `operation`.
const fn funds_operation(operation: Operation) -> FundsOperation {
    match operation {
        Operation::DepositCollateral => FundsOperation::DepositCollateral,
        Operation::WithdrawCollateral => FundsOperation::WithdrawCollateral,
        Operation::Borrow => FundsOperation::Borrow,
        Operation::Repay => FundsOperation::Repay,
    }
}
