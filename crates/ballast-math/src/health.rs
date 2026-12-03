//! Venue health in one scale (micro-USD), as each venue itself computes it.
//!
//! Adapters fill these from venue state (e.g. a refreshed Kamino obligation,
//! Phoenix's own margin view). This crate never re-derives a venue's risk model.

use crate::MathError;
use crate::units::{BPS_ONE_I, Bps, Rounding, Usd, add, div_round, mul, sub};

/// A position on a lending venue (for example, a Kamino obligation).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LendingHealth {
    collateral: Usd,
    debt: Usd,
    allowed_debt: Usd,
    liquidation_debt: Usd,
}

impl LendingHealth {
    /// Builds lending health from venue values.
    ///
    /// - `collateral`: market value of deposits.
    /// - `debt`: debt value as the venue weighs it for risk (borrow-factor adjusted).
    /// - `allowed_debt`: the debt limit for new borrows (deposits × max LTV).
    /// - `liquidation_debt`: the debt at which liquidation becomes possible
    ///   (deposits × liquidation threshold).
    ///
    /// # Errors
    /// [`MathError::NegativeValue`] if any value is negative.
    pub fn new(
        collateral: Usd,
        debt: Usd,
        allowed_debt: Usd,
        liquidation_debt: Usd,
    ) -> Result<Self, MathError> {
        Ok(Self {
            collateral: collateral.ensure_non_negative()?,
            debt: debt.ensure_non_negative()?,
            allowed_debt: allowed_debt.ensure_non_negative()?,
            liquidation_debt: liquidation_debt.ensure_non_negative()?,
        })
    }

    /// Market value of deposits.
    #[must_use]
    pub const fn collateral(&self) -> Usd {
        self.collateral
    }

    /// Risk-weighted debt value.
    #[must_use]
    pub const fn debt(&self) -> Usd {
        self.debt
    }

    /// Debt limit for new borrows.
    #[must_use]
    pub const fn allowed_debt(&self) -> Usd {
        self.allowed_debt
    }

    /// Debt at which liquidation becomes possible.
    #[must_use]
    pub const fn liquidation_debt(&self) -> Usd {
        self.liquidation_debt
    }

    /// True if `debt / liquidation_debt` is strictly above `ratio`.
    /// Debt without any liquidation headroom counts as above any ratio.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn is_above(&self, ratio: Bps) -> Result<bool, MathError> {
        Ok(mul(self.debt.wide(), BPS_ONE_I)? > mul(ratio.wide(), self.liquidation_debt.wide())?)
    }

    /// The largest debt that keeps `debt / liquidation_debt` at or below `ratio`.
    fn debt_limit_at(&self, ratio: Bps) -> Result<i128, MathError> {
        div_round(
            mul(ratio.wide(), self.liquidation_debt.wide())?,
            BPS_ONE_I,
            Rounding::Down,
        )
    }

    /// Debt to repay so that `debt / liquidation_debt` is at or below `ratio`. Zero if it already is.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn excess_debt_over(&self, ratio: Bps) -> Result<Usd, MathError> {
        let excess = sub(self.debt.wide(), self.debt_limit_at(ratio)?)?;
        Usd::from_wide(excess.max(0))
    }

    /// How much more can be borrowed without exceeding any of: the venue's own
    /// borrow limit, the owner's borrow cap (as LTV of collateral), and the
    /// danger trigger. Zero if any limit is already reached.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn borrow_capacity(&self, cap_ltv: Bps, trigger: Bps) -> Result<Usd, MathError> {
        let by_cap = div_round(
            mul(cap_ltv.wide(), self.collateral.wide())?,
            BPS_ONE_I,
            Rounding::Down,
        )?;
        let by_trigger = self.debt_limit_at(trigger)?;
        let limit = self.allowed_debt.wide().min(by_cap).min(by_trigger);
        Usd::from_wide(sub(limit, self.debt.wide())?.max(0))
    }
}

