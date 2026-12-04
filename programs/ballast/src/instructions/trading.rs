//! What the owner's operations on the trading venue share (ADR 0008): `deposit_margin`,
//! `withdraw_margin` and `claim_margin`, which move margin, and `place_order`,
//! `reduce_position` and `cancel_orders`, which act on one market.
//!
//! Each takes the owner, signing; the account; the trading venue's accounts for the operation;
//! the event accounts; and its arguments. The venue layer runs the operation on the venue the
//! trading slot holds ([`crate::venues::trading`]). After an operation that can add risk, a
//! margin withdrawal or an order that may add to a position, the instruction checks the
//! trading envelope on the health the venue read after it ([`envelope::trading`]), in every
//! mode. One that only takes risk away checks nothing after: an owner can always deposit,
//! claim, reduce or cancel, even with the account outside the envelope.
//!
//! Not an instruction: the six instructions' handlers run here, and the arguments of an order
//! are read here ([`OrderArgs`]).

use bytemuck::{Pod, Zeroable};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::owner::{ACCOUNT, EVENTS, Frame, OWNER};
use crate::env::Env;
use crate::envelope;
use crate::error::BallastError;
use crate::events::{self, FundsMoved, FundsOperation, Health, Moved, OrderAction, OrderSent};
use crate::instruction::{AccountSpec, concat};
use crate::state::pod::PodU64;
use crate::venues::phoenix::accounts::{Ember, Market};
use crate::venues::phoenix::ops;
use crate::venues::trading::{MarginOperation, Order, OrderOperation, OrderSide, Venue};

/// The accounts of a margin deposit, in order: the owner; the account; Phoenix's accounts of
/// a deposit ([`ops::DEPOSIT_MARGIN`]); the event accounts.
pub const DEPOSIT_ACCOUNTS: [AccountSpec; 19] =
    concat(&[&[OWNER, ACCOUNT], &ops::DEPOSIT_MARGIN, &EVENTS]);

/// The accounts of a margin withdrawal, in order: the owner; the account; Phoenix's accounts
/// of a withdrawal ([`ops::WITHDRAW_MARGIN`]); the event accounts.
pub const WITHDRAW_ACCOUNTS: [AccountSpec; 22] =
    concat(&[&[OWNER, ACCOUNT], &ops::WITHDRAW_MARGIN, &EVENTS]);

/// The accounts of a claim, in order: the owner; the account; Ember's accounts
/// ([`Ember`]); the event accounts.
pub const CLAIM_ACCOUNTS: [AccountSpec; 12] =
    concat(&[&[OWNER, ACCOUNT], &Ember::ACCOUNTS, &EVENTS]);

/// The accounts of an order that may add to a position, in order: the owner; the account;
/// Phoenix's accounts of such an order ([`ops::PLACE_ORDER`]); the event accounts.
pub const PLACE_ACCOUNTS: [AccountSpec; 14] =
    concat(&[&[OWNER, ACCOUNT], &ops::PLACE_ORDER, &EVENTS]);

/// The accounts of a reduction or a cancellation, in order: the owner; the account; the
/// market's accounts ([`Market`]); the event accounts.
pub const MARKET_ACCOUNTS: [AccountSpec; 13] =
    concat(&[&[OWNER, ACCOUNT], &Market::ACCOUNTS, &EVENTS]);

/// Arguments of an order (ADR 0008).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
#[repr(C)]
pub struct OrderArgs {
    /// [`crate::venues::trading::OrderSide`]: 0 buy, 1 sell.
    pub side: u8,
    /// The size, in the market's base lots. Never zero.
    pub base_lots: PodU64,
    /// The worst price the order may fill at, in the market's ticks: the highest for a buy,
    /// the lowest for a sell. Never zero.
    pub price_limit: PodU64,
}

impl OrderArgs {
    /// Size of the arguments in bytes.
    pub const LEN: usize = size_of::<Self>();

