//! `borrow`, owner only: borrow `amount` of the debt token (USDC) from the lending venue into
//! the account's token account (ADR 0008).
//!
//! On Kamino: both reserves and the obligation are refreshed, klend lends to the account's
//! token account, the PDA signing, and the debt reserve and the obligation are refreshed
//! again. A borrow adds risk, so the lending envelope is checked on the obligation as it is
//! then, with prices that passed every check: the debt within the borrow cap and not above the
//! trigger. klend refuses a borrow beyond its own limit as well; the tighter of the two binds.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::owner::AmountArgs`], in base units of the debt
//! token.
//!
//! Emits [`crate::events::FundsMoved`] with [`crate::events::FundsOperation::Borrow`]: the debt
//! token's mint, what reached the account's token account, and the lending health read for the
//! check.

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
    lending::process::<{ ACCOUNTS.len() }>(accounts, args, env, Operation::Borrow)
}