/// An account on a trading venue (for example, a Phoenix trader account).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TradingHealth {
    equity: Usd,
    maintenance: Usd,
    initial: Usd,
    notional: Usd,
    withdrawable: Usd,
}

impl TradingHealth {
    /// Builds trading health from venue values.
    ///
    /// - `equity`: collateral plus unrealized `PnL`, as the venue values it. May be negative.
    /// - `maintenance`: margin below which the venue starts liquidating.
    /// - `initial`: margin required to open positions.
    /// - `notional`: total absolute notional of open positions (used to price reductions).
    /// - `withdrawable`: what the venue lets withdraw right now.
    ///
    /// # Errors
    /// [`MathError::NegativeValue`] if any value other than equity is negative.
    pub fn new(
        equity: Usd,
        maintenance: Usd,
        initial: Usd,
        notional: Usd,
        withdrawable: Usd,
    ) -> Result<Self, MathError> {
        Ok(Self {
            equity,
            maintenance: maintenance.ensure_non_negative()?,
            initial: initial.ensure_non_negative()?,
            notional: notional.ensure_non_negative()?,
            withdrawable: withdrawable.ensure_non_negative()?,
        })
    }

    /// Account value including unrealized `PnL`.
    #[must_use]
    pub const fn equity(&self) -> Usd {
        self.equity
    }

    /// Maintenance margin requirement.
    #[must_use]
    pub const fn maintenance(&self) -> Usd {
        self.maintenance
    }

    /// Initial margin requirement.
    #[must_use]
    pub const fn initial(&self) -> Usd {
        self.initial
    }

    /// Total absolute notional of open positions.
    #[must_use]
    pub const fn notional(&self) -> Usd {
        self.notional
    }

    /// What can be withdrawn right now.
    #[must_use]
    pub const fn withdrawable(&self) -> Usd {
        self.withdrawable
    }

    /// Equity needed to hold `ratio` × maintenance, rounded up.
    fn required_at(&self, ratio: Bps) -> Result<i128, MathError> {
        div_round(
            mul(ratio.wide(), self.maintenance.wide())?,
            BPS_ONE_I,
            Rounding::Up,
        )
    }