    /// Reads the order from instruction data.
    ///
    /// # Errors
    /// - [`BallastError::InvalidInstructionData`] unless `bytes` is exactly [`Self::LEN`]
    ///   long, the side is 0 or 1, and the price limit is not zero;
    /// - [`BallastError::ZeroAmount`] if the size is zero: there is nothing to trade.
    pub fn read(bytes: &[u8]) -> Result<Order, BallastError> {
        let args: Self = bytemuck::try_pod_read_unaligned(bytes)
            .map_err(|_| BallastError::InvalidInstructionData)?;
        let side = match args.side {
            0 => OrderSide::Buy,
            1 => OrderSide::Sell,
            _ => return Err(BallastError::InvalidInstructionData),
        };
        let order = Order {
            side,
            base_lots: args.base_lots.get(),
            price_limit: args.price_limit.get(),
        };
        if order.base_lots == 0 {
            return Err(BallastError::ZeroAmount);
        }
        if order.price_limit == 0 {
            return Err(BallastError::InvalidInstructionData);
        }
        Ok(order)
    }
}

/// Runs the margin operation `operation` reads from `args`, with `accounts`, exactly `N` of
/// them.
///
/// # Errors
/// - an account check of [`Frame::split`];
/// - an error of `operation`: the arguments do not hold one;
/// - an error of [`Venue::of`]: the trading slot is empty or unreadable;
/// - [`BallastError::WithdrawalPending`] for a withdrawal while the autopilot's withdrawal is
///   pending: a new request would replace it (ADR 0009);
/// - the venue's: an account it refuses, its own refusal, or a health it cannot read;
/// - after a withdrawal, an error of [`envelope::trading`].
pub fn margin<const N: usize>(
    accounts: &[AccountInfo],
    args: &[u8],
    env: &impl Env,
    operation: impl FnOnce(&[u8]) -> Result<MarginOperation, BallastError>,
) -> ProgramResult {
    let (frame, venue_accounts) = Frame::split::<N>(accounts, &OWNER)?;
    let operation = operation(args)?;
    let now = env.now()?;
    // Copied out, so that no borrow of the account is held while the venue runs.
    let (venue, band, autopilot_withdrawing) = {
        let state = frame.account.read()?;
        (
            Venue::of(&state)?,
            state.settings.settings()?.trading,
            state.withdrawal.get().is_some(),
        )
    };
    if autopilot_withdrawing && matches!(operation, MarginOperation::Withdraw(_)) {
        return Err(BallastError::WithdrawalPending.into());
    }

    let outcome = venue.move_margin(operation, frame.account.info(), venue_accounts, env)?;

    if operation.adds_risk()
        && let Some(health) = &outcome.health
    {
        envelope::trading(health, &band)?;
    }
    let moved = Moved {
        operation: funds_operation(operation),
        mint: outcome.mint,
        amount: outcome.amount,
        queued: outcome.queued,
        health: outcome
            .health
            .as_ref()
            .map_or(Health::NONE, Health::trading),
    };
    frame.emit(now, env, |account, seq, now| {
        FundsMoved::new(account, seq, now, &moved)
    })
}

/// Runs the order operation `operation` reads from `args`, with `accounts`, exactly `N` of
/// them.
///
/// # Errors
/// - an account check of [`Frame::split`];
/// - an error of `operation`: the arguments do not hold one;
/// - an error of [`Venue::of`]: the trading slot is empty or unreadable;
/// - the venue's: an account it refuses, a market it does not pin, its own refusal, or a
///   health it cannot read;
/// - after an order that may add to a position, an error of [`envelope::trading`].
pub fn order<const N: usize>(
    accounts: &[AccountInfo],
    args: &[u8],
    env: &impl Env,
    operation: impl FnOnce(&[u8]) -> Result<OrderOperation, BallastError>,
) -> ProgramResult {
    let (frame, venue_accounts) = Frame::split::<N>(accounts, &OWNER)?;
    let operation = operation(args)?;
    let now = env.now()?;
    let (venue, band) = {
        let state = frame.account.read()?;
        (Venue::of(&state)?, state.settings.settings()?.trading)
    };

    let outcome = venue.send_order(operation, frame.account.info(), venue_accounts, env)?;

    if operation.adds_risk()
        && let Some(health) = &outcome.health
    {
        envelope::trading(health, &band)?;
    }
    let (action, order) = match operation {
        OrderOperation::Place(order) => (OrderAction::Placed, sent(order)),
        OrderOperation::Reduce(order) => (OrderAction::Reduced, sent(order)),
        OrderOperation::Cancel => (OrderAction::Cancelled, events::Order::NONE),
    };
    let health = outcome
        .health
        .as_ref()
        .map_or(Health::NONE, Health::trading);
    frame.emit(now, env, |account, seq, now| {
        OrderSent::new(account, seq, now, action, outcome.asset_id, order, health)
    })
}

