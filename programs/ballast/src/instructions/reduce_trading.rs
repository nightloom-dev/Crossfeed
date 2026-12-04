//! `reduce_trading`, anyone, when the autopilot's rule says so: close a share of every position
//! on the trading venue with reduce-only orders (ADR 0009).
//!
//! The rule is the precondition, run on what the instruction reads ([`autopilot`]): the
//! instruction refuses unless its action is `ReduceTrading`, and takes the fraction from it.
//! While a withdrawal is pending it refuses, unless the trading venue is below its minimum:
//! above it, the rule reduces the hedge only to free margin for lending, and that margin
//! cannot leave the venue before the pending request is paid.
//!
//! It then:
//! 1. sends, on each pinned market with a position, a reduce-only order for the fraction of
//!    the position the decision read, rounded up, limited by the venue's index price worsened
//!    by the settings' maximum slippage ([`crate::venues::trading::Session::reduce`]). The
//!    index price must be fresh, and every limit is set before the first order is sent;
//! 2. reads the trading venue again, as the decision read it: no position may be larger than
//!    before or on the other side ([`BallastError::PositionGrew`]), and equity over
//!    maintenance margin must have risen ([`BallastError::NotHealthier`]). A book that fills
//!    nothing within the limits leaves the health as it was, and the instruction fails.
//!
//! It takes every pinned market's order book and splines, in the configuration's order, so
//! that a caller cannot choose which hedge to cut.
//!
//! On-chain the transaction holds more accounts than fit in it by address: a keeper sends it
//! with an address lookup table.
//!
//! Accounts: [`ACCOUNTS`]. Arguments: none, checked before anything is read.
//!
//! Emits [`crate::events::OrderSent`], reduced, for each order it sent, then
//! [`crate::events::Protected`]: the fraction, and no amount.

use ballast_math::{Action, Portfolio};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::autopilot::{self, ACCOUNT, Autopilot, CALLER, Done, EVENTS, LENDING, Layout, TRADING};
use super::owner::no_arguments;
use super::trading::sent;
use crate::checked;
use crate::env::Env;
use crate::error::BallastError;
use crate::events::{Health, OrderAction, OrderSent};
use crate::instruction::{AccountSpec, Tag, merge, places};
use crate::venues::phoenix::accounts::Markets;
use crate::venues::trading::Reduction;

/// The accounts, in order, each once ([`merge`]): the caller and the account; the lending
/// venue's accounts for the decision ([`LENDING`]); the trading venue's accounts for the
/// decision ([`TRADING`]); its accounts of an order on every pinned market ([`MARKETS`]); the
/// event accounts.
pub const ACCOUNTS: [AccountSpec; 35] =
    merge(&[&[CALLER, ACCOUNT], &LENDING, &TRADING, &MARKETS, &EVENTS]);

/// Phoenix's accounts of an order on every pinned market ([`Markets`]).
pub const MARKETS: [AccountSpec; Markets::LEN] = Markets::ACCOUNTS;

const LAYOUT: Layout = Layout::of(&ACCOUNTS);
const REDUCE: [usize; MARKETS.len()] = places(&ACCOUNTS, &MARKETS);

/// Runs the instruction.
///
/// # Errors
/// - [`BallastError::InvalidInstructionData`] if there are arguments;
/// - an error of [`Autopilot::begin`]: an account it refuses, the composition guard, the mode,
///   or a health it cannot read;
/// - [`BallastError::NotTriggered`] or [`BallastError::OtherRemedy`] unless the rule's action
///   is a reduction ([`autopilot::refusal`]);
/// - [`BallastError::WithdrawalPending`] if a withdrawal is pending and the trading venue is
///   not below its minimum;
/// - an error of the reduction: an account it refuses, an index price missing or stale, the
///   venue's refusal;
/// - [`BallastError::PositionGrew`] if a position is larger after, or on the other side;
/// - [`BallastError::NotHealthier`] if the trading venue is not healthier after.
pub fn process(accounts: &[AccountInfo], args: &[u8], env: &impl Env) -> ProgramResult {
    no_arguments(args)?;
    let autopilot = Autopilot::begin(Tag::ReduceTrading, accounts, &LAYOUT, env)?;
    let Action::ReduceTrading { fraction } = autopilot.action else {
        return Err(autopilot::refusal(&autopilot.action).into());
    };
    if !autopilot
        .before
        .trading
        .is_below(autopilot.settings.trading.min)
    {
        autopilot.require_no_withdrawal()?;
    }
    let reduce_accounts = checked::gather(accounts, &REDUCE)?;

    let reduction = Reduction {
        positions: autopilot.positions,
        fraction,
        max_slippage: autopilot.settings.max_slippage,
        slot: autopilot.now.slot,
    };
    let orders =
        autopilot
            .trading
            .reduce(autopilot.account(), &reduce_accounts, &reduction, env)?;

    let after = autopilot.trading.read(env)?;
    if autopilot.positions.grew(&after.positions) {
        return Err(BallastError::PositionGrew.into());
    }
    if !autopilot::trading_rose(&autopilot.before.trading, &after.health) {
        return Err(BallastError::NotHealthier.into());
    }
    for order in orders.iter().flatten() {
        autopilot.frame.emit(
            |seq| {
                OrderSent::new(
                    autopilot.frame.key(),
                    seq,
                    autopilot.now,
                    OrderAction::Reduced,
                    order.asset_id,
                    sent(order.order),
                    Health::NONE,
                )
            },
            env,
        )?;
    }
    autopilot.emit(
        &Done {
            amount: 0,
            fraction_bps: fraction.get(),
            queued: false,
            after: Portfolio {
                lending: autopilot.before.lending,
                trading: after.health,
            },
        },
        env,
    )
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "places in a list of a few dozen accounts"
)]
mod tests {
    use super::*;

    #[test]
    fn every_pinned_market_is_taken_after_the_decisions_accounts() {
        assert_eq!(LAYOUT, Layout::of(&ACCOUNTS));
        assert_eq!(ACCOUNTS.first(), Some(&CALLER));
        assert_eq!(ACCOUNTS.last(), EVENTS.last());
        // The markets' order books and splines come in the configuration's order, in a row,
        // after everything the decision reads, and before the event accounts.
        let books: Vec<&str> = REDUCE
            .iter()
            .skip(MARKETS.len() - 6)
            .map(|&place| ACCOUNTS[place].name)
            .collect();
        assert_eq!(
            books,
            [
                "orderbook_0",
                "splines_0",
                "orderbook_1",
                "splines_1",
                "orderbook_2",
                "splines_2"
            ]
        );
        let first_book = REDUCE[MARKETS.len() - 6];
        assert_eq!(first_book, ACCOUNTS.len() - EVENTS.len() - 6);
        for spec in &ACCOUNTS[first_book..first_book + 6] {
            assert!(spec.writable, "{}", spec.name);
        }
    }

    #[test]
    fn the_views_and_the_markets_share_the_exchanges_accounts() {
        // The views read the accounts an order changes: each is listed once, writable.
        for name in [
            "eternal",
            "global_config",
            "perp_asset_map",
            "global_trader_index",
            "active_trader_buffer",
            "trader_account",
        ] {
            let count = ACCOUNTS.iter().filter(|spec| spec.name == name).count();
            assert_eq!(count, 1, "{name}");
        }
        for name in [
            "global_config",
            "perp_asset_map",
            "global_trader_index",
            "active_trader_buffer",
            "trader_account",
        ] {
            let place = crate::instruction::place_of(&ACCOUNTS, name).unwrap();
            assert!(ACCOUNTS[place].writable, "{name}");
        }
    }
}
