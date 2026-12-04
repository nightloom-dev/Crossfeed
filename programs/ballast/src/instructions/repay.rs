//! `repay`, owner only: pay `amount` of the debt back to the lending venue from the account's
//! token account of the debt token (ADR 0008). `u64::MAX` repays all of it.
//!
//! On Kamino: both reserves and the obligation are refreshed, then klend takes the tokens from
//! the account's token account, the PDA signing. A repayment only takes risk away, so nothing
//! is checked after it, whatever the account's health, and klend checks no price for it: an
//! owner can repay through an oracle outage.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::owner::AmountArgs`], in base units of the debt
//! token, or `u64::MAX` for all of the debt.
//!
//! Emits [`crate::events::FundsMoved`] with [`crate::events::FundsOperation::Repay`]: the debt
//! token's mint and what left the account's token account. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::lending;
use crate::env::Env;
use crate::instruction::AccountSpec;
use crate::venues::lending::Operation;

/// The accounts, in order: the owner; the account; Kamino's `Programs`, `Refresh` and `Debt`;
/// the event accounts ([`lending::DEBT_ACCOUNTS`]).
pub const ACCOUNTS: [AccountSpec; 27] = lending::DEBT_ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// See [`lending::process`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    lending::process::<{ ACCOUNTS.len() }>(accounts, args, env, Operation::Repay)
}
