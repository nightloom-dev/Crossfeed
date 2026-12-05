//! Phoenix's side of the autopilot (ADR 0009): the trading venue as an autopilot instruction
//! reads it for its decision.
//!
//! The instruction reads Hawkeye's views as the owner's operations do, and Phoenix's withdraw
//! queue besides ([`Trading::read`]). A request of the trader's in the queue, whoever made it,
//! counts as paid: Phoenix keeps the collateral until its crank pays, and the crank then takes
//! the amount and the queue's enqueueing fee from it. The decision counts both as gone, so a
//! top-up never relies on margin that is already on its way out. The views also give the
//! trader's position in each pinned market, which a reduction sizes its orders from and checks
//! after.
//!
//! A remedy that repays lending debt from trading margin withdraws it
//! ([`Trading::withdraw`]): Phoenix pays at once, and Ember unwraps the payout into the
//! account's USDC; or it queues the request, which the queue must then hold as the trader's
//! one request for the amount asked (T-42). `finish_withdrawal` reads the queue and unwraps the
//! payout the crank sent, wherever among the account's token accounts it sent it ([`Payout`]).
//!
//! A reduction sends one reduce-only order on each pinned market with a position
//! ([`Trading::reduce`]), limited by the index price ([`super::reduce`]), which it forms from
//! the oracles' prices in Phoenix's perp asset map ([`super::asset_map`]).

use ballast_math::{Rounding, TradingHealth};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use super::accounts::{self, Ember, Markets, Views, WITHDRAW_QUEUE_ACCOUNT, Withdraw};
use super::asset_map::AssetMap;
use super::config::MAX_MARKETS;
use super::cpi::{self, Scratch, Withdrawal};
use super::queue::{Queue, Queued};
use super::{PhoenixConfig, PhoenixError, margin, ops, reduce};
use crate::checked;
use crate::env::Env;
use crate::error::BallastError;
use crate::instruction::{AccountSpec, concat, merge, places, replaced};
use crate::state::BallastAccount;
use crate::token::{self, Flow};
use crate::venues::trading::{MarketOrder, Reduction, Withdrawn};

/// The trading venue's accounts every autopilot instruction takes: [`Views`]', then the
/// withdraw queue.
pub const ACCOUNTS: [AccountSpec; Views::LEN + 1] =
    concat(&[&Views::ACCOUNTS, &[WITHDRAW_QUEUE_ACCOUNT]]);

/// The accounts of an autopilot's margin withdrawal: [`Withdraw`]'s, then [`Ember`]'s, each
/// once.
pub const WITHDRAW: [AccountSpec; 17] = merge(&[&Withdraw::ACCOUNTS, &Ember::ACCOUNTS]);

const WITHDRAW_WITHDRAW: [usize; Withdraw::LEN] = places(&WITHDRAW, &Withdraw::ACCOUNTS);
const WITHDRAW_EMBER: [usize; Ember::LEN] = places(&WITHDRAW, &Ember::ACCOUNTS);

/// The token account of Phoenix's wrapped USDC that holds the payout of a queued withdrawal:
/// any the Ballast account owns, since whoever runs the crank chooses where Phoenix pays.
pub const PAYOUT_ACCOUNT: AccountSpec = AccountSpec::new(
    "payout_account",
    "the account's token account of Phoenix's wrapped USDC that holds the payout: any the \
     account owns, named by the caller",
)
.writable();

/// Phoenix's accounts that unwrap a payout: [`Ember`]'s, the payout account in place of the
/// account's own token account of the wrapped USDC.
pub const PAYOUT: [AccountSpec; Ember::LEN] =
    replaced(&Ember::ACCOUNTS, "phoenix_usdc_account", PAYOUT_ACCOUNT);

/// Phoenix's accounts an autopilot instruction reads, checked.
pub struct Trading<'a> {
    views: Views<'a>,
    queue: &'a AccountInfo,
}

/// The trader as an autopilot instruction reads it ([`Trading::read`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reading {
    /// Its health for a decision: Hawkeye's views, with its requests in the queue and their
    /// fees counted as paid ([`after_queued`]).
    pub health: TradingHealth,
    /// Its active requests in the withdraw queue, whoever made them.
    pub queued: Queued,
    /// Its position in each pinned market, in base lots, in the configuration's order:
    /// positive long, negative short, zero for none ([`cpi::TraderView::positions`]).
    pub positions: [i64; MAX_MARKETS],
}

