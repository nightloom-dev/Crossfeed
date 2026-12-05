//! A Kamino obligation: one collateral token and USDC debt.

use ballast_math::{Bps, LendingHealth, Rounding, Usd};

use crate::Error;
use crate::num::{Qty, add, bps_of, div, mul, ratio_bps, sub, usd, usd_add, wide};

/// At most this many liquidation calls in one minute; liquidators stop well before it.
const MAX_CALLS: u32 = 1_000;

/// Kamino's lending parameters for one collateral token and USDC debt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KaminoParams {
    /// New borrows are allowed up to this loan-to-value.
    pub max_ltv: Bps,
    /// Liquidation starts at this loan-to-value.
    pub liquidation_ltv: Bps,
    /// Share of the debt one liquidation repays.
    pub close_factor: Bps,
    /// From this loan-to-value on, one liquidation repays all the debt.
    pub insolvency_ltv: Bps,
    /// Lowest liquidation bonus. The bonus is how far the loan-to-value is above the
    /// liquidation threshold, kept between this and [`Self::max_bonus`].
    pub min_bonus: Bps,
    /// Highest liquidation bonus.
    pub max_bonus: Bps,
}

impl KaminoParams {
    /// The JLP market on 2026-12-03 (`docs/research/kamino-jupiter.md`, section 7): JLP
    /// LTV 84%, liquidation at 85%, close factor 10%, full liquidation from 95%. The
    /// bonus bounds are the tighter of the JLP reserve's (1–15%) and the USDC
    /// reserve's (1–10%).
    pub const JLP_MARKET: Self = Self {
        max_ltv: Bps::new(8_400),
        liquidation_ltv: Bps::new(8_500),
        close_factor: Bps::new(1_000),
        insolvency_ltv: Bps::new(9_500),
        min_bonus: Bps::new(100),
        max_bonus: Bps::new(1_000),
    };

    /// Kamino's main market with JitoSOL as collateral, read from mainnet on 2026-12-05
    /// (slot 477,581,469): JitoSOL LTV 65%, liquidation at 73%; the market's close
    /// factor 10% and full liquidation from 95%. The bonus bounds are the tighter of the
    /// JitoSOL reserve's (1–15%) and the USDC reserve's (1–10%).
    pub const MAIN_JITOSOL: Self = Self {
        max_ltv: Bps::new(6_500),
        liquidation_ltv: Bps::new(7_300),
        close_factor: Bps::new(1_000),
        insolvency_ltv: Bps::new(9_500),
        min_bonus: Bps::new(100),
        max_bonus: Bps::new(1_000),
    };

    /// Kamino's main market with USDC as collateral, read with [`Self::MAIN_JITOSOL`]:
    /// LTV 80%, liquidation at 90%, bonus 1–10%. Debt and collateral are both USDC, so
    /// no price moves the loan-to-value.
    pub const MAIN_USDC: Self = Self {
        max_ltv: Bps::new(8_000),
        liquidation_ltv: Bps::new(9_000),
        close_factor: Bps::new(1_000),
        insolvency_ltv: Bps::new(9_500),
        min_bonus: Bps::new(100),
        max_bonus: Bps::new(1_000),
    };
}

/// What liquidators took from an obligation.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Liquidation {
    /// Liquidation calls.
    pub calls: u32,
    /// Debt they repaid.
    pub repaid: Usd,
    /// Value of the collateral they took for it.
    pub seized: Usd,
}

/// What selling collateral did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sale {
    /// Paid for the swap: fees, spread and price impact.
    pub cost: Usd,
    /// Proceeds left after repaying all the debt.
    pub leftover: Usd,
}

/// An obligation with one collateral token and USDC debt.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Obligation {
    /// Collateral deposited, in tokens.
    pub collateral: Qty,
    /// USDC owed.
    pub debt: Usd,
}

