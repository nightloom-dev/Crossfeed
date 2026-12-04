//! A Phoenix cross-margin trader account, with margin computed as Phoenix documents it
//! (`docs.phoenix.trade/phoenix/margin-and-risk/margin-math`).

use ballast_math::{Bps, Rounding, TradingHealth, Usd};

use crate::num::{NANO, Qty, add, bps_of, div, mul, sub, usd, usd_add, usd_sub, wide};
use crate::{Asset, Bar, Error, PerAsset, Prices};

/// Phoenix's margin parameters for the hedge's markets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PhoenixParams {
    /// Initial margin as a share of notional: one over the first tier's maximum leverage.
    pub initial: PerAsset<Bps>,
    /// Maintenance margin as a share of initial margin.
    pub maintenance: Bps,
    /// Share of positive unrealized `PnL` that counts toward withdrawals.
    pub upnl_for_withdrawals: Bps,
}

impl PhoenixParams {
    /// Mainnet on 2026-12-03 (`perp-api.phoenix.trade/v1/view/exchange`): SOL and ETH up
    /// to 25× (4% initial margin), BTC up to 40× (2.5%); maintenance margin is half of
    /// initial; 70% of positive unrealized `PnL` counts toward withdrawals.
    pub const MAINNET: Self = Self {
        initial: PerAsset {
            sol: Bps::new(400),
            eth: Bps::new(400),
            btc: Bps::new(250),
        },
        maintenance: Bps::new(5_000),
        upnl_for_withdrawals: Bps::new(7_000),
    };
}

/// A perpetual position.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Position {
    /// Signed size: negative for a short.
    pub size: Qty,
    /// Average entry price.
    pub entry: Usd,
}

impl Position {
    /// `size × (mark − entry)` for `size` of this position, rounded down.
    fn pnl_of(&self, size: Qty, mark: Usd) -> Result<i128, Error> {
        let move_ = sub(wide(mark), wide(self.entry))?;
        div(mul(size.nanos(), move_)?, NANO, Rounding::Down)
    }

    /// Absolute notional of `size` at `mark`, rounded up.
    fn notional_of(size: Qty, mark: Usd) -> Result<i128, Error> {
        let abs = size.nanos().checked_abs().ok_or(Error::Overflow)?;
        div(mul(abs, wide(mark))?, NANO, Rounding::Up)
    }
}

/// What closing positions did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Closed {
    /// Notional closed.
    pub notional: Usd,
    /// Paid for it: fees, spread and price impact.
    pub cost: Usd,
}

/// A cross-margin trader account with USDC collateral.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Trader {
    /// Deposited USDC. It can fall below zero when unrealized profit is withdrawn.
    pub collateral: Usd,
    /// One position per market.
    pub positions: PerAsset<Position>,
}

