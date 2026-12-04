//! Owner settings for the autopilot, their validation, and the rule that decides
//! which changes are risk-increasing (and therefore wait for the timelock).

use crate::error::SettingsError;
use crate::units::{BPS_ONE, Bps, Usd};

/// Highest slippage the owner may allow for automatic reductions and swaps (10%).
pub const MAX_SLIPPAGE: Bps = Bps::new(1_000);

/// Whether the autopilot may act.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Mode {
    /// No automatic actions and no warnings.
    Off,
    /// The keeper only warns the owner.
    WarnOnly,
    /// Permissionless protection instructions may act.
    Protect,
}

/// What to reduce first when a transfer between venues cannot fix the lending venue.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DeleverageOrder {
    /// Close part of the trading positions first, freeing margin to repay debt.
    TradingFirst,
    /// Sell part of the lending collateral first to repay debt.
    LendingFirst,
}

/// Band for the trading venue, as `equity / maintenance`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TradingBand {
    /// Below this the account tops up margin (or reduces positions).
    pub min: Bps,
    /// Top-ups and reductions aim here; transfers out never go below it.
    pub target: Bps,
    /// Above this, excess margin may return to the lending venue.
    pub max: Bps,
}

/// Band for the lending venue, as `debt / liquidation_debt`, plus the borrow cap.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct LendingBand {
    /// Repayments aim here.
    pub target: Bps,
    /// Above this the account repays debt (or reduces).
    pub trigger: Bps,
    /// Hard cap on debt as LTV of collateral; never borrow above it, even to protect.
    pub borrow_cap_ltv: Bps,
}

/// Owner settings that drive every automatic decision.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Settings {
    /// Whether the autopilot may act.
    pub mode: Mode,
    /// Trading venue band.
    pub trading: TradingBand,
    /// Lending venue band and borrow cap.
    pub lending: LendingBand,
    /// Smallest excess worth moving back from the trading venue (withdrawals cost a fee).
    pub return_threshold: Usd,
    /// Slippage assumed and allowed for automatic reductions and swaps.
    pub max_slippage: Bps,
    /// Reduction order when transfers cannot fix the lending venue.
    pub deleverage_order: DeleverageOrder,
}

impl Settings {
    /// Checks that the settings are internally consistent.
    ///
    /// # Errors
    /// The first [`SettingsError`] found.
    pub fn validate(&self) -> Result<(), SettingsError> {
        let t = self.trading;
        if !(t.min.get() > BPS_ONE && t.min < t.target && t.target < t.max) {
            return Err(SettingsError::TradingBand);
        }
        let l = self.lending;
        if !(l.target.get() > 0 && l.target < l.trigger && l.trigger.get() < BPS_ONE) {
            return Err(SettingsError::LendingBand);
        }
        if !(l.borrow_cap_ltv.get() > 0 && l.borrow_cap_ltv.get() < BPS_ONE) {
            return Err(SettingsError::BorrowCap);
        }
        if self.max_slippage > MAX_SLIPPAGE {
            return Err(SettingsError::Slippage);
        }
        if self.return_threshold.is_negative() {
            return Err(SettingsError::ReturnThreshold);
        }
        Ok(())
    }

    /// True if moving from `self` to `new` increases risk in any respect.
    /// Such changes wait for the timelock; all others apply at once.
    ///
    /// Deliberately conservative: a change whose direction is ambiguous counts as risk-increasing.
    #[must_use]
    pub fn is_risk_increase_to(&self, new: &Self) -> bool {
        let (o, n) = (self, new);
        n.mode < o.mode
            || n.trading.min < o.trading.min
            || n.trading.target < o.trading.target
            // A lower max sends margin back sooner, leaving less on the trading venue.
            || n.trading.max < o.trading.max
            || n.lending.target > o.lending.target
            || n.lending.trigger > o.lending.trigger
            || n.lending.borrow_cap_ltv > o.lending.borrow_cap_ltv
            // A lower threshold means more frequent transfers out of the trading venue.
            || n.return_threshold < o.return_threshold
            || n.max_slippage > o.max_slippage
            || n.deleverage_order != o.deleverage_order
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn sample() -> Settings {
        Settings {
            mode: Mode::Protect,
            trading: TradingBand {
                min: Bps::new(13_000),
                target: Bps::new(15_000),
                max: Bps::new(20_000),
            },
            lending: LendingBand {
                target: Bps::new(7_000),
                trigger: Bps::new(8_500),
                borrow_cap_ltv: Bps::new(5_000),
            },
            return_threshold: Usd::from_micros(500_000_000),
            max_slippage: Bps::new(50),
            deleverage_order: DeleverageOrder::TradingFirst,
        }
    }

    #[test]
    fn sample_is_valid() {
        assert_eq!(sample().validate(), Ok(()));
    }

    #[test]
    fn rejects_inconsistent_bands() {
        let mut s = sample();
        s.trading.min = Bps::new(10_000);
        assert_eq!(s.validate(), Err(SettingsError::TradingBand));

        let mut s = sample();
        s.lending.trigger = s.lending.target;
        assert_eq!(s.validate(), Err(SettingsError::LendingBand));

        let mut s = sample();
        s.lending.borrow_cap_ltv = Bps::ONE;
        assert_eq!(s.validate(), Err(SettingsError::BorrowCap));

        let mut s = sample();
        s.max_slippage = Bps::new(1_001);
        assert_eq!(s.validate(), Err(SettingsError::Slippage));

        let mut s = sample();
        s.return_threshold = Usd::from_micros(-1);
        assert_eq!(s.validate(), Err(SettingsError::ReturnThreshold));
    }

    #[test]
    fn no_change_is_not_a_risk_increase() {
        assert!(!sample().is_risk_increase_to(&sample()));
    }

    /// Threat: T-53.
    #[test]
    fn risk_direction_per_field() {
        let base = sample();
        let riskier: [fn(&mut Settings); 10] = [
            |s| s.mode = Mode::WarnOnly,
            |s| s.trading.min = Bps::new(12_000),
            |s| s.trading.target = Bps::new(14_000),
            |s| s.trading.max = Bps::new(19_000),
            |s| s.lending.target = Bps::new(7_500),
            |s| s.lending.trigger = Bps::new(9_000),
            |s| s.lending.borrow_cap_ltv = Bps::new(6_000),
            |s| s.return_threshold = Usd::from_micros(1),
            |s| s.max_slippage = Bps::new(100),
            |s| s.deleverage_order = DeleverageOrder::LendingFirst,
        ];
        for change in riskier {
            let mut s = base;
            change(&mut s);
            assert!(base.is_risk_increase_to(&s), "{s:?}");
        }
        let safer: [fn(&mut Settings); 4] = [
            |s| s.trading.min = Bps::new(14_000),
            |s| s.lending.trigger = Bps::new(8_000),
            |s| s.lending.borrow_cap_ltv = Bps::new(4_000),
            |s| s.max_slippage = Bps::new(10),
        ];
        for change in safer {
            let mut s = base;
            change(&mut s);
            assert!(!base.is_risk_increase_to(&s), "{s:?}");
        }
    }
}
