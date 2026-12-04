//! `reduce_position`, owner only: a reduce-only order on one market of the trading venue
//! (ADR 0008).
//!
//! As [`crate::instructions::place_order`], immediate or cancel with a price limit, but
//! reduce-only: the venue refuses it if it would add to the position or open one. Send the
//! side that reduces it: a sell for a long, a buy for a short. A reduction only takes risk
//! away, so nothing is checked after it, whatever the account's health.
//!
//! On Phoenix: a reduce-only market order on a market the venue pinned, signed by the PDA.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::trading::OrderArgs`].
//!
//! Emits [`crate::events::OrderSent`] with [`crate::events::OrderAction::Reduced`]: the
//! market's asset and the order's side, size and price limit. No health.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::trading::{self, OrderArgs};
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
        OrderArgs::read(args).map(OrderOperation::Reduce)
    })
}
