//! The trading role (ADR 0006): what the core asks of the trading venue, whichever venue the
//! account's trading slot holds.
//!
//! The core names an operation and passes the venue's accounts for it; this layer reads the
//! slot's kind and calls that venue's adapter. Phoenix is the only trading venue, so each match
//! has one arm. A second trading venue adds an arm here and an account list to each trading
//! instruction (ADR 0008); the core does not change.
//!
//! The operations come in two kinds, as their events do: margin moves USDC between the account
//! and the venue ([`MarginOperation`]), and an order acts on one market ([`OrderOperation`]).
//!
//! The role is plain functions and types, not a `TradingVenue` trait, as the lending role is
//! ([`super::lending`]).
//!
//! An autopilot instruction reads the venue through a [`Session`] (ADR 0009): its health for
//! the decision, with what the venue holds in its queue of withdrawals counted as paid, and the
//! account's positions ([`Session::read`]). It withdraws margin through it to repay lending
//! debt ([`Session::withdraw`]), and reduces every position through it
//! ([`Session::reduce`]). `finish_withdrawal` reads the queue ([`Venue::queued`]) and turns
//! the payout back into USDC ([`Payout`]).

use ballast_math::{Bps, TradingHealth};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use super::phoenix::{self, MAX_MARKETS, PhoenixConfig};
use crate::env::Env;
use crate::error::BallastError;
use crate::state::{BallastAccount, VenueKind};

/// A margin operation: USDC between the account and the trading venue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MarginOperation {
    /// This many base units of the account's USDC go to the venue, as margin.
    Deposit(u64),
    /// This many base units of margin come back to the account's USDC, at once or, if the
    /// venue queues the withdrawal, once it pays.
    Withdraw(u64),
    /// What the venue paid since a queued withdrawal comes back to the account's USDC.
    Claim,
}

impl MarginOperation {
    /// Whether the operation can add risk. The venue then reads its health after the
    /// operation, and the instruction checks the trading envelope on it (ADR 0008). A deposit
    /// only takes risk away, and a claim changes nothing at the venue.
    #[must_use]
    pub const fn adds_risk(self) -> bool {
        matches!(self, Self::Withdraw(_))
    }
}

/// What a margin operation did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MarginOutcome {
    /// The mint of the token that moved through the account: USDC.
    pub mint: Pubkey,
    /// What moved, in base units of `mint`, as the balance of the account's token account
    /// changed; for a queued withdrawal, the amount requested.
    pub amount: u64,
    /// Whether the venue queued the withdrawal: nothing has moved yet, and a permissionless
    /// crank pays it later.
    pub queued: bool,
    /// The venue's health after a withdrawal, with a queued one counted as paid: the venue
    /// keeps the collateral until it pays. `None` after a deposit or a claim.
    pub health: Option<TradingHealth>,
}

/// The side of an order: the byte an order's arguments and an [`crate::events::OrderSent`]
/// event hold. The values are stable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum OrderSide {
    /// Buy: a long, or less of a short.
    Buy = 0,
    /// Sell: a short, or less of a long.
    Sell = 1,
}

/// An order on one market, immediate or cancel: up to `base_lots` on `side`, filled at prices
/// no worse than `price_limit`, the rest cancelled (ADR 0008).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Order {
    /// The side.
    pub side: OrderSide,
    /// The size, in the market's base lots. Never zero.
    pub base_lots: u64,
    /// The worst price the order may fill at, in the market's ticks: the highest for a buy,
    /// the lowest for a sell. Never zero.
    pub price_limit: u64,
}

/// An operation on one market of the trading venue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrderOperation {
    /// An order that may open a position or add to one.
    Place(Order),
    /// A reduce-only order: the venue refuses it if it would add to the position.
    Reduce(Order),
    /// The account's resting orders on the market are cancelled.
    Cancel,
}

impl OrderOperation {
    /// Whether the operation can add risk. The venue then reads its health after the
    /// operation, and the instruction checks the trading envelope on it (ADR 0008). A
    /// reduction or a cancellation only takes risk away.
    #[must_use]
    pub const fn adds_risk(self) -> bool {
        matches!(self, Self::Place(_))
    }
}

/// What an order operation did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrderOutcome {
    /// The market's asset, as the venue numbers it.
    pub asset_id: u32,
    /// The venue's health after an operation that can add risk. `None` after a reduction or
    /// a cancellation.
    pub health: Option<TradingHealth>,
}