/// How a [`FundsMoved`] event names `operation`.
const fn funds_operation(operation: MarginOperation) -> FundsOperation {
    match operation {
        MarginOperation::Deposit(_) => FundsOperation::DepositMargin,
        MarginOperation::Withdraw(_) => FundsOperation::WithdrawMargin,
        MarginOperation::Claim => FundsOperation::ClaimMargin,
    }
}

/// How an [`OrderSent`] event records `order`.
pub(super) const fn sent(order: Order) -> events::Order {
    events::Order {
        side: order.side as u8,
        base_lots: order.base_lots,
        price_limit: order.price_limit,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(side: u8, base_lots: u64, price_limit: u64) -> Vec<u8> {
        [
            &[side][..],
            &base_lots.to_le_bytes(),
            &price_limit.to_le_bytes(),
        ]
        .concat()
    }

    #[test]
    fn an_order_is_the_side_then_two_amounts_little_endian() {
        assert_eq!(OrderArgs::LEN, 17);
        assert_eq!(
            OrderArgs::read(&args(0, 0x0102, 0x0304)),
            Ok(Order {
                side: OrderSide::Buy,
                base_lots: 0x0102,
                price_limit: 0x0304,
            })
        );
        assert_eq!(
            OrderArgs::read(&args(1, u64::MAX, u64::MAX)),
            Ok(Order {
                side: OrderSide::Sell,
                base_lots: u64::MAX,
                price_limit: u64::MAX,
            })
        );
    }

    #[test]
    fn an_order_of_another_length_or_side_is_refused() {
        let good = args(0, 1, 1);
        for len in [0, 16, 18] {
            let mut bytes = good.clone();
            bytes.resize(len, 0);
            assert_eq!(
                OrderArgs::read(&bytes),
                Err(BallastError::InvalidInstructionData),
                "{len} bytes"
            );
        }
        for side in [2, u8::MAX] {
            assert_eq!(
                OrderArgs::read(&args(side, 1, 1)),
                Err(BallastError::InvalidInstructionData),
                "side {side}"
            );
        }
    }

    #[test]
    fn an_order_of_nothing_or_without_a_price_is_refused() {
        assert_eq!(
            OrderArgs::read(&args(0, 0, 1)),
            Err(BallastError::ZeroAmount)
        );
        assert_eq!(
            OrderArgs::read(&args(1, 1, 0)),
            Err(BallastError::InvalidInstructionData)
        );
    }

    #[test]
    fn events_name_the_operations_as_they_are() {
        assert_eq!(
            funds_operation(MarginOperation::Deposit(1)),
            FundsOperation::DepositMargin
        );
        assert_eq!(
            funds_operation(MarginOperation::Withdraw(1)),
            FundsOperation::WithdrawMargin
        );
        assert_eq!(
            funds_operation(MarginOperation::Claim),
            FundsOperation::ClaimMargin
        );
        let order = Order {
            side: OrderSide::Sell,
            base_lots: 3,
            price_limit: 5,
        };
        assert_eq!(
            sent(order),
            events::Order {
                side: 1,
                base_lots: 3,
                price_limit: 5,
            }
        );
    }
}