    /// True if `equity / maintenance` is strictly below `ratio`.
    /// Without open requirements the account is never below.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn is_below(&self, ratio: Bps) -> Result<bool, MathError> {
        if self.maintenance == Usd::ZERO {
            return Ok(false);
        }
        Ok(mul(self.equity.wide(), BPS_ONE_I)? < mul(ratio.wide(), self.maintenance.wide())?)
    }

    /// True if `equity / maintenance` is strictly above `ratio`.
    /// Without open requirements, any positive equity is above.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn is_above(&self, ratio: Bps) -> Result<bool, MathError> {
        if self.maintenance == Usd::ZERO {
            return Ok(self.equity.is_positive());
        }
        Ok(mul(self.equity.wide(), BPS_ONE_I)? > mul(ratio.wide(), self.maintenance.wide())?)
    }

    /// Deposit needed to bring equity up to `ratio` × maintenance. Zero if already there.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn shortfall_to(&self, ratio: Bps) -> Result<Usd, MathError> {
        let short = sub(self.required_at(ratio)?, self.equity.wide())?;
        Usd::from_wide(short.max(0))
    }

    /// Equity above `ratio` × maintenance that can leave without dropping below it,
    /// also capped by what the venue lets withdraw now. Zero if none.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn free_above(&self, ratio: Bps) -> Result<Usd, MathError> {
        let free = sub(self.equity.wide(), self.required_at(ratio)?)?;
        let free = free.min(self.withdrawable.wide()).max(0);
        Usd::from_wide(free)
    }

    /// Margin above the initial requirement that the venue does not let withdraw now
    /// (for example, profit it has not settled yet). Zero if the venue lets withdraw
    /// everything above the initial requirement.
    pub(crate) fn locked(&self) -> Result<Usd, MathError> {
        let above_initial = self.equity.checked_sub(self.initial)?.positive_part();
        Ok(above_initial
            .checked_sub(self.withdrawable)?
            .positive_part())
    }

    /// Smallest fraction of every position to close so that afterwards
    /// `equity >= ratio × maintenance`.
    ///
    /// Assumes requirements shrink pro rata with the positions and closing costs
    /// `slippage` of the closed notional. Returns `None` if no fraction reaches the
    /// ratio, `Some(Bps::ZERO)` if nothing needs closing.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn reduction_to_ratio(&self, ratio: Bps, slippage: Bps) -> Result<Option<Bps>, MathError> {
        let requirement = mul(ratio.wide(), self.maintenance.wide())?;
        smallest_fraction(&[self.after_closing(requirement, Usd::ZERO, slippage)?])
    }

    /// Smallest fraction of every position to close so that afterwards `amount` can be
    /// withdrawn and the account still holds `ratio × maintenance`.
    ///
    /// Withdrawals are gated by the initial requirement, so the equity left must also
    /// cover it, and margin the venue keeps [locked](Self::locked) is assumed to stay
    /// locked. Same assumptions and return values as [`Self::reduction_to_ratio`].
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn reduction_to_free(
        &self,
        ratio: Bps,
        amount: Usd,
        slippage: Bps,
    ) -> Result<Option<Bps>, MathError> {
        smallest_fraction(&self.free_conditions(ratio, amount, slippage)?)
    }

    /// The share of every position to close that frees the most for withdrawal while
    /// the account still holds `ratio × maintenance`, and how much it frees (negative if
    /// even the best share leaves the account short).
    ///
    /// Usually that share is everything, but not when closing costs more than it
    /// releases. Same assumptions as [`Self::reduction_to_free`]; among equally good
    /// shares, the smallest.
    ///
    /// # Errors
    /// [`MathError::Overflow`] on extreme values.
    pub fn max_free(&self, ratio: Bps, slippage: Bps) -> Result<(Bps, Usd), MathError> {
        let [by_ratio, by_initial] = self.free_conditions(ratio, Usd::ZERO, slippage)?;
        let (fraction, freed) = most_freed(by_ratio, by_initial)?;
        let fraction = u32::try_from(fraction).map_err(|_| MathError::Overflow)?;
        Ok((Bps::new(fraction), Usd::from_wide(freed)?))
    }

    /// Conditions for withdrawing `amount` after closing: the account holds the ratio,
    /// and the equity left covers the initial requirement plus locked margin.
    fn free_conditions(
        &self,
        ratio: Bps,
        amount: Usd,
        slippage: Bps,
    ) -> Result<[Condition; 2], MathError> {
        let by_ratio = mul(ratio.wide(), self.maintenance.wide())?;
        let by_initial = mul(BPS_ONE_I, self.initial.wide())?;
        Ok([
            self.after_closing(by_ratio, amount, slippage)?,
            self.after_closing(by_initial, amount.checked_add(self.locked()?)?, slippage)?,
        ])
    }

    /// The condition `equity − f × notional × slippage − (1 − f) × requirement >= amount`
    /// on the closed fraction `f`, where `requirement` is scaled by basis points
    /// (a ratio times a requirement).
    fn after_closing(
        &self,
        requirement: i128,
        amount: Usd,
        slippage: Bps,
    ) -> Result<Condition, MathError> {
        // Multiplied by 1e4, with f in [0, 1] and R the scaled requirement:
        //   1e4·E − f·N·S − (1 − f)·R >= 1e4·A
        //   f·(R − N·S) >= 1e4·(A − E) + R
        Ok(Condition {
            need: add(
                mul(BPS_ONE_I, sub(amount.wide(), self.equity.wide())?)?,
                requirement,
            )?,
            gain: sub(requirement, mul(self.notional.wide(), slippage.wide())?)?,
        })
    }
}