/// What the trading venue holds in its queue of withdrawals for the account, whoever asked:
/// requested and not paid yet (ADR 0009).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct QueuedWithdrawals {
    /// How many requests: a venue that allows one per account has at most one.
    pub requests: u32,
    /// What they ask for together, in base units of USDC.
    pub amount: u64,
}

impl QueuedWithdrawals {
    /// Whether anything is queued.
    #[must_use]
    pub const fn any(&self) -> bool {
        self.requests > 0
    }
}

/// The account's position in each market the trading venue pins, in the market's base lots,
/// in the order of the venue's configuration: positive long, negative short, zero for none and
/// for a place without a market.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Positions(pub [i64; MAX_MARKETS]);

impl Positions {
    /// Whether a position grew from these to `after`: it is larger, or on the other side, or
    /// open where there was none (ADR 0009).
    #[must_use]
    pub fn grew(&self, after: &Self) -> bool {
        self.0.iter().zip(&after.0).any(|(&before, &after)| {
            after != 0
                && (after.signum() != before.signum()
                    || after.unsigned_abs() > before.unsigned_abs())
        })
    }
}

/// The trading venue as an autopilot instruction reads it (ADR 0009).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reading {
    /// Its health for a decision: what it holds in its queue of withdrawals for the account
    /// counts as paid, with whatever the venue charges for it, since the venue keeps the
    /// collateral until it pays.
    pub health: TradingHealth,
    /// What it holds in that queue, whoever asked.
    pub queued: QueuedWithdrawals,
    /// The account's positions.
    pub positions: Positions,
}

/// What an autopilot's reduction closes (ADR 0009).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reduction {
    /// The positions, as the decision read them.
    pub positions: Positions,
    /// The share of each to close.
    pub fraction: Bps,
    /// How far from the venue's index price an order may fill: the settings' maximum
    /// slippage.
    pub max_slippage: Bps,
    /// The slot the reduction runs in: the index price must be fresh in it.
    pub slot: u64,
}

/// An order an autopilot's reduction sent, reduce-only.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MarketOrder {
    /// The market's asset, as the venue numbers it.
    pub asset_id: u32,
    /// The order.
    pub order: Order,
}

/// What a margin withdrawal by an autopilot instruction did (ADR 0009).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Withdrawn {
    /// The venue paid at once: this many base units reached the account's USDC token account,
    /// as its balance changed.
    Paid(u64),
    /// The venue queued the request, and holds it as the account's one request for the
    /// amount asked: a permissionless crank pays it later.
    Queued,
}

/// The trading venue an account's trading slot holds.
///
/// Phoenix's adapter reads the venue's configuration from the account as it checks the trader
/// account, so the venue here carries none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Venue {
    /// Phoenix perpetuals.
    Phoenix,
}

impl Venue {
    /// The venue in the trading slot of `account`.
    ///
    /// # Errors
    /// - [`BallastError::VenueNotOpen`] if the slot is empty;
    /// - [`BallastError::WrongVenue`] if it holds a venue that does not trade;
    /// - [`BallastError::UnknownVenue`] or [`BallastError::UnsupportedVenueConfig`] if this
    ///   program cannot read it.
    pub fn of(account: &BallastAccount) -> Result<Self, BallastError> {
        match account.trading.kind()? {
            Some(VenueKind::Phoenix) => account.venue::<PhoenixConfig>().map(|_| Self::Phoenix),
            Some(VenueKind::Kamino) => Err(BallastError::WrongVenue),
            None => Err(BallastError::VenueNotOpen),
        }
    }

    /// Runs `operation` for the Ballast account `ballast`, with `accounts`, the venue's
    /// accounts of the operation in the order its adapter documents.
    ///
    /// # Errors
    /// The adapter's: an account it refuses, the venue's own refusal, or a health it cannot
    /// read.
    pub fn move_margin(
        self,
        operation: MarginOperation,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        env: &impl Env,
    ) -> Result<MarginOutcome, ProgramError> {
        match self {
            Self::Phoenix => phoenix::ops::move_margin(operation, ballast, accounts, env),
        }
    }

    /// Runs `operation` for the Ballast account `ballast` on the market `accounts` name: the
    /// venue's accounts of the operation, in the order its adapter documents.
    ///
    /// # Errors
    /// The adapter's: an account it refuses, a market the venue's configuration does not pin,
    /// the venue's own refusal, or a health it cannot read.
    pub fn send_order(
        self,
        operation: OrderOperation,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        env: &impl Env,
    ) -> Result<OrderOutcome, ProgramError> {
        match self {
            Self::Phoenix => phoenix::ops::send_order(operation, ballast, accounts, env),
        }
    }

