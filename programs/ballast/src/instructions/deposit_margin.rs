//! `deposit_margin`, owner only: move `amount` of the account's USDC to the trading venue, as
//! margin (ADR 0008).
//!
//! On Phoenix: Ember wraps the USDC into Phoenix's collateral token, one for one, and Phoenix
//! takes it into the trader account, the PDA signing both. A deposit only takes risk away, so
//! nothing is checked after it, whatever the account's health.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::owner::AmountArgs`], in base units of USDC.
//!
//! Emits [`crate::events::FundsMoved`] with [`crate::events::FundsOperation::DepositMargin`]:
//! the USDC mint and what left the account's USDC token account. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::AmountArgs;
use super::trading;
use crate::env::Env;
use crate::instruction::AccountSpec;
use crate::venues::trading::MarginOperation;

/// The accounts, in order: the owner; the account; Ember's and Phoenix's accounts of a
/// deposit, each once; the event accounts ([`trading::DEPOSIT_ACCOUNTS`]).
pub const ACCOUNTS: [AccountSpec; 19] = trading::DEPOSIT_ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// See [`trading::margin`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    trading::margin::<{ ACCOUNTS.len() }>(accounts, args, env, |args| {
        AmountArgs::read(args).map(MarginOperation::Deposit)
    })
}