impl Trader {
    /// Health as Phoenix computes it at `marks`.
    ///
    /// - Equity is collateral plus unrealized `PnL`, which Phoenix counts in full for
    ///   margin.
    /// - Initial margin is each position's notional over its maximum leverage;
    ///   maintenance margin is a share of it.
    /// - Phoenix lets withdraw what exceeds initial margin, counting only part of
    ///   positive unrealized `PnL`.
    ///
    /// Requirements round up and equity rounds down.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn health(&self, params: &PhoenixParams, marks: &Prices) -> Result<TradingHealth, Error> {
        let mut equity = wide(self.collateral);
        let mut for_withdrawals = equity;
        let (mut initial, mut maintenance, mut notional) = (0, 0, 0);
        for asset in Asset::ALL {
            let position = self.positions.get(asset);
            if position.size == Qty::ZERO {
                continue;
            }
            let mark = *marks.get(asset);
            let pnl = position.pnl_of(position.size, mark)?;
            let size = Position::notional_of(position.size, mark)?;
            let margin = bps_of(size, *params.initial.get(asset), Rounding::Up)?;
            equity = add(equity, pnl)?;
            let counted = if pnl > 0 {
                bps_of(pnl, params.upnl_for_withdrawals, Rounding::Down)?
            } else {
                pnl
            };
            for_withdrawals = add(for_withdrawals, counted)?;
            notional = add(notional, size)?;
            initial = add(initial, margin)?;
            maintenance = add(
                maintenance,
                bps_of(margin, params.maintenance, Rounding::Up)?,
            )?;
        }
        let withdrawable = sub(for_withdrawals, initial)?.max(0);
        Ok(TradingHealth::new(
            usd(equity)?,
            usd(maintenance)?,
            usd(initial)?,
            usd(notional)?,
            usd(withdrawable)?,
        )?)
    }

    /// True if Phoenix may liquidate the account at `marks`: equity below maintenance
    /// margin (risk tier 3).
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn is_liquidatable(&self, params: &PhoenixParams, marks: &Prices) -> Result<bool, Error> {
        let health = self.health(params, marks)?;
        Ok(health.equity() < health.maintenance())
    }

    /// For each asset, the price within `bar` that is worst for the position: the high
    /// for a short, the low for a long.
    #[must_use]
    pub fn worst_prices(&self, bar: &Bar) -> Prices {
        PerAsset::from_fn(|asset| {
            if self.positions.get(asset).size.is_negative() {
                *bar.high.get(asset)
            } else {
                *bar.low.get(asset)
            }
        })
    }

    /// Adds USDC collateral.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn deposit(&mut self, amount: Usd) -> Result<(), Error> {
        self.collateral = usd_add(self.collateral, amount)?;
        Ok(())
    }

    /// Withdraws USDC collateral, as Phoenix allows: no more than the withdrawable amount.
    ///
    /// # Errors
    /// [`Error::Venue`] above the withdrawable amount; [`Error::Overflow`] on extreme values.
    pub fn withdraw(
        &mut self,
        amount: Usd,
        params: &PhoenixParams,
        marks: &Prices,
    ) -> Result<(), Error> {
        if amount > self.health(params, marks)?.withdrawable() {
            return Err(Error::Venue("withdrawal above the withdrawable amount"));
        }
        self.collateral = usd_sub(self.collateral, amount)?;
        Ok(())
    }

    /// Opens or adds to a position at `price`, averaging the entry price.
    ///
    /// # Errors
    /// [`Error::Venue`] for a trade that reduces or flips the position (the strategy
    /// only opens); [`Error::Overflow`] on extreme values.
    pub fn open(&mut self, asset: Asset, size: Qty, price: Usd) -> Result<(), Error> {
        let position = self.positions.get_mut(asset);
        if position.size != Qty::ZERO && position.size.is_negative() != size.is_negative() {
            return Err(Error::Venue("opening against the position"));
        }
        let total = add(position.size.nanos(), size.nanos())?;
        if total != 0 {
            let cost = add(
                mul(position.size.nanos(), wide(position.entry))?,
                mul(size.nanos(), wide(price))?,
            )?;
            position.entry = usd(div(
                cost,
                total.checked_abs().ok_or(Error::Overflow)?,
                Rounding::Down,
            )?
            .checked_abs()
            .ok_or(Error::Overflow)?)?;
        }
        position.size = Qty::from_nanos(total);
        Ok(())
    }

    /// Closes `fraction` of every position at `marks`, paying `cost` of the notional
    /// closed. The amount closed rounds up, so at least `fraction` closes.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn close(&mut self, fraction: Bps, marks: &Prices, cost: Bps) -> Result<Closed, Error> {
        let mut closed = Closed::default();
        for asset in Asset::ALL {
            let mark = *marks.get(asset);
            let position = self.positions.get_mut(asset);
            let size = position.size.nanos();
            let abs = size.checked_abs().ok_or(Error::Overflow)?;
            let part = bps_of(abs, fraction, Rounding::Up)?.min(abs);
            if part == 0 {
                continue;
            }
            let part = Qty::from_nanos(if size < 0 { sub(0, part)? } else { part });
            let realized = position.pnl_of(part, mark)?;
            let notional = Position::notional_of(part, mark)?;
            let fee = bps_of(notional, cost, Rounding::Up)?;
            self.collateral = usd(add(wide(self.collateral), sub(realized, fee)?)?)?;
            position.size = Qty::from_nanos(sub(size, part.nanos())?);
            closed.notional = usd(add(wide(closed.notional), notional)?)?;
            closed.cost = usd(add(wide(closed.cost), fee)?)?;
        }
        Ok(closed)
    }

    /// True if the account holds any position.
    #[must_use]
    pub fn has_positions(&self) -> bool {
        Asset::ALL
            .into_iter()
            .any(|asset| self.positions.get(asset).size != Qty::ZERO)
    }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars * 1_000_000)
    }

    fn marks(sol: i64) -> Prices {
        PerAsset {
            sol: usd(sol),
            eth: usd(2_000),
            btc: usd(50_000),
        }
    }

    /// A short of 100 SOL at $100 with $500 of collateral.
    fn short() -> Trader {
        let mut trader = Trader {
            collateral: usd(500),
            ..Trader::default()
        };
        trader
            .open(Asset::Sol, Qty::from_nanos(-100 * NANO), usd(100))
            .unwrap();
        trader
    }

    #[test]
    fn margin_as_phoenix_documents_it() {
        let params = PhoenixParams::MAINNET;
        let health = short().health(&params, &marks(100)).unwrap();
        // $10,000 of notional at 25×: $400 initial, $200 maintenance.
        assert_eq!(health.notional(), usd(10_000));
        assert_eq!(health.initial(), usd(400));
        assert_eq!(health.maintenance(), usd(200));
        assert_eq!(health.equity(), usd(500));
        assert_eq!(health.withdrawable(), usd(100));

        // SOL −10%: the short earns $1,000, of which 70% counts toward withdrawals.
        let health = short().health(&params, &marks(90)).unwrap();
        assert_eq!(health.equity(), usd(1_500));
        assert_eq!(health.initial(), usd(360));
        assert_eq!(health.withdrawable(), usd(500 + 700 - 360));

        // SOL +2%: the short loses $200, which counts in full.
        let health = short().health(&params, &marks(102)).unwrap();
        assert_eq!(health.equity(), usd(300));
        assert_eq!(health.withdrawable(), Usd::ZERO);
    }

    #[test]
    fn liquidation_starts_below_maintenance_margin() {
        let params = PhoenixParams::MAINNET;
        // Equity 500 − 100·(P − 100) falls below maintenance 2·P above P = 10,500/102 ≈ 102.94.
        assert!(!short().is_liquidatable(&params, &marks(102)).unwrap());
        assert!(short().is_liquidatable(&params, &marks(103)).unwrap());
    }

    #[test]
    fn worst_prices_are_highs_for_shorts_and_lows_for_longs() {
        let mut trader = short();
        trader
            .open(Asset::Eth, Qty::from_nanos(NANO), usd(2_000))
            .unwrap();
        let bar = Bar {
            time: 0,
            high: marks(110),
            low: PerAsset {
                sol: usd(90),
                eth: usd(1_900),
                btc: usd(49_000),
            },
            close: marks(100),
        };
        let worst = trader.worst_prices(&bar);
        assert_eq!((worst.sol, worst.eth), (usd(110), usd(1_900)));
        // No position: the low, as for a long.
        assert_eq!(worst.btc, usd(49_000));
    }

    #[test]
    fn closing_realizes_pnl_and_pays_the_cost() {
        let mut trader = short();
        let closed = trader
            .close(Bps::new(2_500), &marks(90), Bps::new(50))
            .unwrap();
        // 25 SOL closed at $90: $250 of profit, $2,250 notional, $11.25 of cost.
        assert_eq!(closed.notional, usd(2_250));
        assert_eq!(closed.cost, Usd::from_micros(11_250_000));
        assert_eq!(trader.positions.sol.size, Qty::from_nanos(-75 * NANO));
        assert_eq!(trader.collateral, Usd::from_micros(738_750_000));
        // Closing everything leaves no position.
        trader.close(Bps::ONE, &marks(90), Bps::ZERO).unwrap();
        assert!(!trader.has_positions());
        assert_eq!(trader.collateral, Usd::from_micros(1_488_750_000));
    }

    #[test]
    fn withdrawals_are_limited_and_entries_average() {
        let params = PhoenixParams::MAINNET;
        let mut trader = short();
        assert!(trader.withdraw(usd(101), &params, &marks(100)).is_err());
        trader.withdraw(usd(100), &params, &marks(100)).unwrap();
        assert_eq!(trader.collateral, usd(400));
        trader.deposit(usd(50)).unwrap();
        assert_eq!(trader.collateral, usd(450));

        trader
            .open(Asset::Sol, Qty::from_nanos(-100 * NANO), usd(110))
            .unwrap();
        assert_eq!(trader.positions.sol.entry, usd(105));
        assert!(
            trader
                .open(Asset::Sol, Qty::from_nanos(NANO), usd(100))
                .is_err()
        );
    }
}