    /// What the venue holds in its queue of withdrawals `queue` for the Ballast account whose
    /// state is `account`, whoever asked.
    ///
    /// # Errors
    /// The adapter's: a queue it refuses or cannot read.
    pub fn queued(
        self,
        account: &BallastAccount,
        queue: &AccountInfo,
    ) -> Result<QueuedWithdrawals, ProgramError> {
        match self {
            Self::Phoenix => {
                let queued = phoenix::protect::queued(account, queue)?;
                Ok(QueuedWithdrawals {
                    requests: queued.requests,
                    amount: queued.amount,
                })
            }
        }
    }

    /// The venue's accounts that turn the payout of a queued withdrawal back into the
    /// Ballast account `ballast`'s USDC, checked: Phoenix's [`phoenix::protect::PAYOUT`].
    ///
    /// # Errors
    /// The adapter's: an account it refuses.
    pub fn payout<'a>(
        self,
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Payout<'a>, ProgramError> {
        match self {
            Self::Phoenix => Ok(Payout::Phoenix(phoenix::protect::Payout::new(
                ballast, accounts,
            )?)),
        }
    }

    /// The venue's accounts an autopilot instruction reads, checked for the Ballast account
    /// `ballast`: Phoenix's [`phoenix::protect::ACCOUNTS`].
    ///
    /// # Errors
    /// The adapter's: an account it refuses.
    pub fn session<'a>(
        self,
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Session<'a>, ProgramError> {
        match self {
            Self::Phoenix => Ok(Session::Phoenix(phoenix::protect::Trading::new(
                ballast, accounts,
            )?)),
        }
    }
}

/// The trading venue as an autopilot instruction reads it (ADR 0009).
pub enum Session<'a> {
    /// Phoenix perpetuals.
    Phoenix(phoenix::protect::Trading<'a>),
}

/// The payout of a queued withdrawal, as `finish_withdrawal` holds it.
pub enum Payout<'a> {
    /// Phoenix's wrapped USDC, in the token account the caller named.
    Phoenix(phoenix::protect::Payout<'a>),
}

impl Payout<'_> {
    /// What the account the caller named holds of the payout's token, in its base units.
    ///
    /// # Errors
    /// The adapter's: a balance it cannot read.
    pub fn held(&self) -> Result<u64, ProgramError> {
        match self {
            Self::Phoenix(payout) => payout.held(),
        }
    }

    /// Turns `amount` of it into the account's USDC; returns what reached the account's USDC
    /// token account, as its balance changed.
    ///
    /// # Errors
    /// The adapter's: the venue's refusal, or a balance that moved the other way.
    pub fn unwrap(&self, amount: u64) -> Result<u64, ProgramError> {
        match self {
            Self::Phoenix(payout) => payout.unwrap(amount),
        }
    }
}

impl Session<'_> {
    /// Runs `operation` for the Ballast account `ballast` with `accounts`, the venue's
    /// accounts of the operation in the order its adapter documents, as
    /// [`Venue::move_margin`] does.
    ///
    /// # Errors
    /// The adapter's: an account it refuses, the venue's own refusal, or a health it cannot
    /// read.
    pub fn move_margin(
        &self,
        operation: MarginOperation,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        env: &impl Env,
    ) -> Result<MarginOutcome, ProgramError> {
        match self {
            Self::Phoenix(_) => Venue::Phoenix.move_margin(operation, ballast, accounts, env),
        }
    }

    /// Withdraws `amount` of margin for the Ballast account `ballast` with `accounts`, the
    /// venue's accounts of the withdrawal in the order its adapter documents
    /// ([`phoenix::protect::WITHDRAW`]): paid at once into the account's USDC, or queued.
    ///
    /// # Errors
    /// The adapter's: an account it refuses, the venue's own refusal, or a request it queued
    /// that its queue does not hold as asked.
    pub fn withdraw(
        &self,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        amount: u64,
    ) -> Result<Withdrawn, ProgramError> {
        match self {
            Self::Phoenix(trading) => trading.withdraw(ballast, accounts, amount),
        }
    }

    /// The venue as a decision reads it, in the instruction: its health, what it holds in its
    /// queue of withdrawals for the account, and the account's positions.
    ///
    /// # Errors
    /// The adapter's: a health, a queue or a position it cannot read.
    pub fn read(&self, env: &impl Env) -> Result<Reading, ProgramError> {
        match self {
            Self::Phoenix(trading) => {
                let reading = trading.read(env)?;
                Ok(Reading {
                    health: reading.health,
                    queued: QueuedWithdrawals {
                        requests: reading.queued.requests,
                        amount: reading.queued.amount,
                    },
                    positions: Positions(reading.positions),
                })
            }
        }
    }

    /// Closes `reduction.fraction` of every position of `reduction` for the Ballast account
    /// `ballast`, with `accounts`, the venue's accounts of a reduction in the order its adapter
    /// documents ([`phoenix::accounts::Markets`]): a reduce-only order on each market with a
    /// position, limited by the venue's index price worsened by the slippage. Returns the
    /// orders sent, at their markets' places.
    ///
    /// # Errors
    /// The adapter's: an account it refuses, an index price missing or stale, or the venue's
    /// own refusal.
    pub fn reduce(
        &self,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        reduction: &Reduction,
        env: &impl Env,
    ) -> Result<[Option<MarketOrder>; MAX_MARKETS], ProgramError> {
        match self {
            Self::Phoenix(trading) => trading.reduce(ballast, accounts, reduction, env),
        }
    }
}

