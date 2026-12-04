//! `deposit_collateral`, owner only: move `amount` of the collateral token (JLP) from the
//! account's token account to the lending venue, as collateral (ADR 0008).
//!
//! On Kamino: both reserves and the obligation are refreshed, then klend takes the tokens from
//! the account's token account, the PDA signing. A deposit only takes risk away, so nothing is
//! checked after it, whatever the account's health.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::owner::AmountArgs`], in base units of the
//! collateral token.
//!
//! Emits [`crate::events::FundsMoved`] with
//! [`crate::events::FundsOperation::DepositCollateral`]: the collateral token's mint and what
//! left the account's token account. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::lending;
use crate::env::Env;
use crate::instruction::AccountSpec;
use crate::venues::lending::Operation;

/// The accounts, in order: the owner; the account; Kamino's `Programs`, `Refresh` and
/// `Collateral`; the event accounts ([`lending::COLLATERAL_ACCOUNTS`]).
pub const ACCOUNTS: [AccountSpec; 28] = lending::COLLATERAL_ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// See [`lending::process`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    lending::process::<{ ACCOUNTS.len() }>(accounts, args, env, Operation::DepositCollateral)
}
