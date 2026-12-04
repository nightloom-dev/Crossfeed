//! `cancel_orders`, owner only: cancel the account's resting orders on one market of the
//! trading venue (ADR 0008).
//!
//! On Phoenix: `CancelAll` on a market the venue pinned, signed by the PDA. A cancellation
//! only takes risk away, so nothing is checked after it.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none.
//!
//! Emits [`crate::events::OrderSent`] with [`crate::events::OrderAction::Cancelled`]: the
//! market's asset; no side, size or price limit. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::{owner, trading};
use crate::env::Env;
use crate::instruction::AccountSpec;
use crate::venues::trading::OrderOperation;

/// The accounts, in order: the owner; the account; the market's accounts; the event accounts
/// ([`trading::MARKET_ACCOUNTS`]).
pub const ACCOUNTS: [AccountSpec; 13] = trading::MARKET_ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// See [`trading::order`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    trading::order::<{ ACCOUNTS.len() }>(accounts, args, env, |args| {
        owner::no_arguments(args).map(|()| OrderOperation::Cancel)
    })
}