#[cfg(test)]
mod tests {
    use bytemuck::Zeroable;

    use super::*;
    use crate::venues::kamino::KaminoConfig;
    use crate::venues::phoenix::PhoenixMarket;

    fn phoenix() -> PhoenixConfig {
        PhoenixConfig::new([7; 32], &[PhoenixMarket::new([5; 32], [6; 32], 0)]).unwrap()
    }

    #[test]
    fn only_withdrawals_and_placed_orders_add_risk() {
        assert!(!MarginOperation::Deposit(1).adds_risk());
        assert!(MarginOperation::Withdraw(1).adds_risk());
        assert!(!MarginOperation::Claim.adds_risk());
        let order = Order {
            side: OrderSide::Buy,
            base_lots: 1,
            price_limit: 1,
        };
        assert!(OrderOperation::Place(order).adds_risk());
        assert!(!OrderOperation::Reduce(order).adds_risk());
        assert!(!OrderOperation::Cancel.adds_risk());
    }

    /// Threat: T-19.
    #[test]
    fn a_position_grows_larger_on_the_other_side_or_from_nothing() {
        let before = Positions([100, -100, 0]);
        // Smaller, closed, or the same: none grew.
        assert!(!before.grew(&Positions([60, -60, 0])));
        assert!(!before.grew(&Positions([0, 0, 0])));
        assert!(!before.grew(&before));
        // Larger, on either side.
        assert!(before.grew(&Positions([101, -100, 0])));
        assert!(before.grew(&Positions([100, -101, 0])));
        // Through zero to the other side, however small.
        assert!(before.grew(&Positions([-1, -100, 0])));
        assert!(before.grew(&Positions([100, 1, 0])));
        // Open where there was none.
        assert!(before.grew(&Positions([100, -100, 1])));
        assert!(before.grew(&Positions([100, -100, -1])));
        // At the ends of the type.
        let shortest = Positions([i64::MIN, 0, 0]);
        assert!(!shortest.grew(&shortest));
        assert!(Positions([i64::MAX, 0, 0]).grew(&shortest));
    }

    #[test]
    fn the_venue_is_the_one_in_the_trading_slot() {
        let mut account = BallastAccount::zeroed();
        assert_eq!(Venue::of(&account), Err(BallastError::VenueNotOpen));
        // The lending venue goes to its own slot, and leaves the trading slot empty.
        account
            .open_venue(&KaminoConfig::new([1; 32], [2; 32], [3; 32], [4; 32]))
            .unwrap();
        assert_eq!(Venue::of(&account), Err(BallastError::VenueNotOpen));
        account.open_venue(&phoenix()).unwrap();
        assert_eq!(Venue::of(&account), Ok(Venue::Phoenix));
    }

    #[test]
    fn a_trading_slot_this_program_cannot_read_is_refused() {
        let mut account = BallastAccount::zeroed();
        account.open_venue(&phoenix()).unwrap();
        let mut unknown = account;
        unknown.trading.kind = 7;
        assert_eq!(Venue::of(&unknown), Err(BallastError::UnknownVenue));
        // A lending venue's kind in the trading slot: not something this program writes.
        let mut lending = account;
        lending.trading.kind = VenueKind::Kamino as u8;
        assert_eq!(Venue::of(&lending), Err(BallastError::WrongVenue));
        let mut newer = account;
        newer.trading.config_version = 2;
        assert_eq!(Venue::of(&newer), Err(BallastError::UnsupportedVenueConfig));
    }
}