/// `f × gain >= need` for the closed fraction `f` in `[0, 1]`.
///
/// `gain` is what closing everything releases net of its cost. It can be negative when
/// closing costs more than it releases; such a condition only gets harder as more closes.
#[derive(Clone, Copy, Debug)]
struct Condition {
    need: i128,
    gain: i128,
}

/// The smallest fraction, in whole basis points, that meets every condition, if any does.
fn smallest_fraction(conditions: &[Condition]) -> Result<Option<Bps>, MathError> {
    // Conditions that closing helps give lower bounds; the largest is the candidate.
    let mut fraction = 0;
    for c in conditions.iter().filter(|c| c.gain > 0) {
        fraction = fraction.max(div_round(mul(c.need, BPS_ONE_I)?, c.gain, Rounding::Up)?);
    }
    if fraction > BPS_ONE_I {
        return Ok(None);
    }
    // The others only get harder as more closes: if the smallest candidate misses one,
    // so does every larger fraction.
    for c in conditions {
        if mul(fraction, c.gain)? < mul(c.need, BPS_ONE_I)? {
            return Ok(None);
        }
    }
    let fraction = u32::try_from(fraction).map_err(|_| MathError::Overflow)?;
    Ok(Some(Bps::new(fraction)))
}

/// The fraction in whole basis points where the smaller of two conditions' margins is
/// largest (the smallest such fraction on ties), and that margin in micro-dollars,
/// rounded down. A condition's margin is how much more `need` it could take.
fn most_freed(a: Condition, b: Condition) -> Result<(i128, i128), MathError> {
    // At fraction f (in bps), a condition holds while 1e4·need <= f·gain, so the
    // margin is (f·gain − 1e4·need) / 1e8 micro-dollars. Both margins are linear in f,
    // so their minimum peaks at an end of [0, 1e4] or next to where the lines cross.
    let margin = |f: i128| -> Result<i128, MathError> {
        let of = |c: Condition| sub(mul(f, c.gain)?, mul(c.need, BPS_ONE_I)?);
        Ok(of(a)?.min(of(b)?))
    };
    let mut best = (0, margin(0)?);
    // Without a crossing, only the far end is left to try (repeats are harmless).
    let mut candidates = [BPS_ONE_I; 3];
    let slope = sub(a.gain, b.gain)?;
    if slope != 0 {
        // f·(gain_a − gain_b) = 1e4·(need_a − need_b)
        let mut cross = mul(sub(a.need, b.need)?, BPS_ONE_I)?;
        if slope < 0 {
            cross = cross.checked_neg().ok_or(MathError::Overflow)?;
        }
        let below = div_round(
            cross,
            slope.checked_abs().ok_or(MathError::Overflow)?,
            Rounding::Down,
        )?;
        candidates = [BPS_ONE_I, below, add(below, 1)?];
    }
    for f in candidates {
        if (0..=BPS_ONE_I).contains(&f) {
            let value = margin(f)?;
            if value > best.1 || (value == best.1 && f < best.0) {
                best = (f, value);
            }
        }
    }
    let freed = div_round(best.1, mul(BPS_ONE_I, BPS_ONE_I)?, Rounding::Down)?;
    Ok((best.0, freed))
}