impl<'a> Trading<'a> {
    /// Checks `accounts`, [`ACCOUNTS`], for the Ballast account `ballast`.
    ///
    /// # Errors
    /// [`BallastError::WrongAccountCount`] unless there are as many accounts as
    /// [`ACCOUNTS`]; an error of [`Views::new`];
    /// [`super::PhoenixError::WrongExchangeAccount`] if the last is not the withdraw queue.
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        if accounts.len() != ACCOUNTS.len() {
            return Err(BallastError::WrongAccountCount.into());
        }
        let (queue, views) = accounts
            .split_last()
            .ok_or(BallastError::WrongAccountCount)?;
        Ok(Self {
            views: Views::new(ballast, views)?,
            queue: accounts::withdraw_queue(queue)?,
        })
    }

    /// The trader's active requests in the withdraw queue, whoever made them.
    ///
    /// # Errors
    /// An error of [`Queue::new`] or [`Queue::queued`]; a borrow error if the queue's data is
    /// borrowed mutably.
    pub fn queued(&self) -> Result<Queued, ProgramError> {
        let data = self.queue.try_borrow_data()?;
        Ok(Queue::new(&data)?.queued(self.views.trader.account().key())?)
    }

    /// The trader's health for a decision, what it has in the queue, and its positions:
    /// Hawkeye's views, with the queued requests and their fees counted as paid
    /// ([`after_queued`]).
    ///
    /// # Errors
    /// An error of [`Self::queued`], [`cpi::view_trader`], [`cpi::TraderView::health`] or
    /// [`after_queued`].
    pub fn read(&self, env: &impl Env) -> Result<Reading, ProgramError> {
        let queued = self.queued()?;
        let mut scratch = Scratch::new(self.views.trader.wallet().info());
        let view = cpi::view_trader(&self.views, &mut scratch.buffers(), env)?;
        Ok(Reading {
            health: after_queued(&view.health()?, &queued)?,
            queued,
            positions: view.positions(),
        })
    }

    /// Closes `reduction.fraction` of each of `reduction.positions` for the Ballast account
    /// `ballast`, with `accounts`, [`Markets`]': on each pinned market with a position, the
    /// reduce-only order of [`orders`]. Every limit is set before the first order is sent.
    /// Returns the orders sent, at their markets' places.
    ///
    /// Phoenix fills what its book allows within the limit and cancels the rest: only the
    /// positions, read again, tell what the orders did.
    ///
    /// # Errors
    /// - an error of [`Markets::new`] or [`orders`], before anything is sent;
    /// - what Phoenix returns, and the errors of [`cpi::reduce`].
    pub fn reduce(
        &self,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        reduction: &Reduction,
    ) -> Result<[Option<MarketOrder>; MAX_MARKETS], ProgramError> {
        let markets = Markets::new(ballast, accounts)?;
        let orders = orders(&markets, reduction)?;
        let mut scratch = Scratch::new(ballast);
        for (order, market) in orders.iter().zip(markets.markets()) {
            if let (Some(sent), Some(market)) = (order, market) {
                cpi::reduce(
                    market,
                    ops::side(sent.order.side),
                    sent.order.base_lots,
                    sent.order.price_limit,
                    &mut scratch.buffers(),
                )?;
            }
        }
        Ok(orders)
    }

    /// Withdraws `amount` of margin for the Ballast account `ballast` with `accounts`,
    /// [`WITHDRAW`]'s. Phoenix pays at once, and Ember unwraps what it paid into the account's
    /// USDC, measured; or it queues the request, which the queue must then hold as the
    /// trader's one request for `amount`. The instruction refused before if anything was
    /// queued for the trader already.
    ///
    /// # Errors
    /// - [`BallastError::WrongAccountCount`] unless `accounts` are exactly [`WITHDRAW`]'s;
    /// - an error of [`Withdraw::new`] or [`Ember::new`], before anything is sent;
    /// - what Phoenix or Ember return, and the errors of [`cpi::withdraw`];
    /// - [`BallastError::UnexpectedBalance`] if the account's USDC fell;
    /// - [`PhoenixError::WithdrawalNotQueued`] if Phoenix paid nothing and its queue does not
    ///   hold the request; an error of [`Self::queued`].
    pub fn withdraw(
        &self,
        ballast: &AccountInfo,
        accounts: &[AccountInfo],
        amount: u64,
    ) -> Result<Withdrawn, ProgramError> {
        let ballast = *ballast;
        let accounts = checked::exactly::<{ WITHDRAW.len() }>(accounts)?;
        let withdraw_accounts = checked::gather(accounts, &WITHDRAW_WITHDRAW)?;
        let ember_accounts = checked::gather(accounts, &WITHDRAW_EMBER)?;
        let withdraw = Withdraw::new(&ballast, &withdraw_accounts)?;
        let ember = Ember::new(&ballast, &ember_accounts)?;
        let mut scratch = Scratch::new(&ballast);
        match cpi::withdraw(&withdraw, amount, &mut scratch.buffers())? {
            Withdrawal::Paid(paid) => {
                let received = token::measure(ember.usdc_account, Flow::In, || {
                    cpi::unwrap_usdc(&ember, paid, &mut scratch.buffers())
                })?;
                Ok(Withdrawn::Paid(received))
            }
            Withdrawal::Queued => {
                let queued = self.queued()?;
                if queued.requests != 1 || queued.amount != amount {
                    return Err(PhoenixError::WithdrawalNotQueued.into());
                }
                Ok(Withdrawn::Queued)
            }
        }
    }
}

