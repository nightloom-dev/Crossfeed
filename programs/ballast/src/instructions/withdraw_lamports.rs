//! `withdraw_lamports`, owner only: send the account's lamports above its rent-exempt minimum
//! to the owner (ADR 0008).
//!
//! They come from rent other accounts return to the account, as klend's does when it closes
//! the obligation after a withdrawal of everything, and from anyone who sends some. The
//! account keeps exactly its rent-exempt minimum, and stays open. The program owns it, so it
//! moves the lamports itself, with no call.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none.
//!
//! Emits [`crate::events::FundsMoved`] with
//! [`crate::events::FundsOperation::WithdrawLamports`]: no mint, all zero, and the lamports
//! sent. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::{ACCOUNT, EVENTS, Frame, WRITABLE_OWNER, no_arguments};
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{FundsMoved, FundsOperation, Health, Moved};
use crate::instruction::{AccountSpec, concat};

/// The accounts, in order: the owner, who receives the lamports; the account; the event
/// accounts.
pub const ACCOUNTS: [AccountSpec; 4] = concat(&[&[WRITABLE_OWNER, ACCOUNT], &EVENTS]);

/// Runs the instruction.
///
/// # Errors
/// - an account check of [`Frame::split`];
/// - an error of [`no_arguments`];
/// - the Rent sysvar could not be read;
/// - [`BallastError::ZeroAmount`] if the account holds nothing above its rent-exempt minimum.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    let (frame, _) = Frame::split::<{ ACCOUNTS.len() }>(accounts, &WRITABLE_OWNER)?;
    no_arguments(args)?;
    let now = env.now()?;
    let account = frame.account.info();
    let minimum = env.rent_exempt_minimum(account.data_len())?;
    let above = account.lamports().saturating_sub(minimum);
    if above == 0 {
        return Err(BallastError::ZeroAmount.into());
    }

    let owner = frame.owner.info();
    let received = owner
        .lamports()
        .checked_add(above)
        .ok_or(BallastError::MathOverflow)?;
    *account.try_borrow_mut_lamports()? = minimum;
    *owner.try_borrow_mut_lamports()? = received;

    let moved = Moved {
        operation: FundsOperation::WithdrawLamports,
        mint: [0; 32],
        amount: above,
        queued: false,
        health: Health::NONE,
    };
    frame.emit(now, env, |account, seq, now| {
        FundsMoved::new(account, seq, now, &moved)
    })
}