/// The account's positions across venues. Version 1 holds one venue of each kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Portfolio {
    /// The lending venue position.
    pub lending: LendingHealth,
    /// The trading venue account.
    pub trading: TradingHealth,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars.checked_mul(1_000_000).unwrap())
    }

    #[test]
    fn lending_ratio_and_capacity() {
        // $10k collateral, $3k debt, max LTV 67%, liquidation 80%.
        let l = LendingHealth::new(usd(10_000), usd(3_000), usd(6_700), usd(8_000)).unwrap();
        assert!(!l.is_above(Bps::new(8_500)).unwrap());
        // Cap 50% LTV -> limit $5k; trigger 85% of $8k -> $6.8k; allowed $6.7k.
        assert_eq!(
            l.borrow_capacity(Bps::new(5_000), Bps::new(8_500)).unwrap(),
            usd(2_000)
        );
        assert_eq!(l.excess_debt_over(Bps::new(2_500)).unwrap(), usd(1_000));
        assert_eq!(l.excess_debt_over(Bps::new(5_000)).unwrap(), Usd::ZERO);
    }

    #[test]
    fn debt_without_collateral_is_always_above() {
        let l = LendingHealth::new(Usd::ZERO, usd(1), Usd::ZERO, Usd::ZERO).unwrap();
        assert!(l.is_above(Bps::new(9_999)).unwrap());
    }

    #[test]
    fn trading_ratio_shortfall_and_free() {
        // $1k equity, $800 maintenance -> 125%.
        let t = TradingHealth::new(usd(1_000), usd(800), usd(1_600), usd(16_000), usd(0)).unwrap();
        assert!(t.is_below(Bps::new(13_000)).unwrap());
        assert!(!t.is_below(Bps::new(12_500)).unwrap());
        assert_eq!(t.shortfall_to(Bps::new(15_000)).unwrap(), usd(200));
        // Nothing withdrawable -> nothing free even above the ratio.
        assert_eq!(t.free_above(Bps::new(10_000)).unwrap(), Usd::ZERO);
    }

    #[test]
    fn no_positions_is_never_in_danger() {
        let t = TradingHealth::new(usd(-5), Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO).unwrap();
        assert!(!t.is_below(Bps::new(15_000)).unwrap());
        // Without requirements, any positive equity counts as above any ratio.
        assert!(!t.is_above(Bps::new(15_000)).unwrap());
        let t = TradingHealth::new(usd(1), Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO).unwrap();
        assert!(t.is_above(Bps::new(u32::MAX)).unwrap());
    }

    #[test]
    fn reduction_reaches_target() {
        // E=$1k, M=$800, N=$16k, target 150%, slippage 0.5%.
        let t = TradingHealth::new(usd(1_000), usd(800), usd(1_600), usd(16_000), usd(0)).unwrap();
        let f = t
            .reduction_to_ratio(Bps::new(15_000), Bps::new(50))
            .unwrap()
            .unwrap();
        // need = 1e4·(0 - 1000) + 1.5·800·1e4 = 2e6 (in $·bps); gain = 1.2e7 - 8e5 = 1.12e7 (in $·bps)
        // f = 2e6 / 1.12e7 = 17.86% -> 1786 bps (rounded up)
        assert_eq!(f, Bps::new(1_786));
    }

    #[test]
    fn reduction_to_free_covers_the_initial_requirement() {
        // E=$2.1k, M=$1k, I=$2k, N=$20k, the venue lets withdraw $100 (= E − I).
        let t =
            TradingHealth::new(usd(2_100), usd(1_000), usd(2_000), usd(20_000), usd(100)).unwrap();
        let (ratio, slippage) = (Bps::new(15_000), Bps::new(50));
        // By the ratio alone: (1e4·(1600 − 2100) + 1.5e7) / (1.5e7 − 1e6) = 71.43% -> 7143.
        // By the initial requirement: (1e4·(1600 − 2100) + 2e7) / (2e7 − 1e6) = 78.95% -> 7895.
        assert_eq!(
            t.reduction_to_free(ratio, usd(1_600), slippage).unwrap(),
            Some(Bps::new(7_895))
        );
        // Freeing what is already withdrawable needs no closing.
        assert_eq!(
            t.reduction_to_free(ratio, usd(100), slippage).unwrap(),
            Some(Bps::ZERO)
        );
        // Closing everything frees at most 2100 − 100 = $2000.
        assert_eq!(
            t.reduction_to_free(ratio, usd(2_001), slippage).unwrap(),
            None
        );
    }

    #[test]
    fn smallest_fraction_respects_upper_bounds() {
        let helps = Condition { need: 1, gain: 2 }; // f >= 50%
        let wide_cap = Condition { need: -3, gain: -4 }; // f <= 75%
        let tight_cap = Condition { need: -1, gain: -4 }; // f <= 25%
        assert_eq!(smallest_fraction(&[helps]), Ok(Some(Bps::new(5_000))));
        assert_eq!(
            smallest_fraction(&[helps, wide_cap]),
            Ok(Some(Bps::new(5_000)))
        );
        assert_eq!(smallest_fraction(&[helps, tight_cap]), Ok(None));
        assert_eq!(smallest_fraction(&[tight_cap]), Ok(Some(Bps::ZERO)));
        // Closing helps but not enough even in full.
        assert_eq!(
            smallest_fraction(&[Condition { need: 3, gain: 2 }]),
            Ok(None)
        );
    }

    #[test]
    fn locked_margin_stays_locked() {
        // $500 above the initial requirement, but the venue lets withdraw only $200.
        let t =
            TradingHealth::new(usd(1_500), usd(500), usd(1_000), usd(10_000), usd(200)).unwrap();
        assert_eq!(t.locked().unwrap(), usd(300));
        let (ratio, slippage) = (Bps::new(15_000), Bps::new(0));
        // Freeing $700 needs 1500 − (1 − f)·1000 >= 700 + 300 -> f >= 50%.
        assert_eq!(
            t.reduction_to_free(ratio, usd(700), slippage).unwrap(),
            Some(Bps::new(5_000))
        );
    }

    #[test]
    fn max_free_is_usually_everything() {
        // Closing all costs $25 and releases every requirement; $100 stays locked.
        let t = TradingHealth::new(usd(600), usd(250), usd(500), usd(5_000), usd(0)).unwrap();
        assert_eq!(
            t.max_free(Bps::new(15_000), Bps::new(50)).unwrap(),
            (Bps::ONE, usd(475))
        );
    }

    #[test]
    fn max_free_with_parallel_conditions() {
        // The initial requirement equals 150% of maintenance, so both conditions are the
        // same line: closing everything frees the equity minus the $5 it costs.
        let t = TradingHealth::new(usd(1_000), usd(100), usd(150), usd(1_000), usd(850)).unwrap();
        assert_eq!(
            t.max_free(Bps::new(15_000), Bps::new(50)).unwrap(),
            (Bps::ONE, usd(995))
        );
    }

    #[test]
    fn max_free_peaks_early_when_closing_is_costly() {
        // Free after closing f: by the ratio 350 + 100·f, by the initial requirement
        // 800 − 400·f ($50 locked, closing all costs $1400). The minimum peaks at 90%.
        let t =
            TradingHealth::new(usd(1_850), usd(1_000), usd(1_000), usd(20_000), usd(800)).unwrap();
        assert_eq!(
            t.max_free(Bps::new(15_000), Bps::new(700)).unwrap(),
            (Bps::new(9_000), usd(440))
        );
        // When closing only hurts, the best is to close nothing.
        let t = TradingHealth::new(usd(3_000), usd(100), usd(100), usd(10_000), usd(300)).unwrap();
        assert_eq!(
            t.max_free(Bps::new(15_000), Bps::new(200)).unwrap(),
            (Bps::ZERO, usd(300))
        );
    }

    #[test]
    fn negative_inputs_are_rejected() {
        assert_eq!(
            LendingHealth::new(usd(-1), Usd::ZERO, Usd::ZERO, Usd::ZERO),
            Err(MathError::NegativeValue)
        );
        assert_eq!(
            TradingHealth::new(Usd::ZERO, usd(-1), Usd::ZERO, Usd::ZERO, Usd::ZERO),
            Err(MathError::NegativeValue)
        );
    }
}