/// The order of `reduction` on each pinned market of `markets` with a position, at the
/// markets' places: the reduce-only order of [`reduce::order`], its limit the market's index
/// price in the reduction's slot ([`reduce::index_price`]), from the oracles' prices Phoenix's
/// perp asset map keeps. The map is read, and let go, before any order is sent.
///
/// # Errors
/// - an error of [`Markets::asset_map`] or [`AssetMap::new`];
/// - [`PhoenixError::IndexPriceUnavailable`] for a market with a position that has no entry in
///   the map, or too few prices fresh for its index.
fn orders(
    markets: &Markets<'_>,
    reduction: &Reduction,
) -> Result<[Option<MarketOrder>; MAX_MARKETS], ProgramError> {
    let data = markets.asset_map()?;
    let map = AssetMap::new(&data)?;
    let mut orders = [None; MAX_MARKETS];
    for ((order, market), &base_lots) in orders
        .iter_mut()
        .zip(markets.markets())
        .zip(&reduction.positions.0)
    {
        let Some(market) = market.filter(|_| base_lots != 0) else {
            continue;
        };
        let pinned = market.market();
        let oracles = map
            .oracles(&pinned.orderbook, pinned.asset_id())?
            .ok_or(PhoenixError::IndexPriceUnavailable)?;
        let index = reduce::index_price(&oracles, reduction.slot)?;
        *order = reduce::order(base_lots, reduction.fraction, index, reduction.max_slippage).map(
            |order| MarketOrder {
                asset_id: pinned.asset_id(),
                order,
            },
        );
    }
    Ok(orders)
}

/// The active requests in Phoenix's withdraw queue `queue` of the trader account that the
/// Ballast account `account` pins, whoever made them.
///
/// # Errors
/// [`PhoenixError::WrongExchangeAccount`] if `queue` is not the withdraw queue; an error of
/// the account's configuration, of [`Queue::new`] or of [`Queue::queued`]; a borrow error if
/// the queue's data is borrowed mutably.
pub fn queued(account: &BallastAccount, queue: &AccountInfo) -> Result<Queued, ProgramError> {
    let trader = account.venue::<PhoenixConfig>()?.trader_account;
    let data = accounts::withdraw_queue(queue)?.try_borrow_data()?;
    Ok(Queue::new(&data)?.queued(&trader)?)
}

/// Phoenix's accounts that unwrap a payout, [`PAYOUT`], checked.
pub struct Payout<'a> {
    ballast: &'a AccountInfo,
    ember: Ember<'a>,
}

impl<'a> Payout<'a> {
    /// Checks `accounts`, [`PAYOUT`]'s, for the Ballast account `ballast`: the payout account
    /// may be any token account of Phoenix's wrapped USDC that it owns.
    ///
    /// # Errors
    /// An error of [`Ember::new`].
    pub fn new(
        ballast: &'a AccountInfo,
        accounts: &'a [AccountInfo],
    ) -> Result<Self, ProgramError> {
        Ok(Self {
            ballast,
            ember: Ember::new(ballast, accounts)?,
        })
    }

