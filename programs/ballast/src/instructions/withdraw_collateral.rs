//! `withdraw_collateral`, owner only: move collateral from the lending venue back to the
//! account's token account (ADR 0008).
//!
//! The amount is in the reserve's collateral units, as klend counts deposits: the client
//! converts from the token at the reserve's rate. `u64::MAX` withdraws everything; klend then
//! closes the obligation if it has no debt, and [`crate::instructions::open_kamino`] opens the
//! venue again.
//!
//! On Kamino: both reserves and the obligation are refreshed, klend redeems the collateral to
//! the account's token account, the PDA signing, and the collateral reserve and the obligation
//! are refreshed again. A withdrawal can add risk, so the lending envelope is checked on the
//! obligation as it is then: the debt within the borrow cap and not above the trigger. With
//! debt, the obligation is read only with prices that passed every check, as klend requires;
//! without debt, the envelope holds at any price, so none is required. A closed obligation
//! holds nothing at risk and passes.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::owner::AmountArgs`], in the reserve's collateral
//! units, or `u64::MAX` for all.
//!
//! Emits [`crate::events::FundsMoved`] with
//! [`crate::events::FundsOperation::WithdrawCollateral`]: the collateral token's mint, what
//! reached the account's token account, and the lending health read for the check; no health
//! if klend closed the obligation.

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
    lending::process::<{ ACCOUNTS.len() }>(accounts, args, env, Operation::WithdrawCollateral)
}
