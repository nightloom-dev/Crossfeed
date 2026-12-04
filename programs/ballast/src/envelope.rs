//! The owner's risk envelope: what an owner instruction that can add risk checks after it
//! acted, before it emits (ADR 0008).
//!
//! The settings' bands describe it, in every mode: the owner's own actions stay inside the
//! envelope the autopilot keeps. A borrow or a collateral withdrawal leaves the lending venue
//! within the borrow cap and not above the band's trigger; a margin withdrawal or an order
//! leaves the trading venue not below the band's minimum. Actions that only take risk away
//! check nothing after. An owner who wants a wider envelope changes the settings, and
//! loosening them waits for the delay (invariant 7).

use ballast_math::{LendingBand, LendingHealth, TradingBand, TradingHealth};

use crate::error::BallastError;

/// Checks the lending venue's health after the action: the debt is at most the borrow cap's
/// share of the collateral, and debt over liquidation debt is not above the trigger.
///
/// # Errors
/// [`BallastError::AboveBorrowCap`] or [`BallastError::AboveLendingTrigger`].
pub fn lending(health: &LendingHealth, band: &LendingBand) -> Result<(), BallastError> {
    if health.is_above_cap(band.borrow_cap_ltv) {
        return Err(BallastError::AboveBorrowCap);
    }
    if health.is_above(band.trigger) {
        return Err(BallastError::AboveLendingTrigger);
    }
    Ok(())
}

/// Checks the trading venue's health after the action: equity over maintenance margin is
/// not below the band's minimum. An account with no requirement is never below.
///
/// # Errors
/// [`BallastError::BelowTradingMinimum`].
pub fn trading(health: &TradingHealth, band: &TradingBand) -> Result<(), BallastError> {
    if health.is_below(band.min) {
        return Err(BallastError::BelowTradingMinimum);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use ballast_math::{Bps, Usd};

    use super::*;

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars.checked_mul(1_000_000).unwrap())
    }

    /// Cap 50% of the collateral, trigger 75% of the liquidation debt.
    const LENDING: LendingBand = LendingBand {
        target: Bps::new(6_000),
        trigger: Bps::new(7_500),
        borrow_cap_ltv: Bps::new(5_000),
    };

    /// $10k of collateral, liquidated at $8k of debt.
    fn lending_with(debt: Usd) -> LendingHealth {
        LendingHealth::new(usd(10_000), debt, usd(7_000), usd(8_000)).unwrap()
    }

    #[test]
    fn the_debt_may_reach_the_cap_and_not_pass_it() {
        assert_eq!(lending(&lending_with(Usd::ZERO), &LENDING), Ok(()));
        assert_eq!(lending(&lending_with(usd(5_000)), &LENDING), Ok(()));
        assert_eq!(
            lending(&lending_with(Usd::from_micros(5_000_000_001)), &LENDING),
            Err(BallastError::AboveBorrowCap)
        );
    }

    #[test]
    fn the_debt_may_reach_the_trigger_and_not_pass_it() {
        // A cap of 70% leaves the trigger, 75% of $8k = $6k, the tighter limit.
        let band = LendingBand {
            borrow_cap_ltv: Bps::new(7_000),
            ..LENDING
        };
        assert_eq!(lending(&lending_with(usd(6_000)), &band), Ok(()));
        assert_eq!(
            lending(&lending_with(Usd::from_micros(6_000_000_001)), &band),
            Err(BallastError::AboveLendingTrigger)
        );
    }

    #[test]
    fn no_collateral_allows_no_debt() {
        let none = LendingHealth::new(Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO).unwrap();
        assert_eq!(lending(&none, &LENDING), Ok(()));
        let debt_only = LendingHealth::new(Usd::ZERO, usd(1), Usd::ZERO, Usd::ZERO).unwrap();
        assert_eq!(
            lending(&debt_only, &LENDING),
            Err(BallastError::AboveBorrowCap)
        );
    }

    /// Minimum 600% of the maintenance margin.
    const TRADING: TradingBand = TradingBand {
        min: Bps::new(60_000),
        target: Bps::new(90_000),
        max: Bps::new(150_000),
    };

    /// $100 of maintenance margin.
    fn trading_with(equity: Usd) -> TradingHealth {
        TradingHealth::new(equity, usd(100), usd(200), usd(2_000), Usd::ZERO).unwrap()
    }

    #[test]
    fn equity_may_reach_the_minimum_and_not_fall_below_it() {
        assert_eq!(trading(&trading_with(usd(600)), &TRADING), Ok(()));
        assert_eq!(trading(&trading_with(usd(5_000)), &TRADING), Ok(()));
        assert_eq!(
            trading(&trading_with(Usd::from_micros(599_999_999)), &TRADING),
            Err(BallastError::BelowTradingMinimum)
        );
    }

    #[test]
    fn no_requirement_is_never_below() {
        let flat = TradingHealth::new(Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO);
        assert_eq!(trading(&flat.unwrap(), &TRADING), Ok(()));
    }
}