    /// What the payout account holds, in base units of the wrapped USDC.
    ///
    /// # Errors
    /// An error of [`token::balance`].
    pub fn held(&self) -> Result<u64, ProgramError> {
        token::balance(self.ember.phoenix_usdc_account)
    }

    /// Unwraps `amount` of the payout account into the account's USDC; returns what reached
    /// it, as its balance changed.
    ///
    /// # Errors
    /// What Ember returns, and the errors of [`cpi::unwrap_usdc`];
    /// [`BallastError::UnexpectedBalance`] if the account's USDC fell.
    pub fn unwrap(&self, amount: u64) -> Result<u64, ProgramError> {
        let mut scratch = Scratch::new(self.ballast);
        token::measure(self.ember.usdc_account, Flow::In, || {
            cpi::unwrap_usdc(&self.ember, amount, &mut scratch.buffers())
        })
    }
}

/// `health` once the crank has paid `queued`: the amounts and the fees leave equity and what
/// may be withdrawn, rounded up. Phoenix counts a quote lot as a micro-dollar.
///
/// # Errors
/// [`super::PhoenixError::ValueOutOfRange`] if the total does not fit a [`ballast_math::Usd`];
/// [`BallastError::MathOverflow`] if the equity left does not.
pub fn after_queued(
    health: &TradingHealth,
    queued: &Queued,
) -> Result<TradingHealth, ProgramError> {
    let pending = margin::usd(i128::from(queued.total()?), Rounding::Up)?;
    Ok(health
        .after_withdrawal(pending)
        .map_err(BallastError::from)?)
}

#[cfg(test)]
mod tests {
    use ballast_math::Usd;

    use super::*;

    fn usd(micros: i64) -> Usd {
        Usd::from_micros(micros)
    }

    /// $1,000 of equity, $100 of maintenance, $300 withdrawable.
    fn health() -> TradingHealth {
        TradingHealth::new(
            usd(1_000_000_000),
            usd(100_000_000),
            usd(200_000_000),
            usd(5_000_000_000),
            usd(300_000_000),
        )
        .unwrap()
    }

    #[test]
    fn nothing_queued_leaves_the_health() {
        assert_eq!(after_queued(&health(), &Queued::default()), Ok(health()));
    }

    #[test]
    fn a_queued_request_and_its_fee_count_as_paid() {
        let queued = Queued {
            requests: 1,
            amount: 250_000_000,
            fees: 500_000,
        };
        let after = after_queued(&health(), &queued).unwrap();
        assert_eq!(after.equity(), usd(749_500_000));
        assert_eq!(after.withdrawable(), usd(49_500_000));
        // The requirements and the positions stay: only collateral leaves.
        assert_eq!(after.maintenance(), health().maintenance());
        assert_eq!(after.initial(), health().initial());
        assert_eq!(after.notional(), health().notional());
    }

    #[test]
    fn more_than_can_be_withdrawn_leaves_nothing_to_withdraw() {
        let queued = Queued {
            requests: 1,
            amount: 900_000_000,
            fees: 500_000,
        };
        let after = after_queued(&health(), &queued).unwrap();
        assert_eq!(after.equity(), usd(99_500_000));
        assert_eq!(after.withdrawable(), Usd::ZERO);
    }

    #[test]
    fn a_total_beyond_a_u64_is_refused() {
        let queued = Queued {
            requests: 2,
            amount: u64::MAX,
            fees: 1,
        };
        assert_eq!(
            after_queued(&health(), &queued),
            Err(super::super::PhoenixError::ValueOutOfRange.into())
        );
    }

    #[test]
    fn the_queue_is_read_only_after_the_views() {
        assert_eq!(&ACCOUNTS[..Views::LEN], &Views::ACCOUNTS);
        let queue = ACCOUNTS[Views::LEN];
        assert_eq!(queue.name, "withdraw_queue");
        assert!(!queue.writable);
        assert_eq!(queue.address, Some(super::super::address::WITHDRAW_QUEUE));
    }
}