impl Obligation {
    /// Health as Kamino computes it with the collateral at `price`. Collateral value
    /// rounds down.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn health(&self, params: &KaminoParams, price: Usd) -> Result<LendingHealth, Error> {
        let value = self.collateral.value(price, Rounding::Down)?;
        let limit = |ltv| bps_of(wide(value), ltv, Rounding::Down).and_then(usd);
        Ok(LendingHealth::new(
            value,
            self.debt,
            limit(params.max_ltv)?,
            limit(params.liquidation_ltv)?,
        )?)
    }

    /// True if Kamino may liquidate: debt at or above the liquidation threshold.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn is_liquidatable(&self, params: &KaminoParams, price: Usd) -> Result<bool, Error> {
        let health = self.health(params, price)?;
        Ok(self.debt.is_positive() && self.debt >= health.liquidation_debt())
    }

    /// Liquidates as liquidators would within a minute: call after call, each repaying
    /// the close factor of the debt (all of it above the insolvency threshold) for
    /// collateral worth the repayment plus the bonus, until the obligation is healthy
    /// or has no collateral left.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn liquidate(&mut self, params: &KaminoParams, price: Usd) -> Result<Liquidation, Error> {
        let mut done = Liquidation::default();
        while done.calls < MAX_CALLS
            && self.collateral > Qty::ZERO
            && self.is_liquidatable(params, price)?
        {
            let value = wide(self.collateral.value(price, Rounding::Down)?);
            let debt = wide(self.debt);
            let ltv = if value > 0 {
                ratio_bps(debt, value)?
            } else {
                i128::MAX
            };
            let mut repay = if ltv >= i128::from(params.insolvency_ltv.get()) {
                debt
            } else {
                bps_of(debt, params.close_factor, Rounding::Up)?.min(debt)
            };
            let excess = sub(ltv, i128::from(params.liquidation_ltv.get()))?;
            let bonus = excess.clamp(
                i128::from(params.min_bonus.get()),
                i128::from(params.max_bonus.get()),
            );
            let premium = |amount: i128| -> Result<i128, Error> {
                add(amount, div(mul(amount, bonus)?, 10_000, Rounding::Up)?)
            };
            let mut seized = premium(repay)?;
            if seized > value {
                // Not enough collateral for the bonus: the rest of the debt is bad debt.
                seized = value;
                repay = div(mul(value, 10_000)?, add(10_000, bonus)?, Rounding::Down)?;
            }
            let taken = Qty::worth(usd(seized)?, price, Rounding::Up)?.min(self.collateral);
            self.collateral = Qty::from_nanos(sub(self.collateral.nanos(), taken.nanos())?);
            self.debt = usd(sub(debt, repay)?)?;
            done.calls = done.calls.saturating_add(1);
            done.repaid = usd(add(wide(done.repaid), repay)?)?;
            done.seized = usd(add(wide(done.seized), seized)?)?;
        }
        Ok(done)
    }

    /// Borrows more USDC.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn borrow(&mut self, amount: Usd) -> Result<(), Error> {
        self.debt = usd_add(self.debt, amount)?;
        Ok(())
    }

    /// Repays up to `amount` of debt and returns what was not needed.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn repay(&mut self, amount: Usd) -> Result<Usd, Error> {
        let repaid = amount.min(self.debt);
        self.debt = usd(sub(wide(self.debt), wide(repaid))?)?;
        usd(sub(wide(amount), wide(repaid))?)
    }

    /// Sells collateral worth `value` at `price`, paying `cost` of it, and repays debt with
    /// the proceeds.
    ///
    /// # Errors
    /// [`Error::Venue`] for more than the collateral; [`Error::Overflow`] on extreme values.
    pub fn sell_and_repay(&mut self, value: Usd, price: Usd, cost: Bps) -> Result<Sale, Error> {
        let amount = Qty::worth(value, price, Rounding::Up)?;
        if amount > self.collateral {
            return Err(Error::Venue("selling more collateral than deposited"));
        }
        self.collateral = Qty::from_nanos(sub(self.collateral.nanos(), amount.nanos())?);
        let fee = bps_of(wide(value), cost, Rounding::Up)?;
        let proceeds = usd(sub(wide(value), fee)?)?;
        Ok(Sale {
            cost: usd(fee)?,
            leftover: self.repay(proceeds)?,
        })
    }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;
    use crate::num::NANO;

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars * 1_000_000)
    }

    /// 1,000 JLP and $700 of debt.
    fn obligation() -> Obligation {
        Obligation {
            collateral: Qty::from_nanos(1_000 * NANO),
            debt: usd(700),
        }
    }

    #[test]
    fn health_from_the_jlp_price() {
        let params = KaminoParams::JLP_MARKET;
        let health = obligation().health(&params, usd(1)).unwrap();
        assert_eq!(health.collateral(), usd(1_000));
        assert_eq!(health.allowed_debt(), usd(840));
        assert_eq!(health.liquidation_debt(), usd(850));
        // Liquidation at an LTV of 85%: JLP at $700/850 ≈ $0.8235.
        assert!(
            !obligation()
                .is_liquidatable(&params, Usd::from_micros(823_600))
                .unwrap()
        );
        assert!(
            obligation()
                .is_liquidatable(&params, Usd::from_micros(823_500))
                .unwrap()
        );
        // No debt, nothing to liquidate.
        let clean = Obligation {
            debt: Usd::ZERO,
            ..obligation()
        };
        assert!(!clean.is_liquidatable(&params, Usd::ZERO).unwrap());
    }

    #[test]
    fn liquidation_takes_the_close_factor_plus_a_bonus_until_healthy() {
        let params = KaminoParams::JLP_MARKET;
        let price = Usd::from_micros(800_000);
        // LTV 87.5%: each call repays 10% of the debt for 1.025× in collateral.
        let mut position = obligation();
        let done = position.liquidate(&params, price).unwrap();
        assert!(done.calls >= 2, "{done:?}");
        assert!(!position.is_liquidatable(&params, price).unwrap());
        assert!(done.seized > done.repaid);
        assert_eq!(
            position.debt,
            Usd::from_micros(700_000_000 - done.repaid.micros())
        );
    }

    #[test]
    fn insolvent_positions_are_liquidated_in_full() {
        let params = KaminoParams::JLP_MARKET;
        // LTV 100%: everything goes, and the bonus exceeds the collateral.
        let mut position = obligation();
        let done = position
            .liquidate(&params, Usd::from_micros(700_000))
            .unwrap();
        assert_eq!(done.calls, 1);
        assert_eq!(position.collateral, Qty::ZERO);
        assert_eq!(done.seized, usd(700));
        // $700 of collateral pays $700/1.1 of debt at the 10% maximum bonus.
        assert_eq!(done.repaid, Usd::from_micros(636_363_636));
        assert!(position.debt.is_positive(), "bad debt is left");
    }

    #[test]
    fn repaying_and_selling() {
        let mut position = obligation();
        position.borrow(usd(100)).unwrap();
        assert_eq!(position.repay(usd(50)).unwrap(), Usd::ZERO);
        assert_eq!(position.debt, usd(750));
        // Selling $100 of JLP at a 0.5% cost repays $99.50.
        let sale = position
            .sell_and_repay(usd(100), usd(1), Bps::new(50))
            .unwrap();
        assert_eq!(sale.cost, Usd::from_micros(500_000));
        assert_eq!(position.debt, Usd::from_micros(650_500_000));
        assert_eq!(position.collateral, Qty::from_nanos(900 * NANO));
        assert!(
            position
                .sell_and_repay(usd(901), usd(1), Bps::ZERO)
                .is_err()
        );
        // Repaying more than the debt hands back the rest.
        assert_eq!(
            position.repay(usd(700)).unwrap(),
            Usd::from_micros(49_500_000)
        );
        assert_eq!(position.debt, Usd::ZERO);
        let sale = position.sell_and_repay(usd(10), usd(1), Bps::ZERO).unwrap();
        assert_eq!(sale.leftover, usd(10));
    }
}
