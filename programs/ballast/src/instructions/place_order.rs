//! `place_order`, owner only: an order on one market of the trading venue that may open a
//! position or add to one (ADR 0008).
//!
//! The order is immediate or cancel: up to its size on its side, filled at prices no worse than
//! its price limit, the rest cancelled. It has no minimum fill, so a thin book fills what it can
//! and the instruction succeeds, even when nothing fills. Resting limit orders are a later
//! instruction (plan 9.2).
//!
//! On Phoenix: a market order on a market the venue pinned, signed by the PDA; a resting order
//! of the account that it would match is cancelled. Phoenix refuses an order its initial
//! margin does not cover. An order can add risk, so the trading envelope is checked after it on
//! the trader's health as Hawkeye reports it: equity over maintenance margin not below the
//! band's minimum. A withdrawal that an earlier instruction left queued is not counted: until
//! Phoenix pays it, Hawkeye reports its collateral as the account's.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: [`super::trading::OrderArgs`].
//!
//! Emits [`crate::events::OrderSent`] with [`crate::events::OrderAction::Placed`]: the
//! market's asset, the order's side, size and price limit, and the trading health read for the
//! check.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::trading::{self, OrderArgs};
use crate::env::Env;
use crate::instruction::AccountSpec;
use crate::venues::trading::OrderOperation;

/// The accounts, in order: the owner; the account; the market's and Hawkeye's accounts, each
/// once; the event accounts ([`trading::PLACE_ACCOUNTS`]).
pub const ACCOUNTS: [AccountSpec; 14] = trading::PLACE_ACCOUNTS;

/// Runs the instruction.
///
/// # Errors
/// See [`trading::order`].
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    trading::order::<{ ACCOUNTS.len() }>(accounts, args, env, |args| {
        OrderArgs::read(args).map(OrderOperation::Place)
    })
}
