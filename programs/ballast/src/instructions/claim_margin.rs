//! `claim_margin`, owner only: turn what the trading venue paid since a queued withdrawal into
//! the account's USDC (ADR 0008).
//!
//! On Phoenix: the crank pays a queued withdrawal in Phoenix's collateral token, into the
//! account's token account of it. Ember unwraps all the account holds of it into USDC, one for
//! one, the PDA signing. A claim changes nothing at the venue, so nothing is checked after it.
//! With none of Phoenix's collateral token in the account:
//! [`crate::error::BallastError::ZeroAmount`].
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none.
//!
//! Emits [`crate::events::FundsMoved`] with [`crate::events::FundsOperation::ClaimMargin`]: the
//! USDC mint and what reached the account's USDC token account. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::{owner, trading};
use crate::env::Env;
use crate::instruction::AccountSpec;
use crate::venues::trading::MarginOperation;

/// The accounts, in order: the owner; the account; Ember's accounts; the event accounts
/// ([`trading::CLAIM_ACCOUNTS`]).
pub const ACCOUNTS: [AccountSpec; 12] = trading::CLAIM_ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// See [`trading::margin`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    trading::margin::<{ ACCOUNTS.len() }>(accounts, args, env, |args| {
        owner::no_arguments(args).map(|()| MarginOperation::Claim)
    })
}
