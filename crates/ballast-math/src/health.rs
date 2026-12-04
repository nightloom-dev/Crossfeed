//! Venue health in one scale (micro-USD), as each venue itself computes it.
//!
//! Adapters fill these from venue state (e.g. a refreshed Kamino obligation,
//! Phoenix's own margin view). This crate never re-derives a venue's risk model.

use crate::MathError;
use crate::units::{BPS_ONE_I, Bps, Divisor, Rounding, Usd, div_round};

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
    #[must_use]
    pub fn is_above(&self, ratio: Bps) -> bool {
        self.debt.times(Bps::ONE) > self.liquidation_debt.times(ratio)
    }

    /// True if the debt is strictly above `cap_ltv` × collateral: beyond the owner's borrow
    /// cap. The limit is the one [`Self::borrow_capacity`] borrows up to, so a borrow of all
    /// the capacity is never above it.
    #[must_use]
    pub fn is_above_cap(&self, cap_ltv: Bps) -> bool {
        self.debt.times(Bps::ONE) > self.collateral.times(cap_ltv)
    }

    /// The largest debt that keeps `debt / liquidation_debt` at or below `ratio`: between
    /// zero and 2^82.
    fn debt_limit_at(&self, ratio: Bps) -> i128 {
        div_round(
            self.liquidation_debt.times(ratio),
            Divisor::BPS,
            Rounding::Down,
        )
    }

    /// Debt to repay so that `debt / liquidation_debt` is at or below `ratio`. Zero if it already is.
    #[must_use]
    pub fn excess_debt_over(&self, ratio: Bps) -> Usd {
        // Both sides are below 2^82; the excess is at most the debt, so it fits.
        let excess = self.debt.wide().strict_sub(self.debt_limit_at(ratio));
        Usd::saturating_from_wide(excess).positive_part()
    }

    /// How much more can be borrowed without exceeding any of: the venue's own
    /// borrow limit, the owner's borrow cap (as LTV of collateral), and the
    /// danger trigger. Zero if any limit is already reached.
    #[must_use]
    pub fn borrow_capacity(&self, cap_ltv: Bps, trigger: Bps) -> Usd {
        let by_cap = div_round(self.collateral.times(cap_ltv), Divisor::BPS, Rounding::Down);
        let by_trigger = self.debt_limit_at(trigger);
        // The limit is between zero and the allowed debt, so the room fits.
        let limit = self.allowed_debt.wide().min(by_cap).min(by_trigger);
        Usd::saturating_from_wide(limit.strict_sub(self.debt.wide())).positive_part()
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

    /// The health once `amount` has left the account: equity and what can be withdrawn
    /// fall by it, the requirements stay. A venue that queues a withdrawal keeps the
    /// collateral until it pays, so a queued withdrawal is counted with this before it is
    /// paid.
    ///
    /// # Errors
    /// [`MathError::NegativeValue`] if `amount` is negative; [`MathError::Overflow`] if the
    /// equity left is too low for a [`Usd`].
    pub fn after_withdrawal(&self, amount: Usd) -> Result<Self, MathError> {
        let amount = amount.ensure_non_negative()?;
        // Both are between zero and 2^63, so the difference fits, and it is floored at zero.
        let withdrawable = self.withdrawable.wide().strict_sub(amount.wide());
        Ok(Self {
            equity: self.equity.checked_sub(amount)?,
            withdrawable: Usd::saturating_from_wide(withdrawable).positive_part(),
            ..*self
        })
    }

    /// Equity needed to hold `ratio` × maintenance, rounded up: between zero and 2^82.
    fn required_at(&self, ratio: Bps) -> i128 {
        div_round(self.maintenance.times(ratio), Divisor::BPS, Rounding::Up)
    }

    /// True if `equity / maintenance` is strictly below `ratio`.
    /// Without open requirements the account is never below.
    #[must_use]
    pub fn is_below(&self, ratio: Bps) -> bool {
        if self.maintenance == Usd::ZERO {
            return false;
        }
        self.equity.times(Bps::ONE) < self.maintenance.times(ratio)
    }

    /// True if `equity / maintenance` is strictly above `ratio`.
    /// Without open requirements, any positive equity is above.
    #[must_use]
    pub fn is_above(&self, ratio: Bps) -> bool {
        if self.maintenance == Usd::ZERO {
            return self.equity.is_positive();
        }
        self.equity.times(Bps::ONE) > self.maintenance.times(ratio)
    }

    /// Deposit needed to bring equity up to `ratio` × maintenance. Zero if already there.
    ///
    /// # Errors
    /// [`MathError::Overflow`] if the deposit is too large for a [`Usd`].
    pub fn shortfall_to(&self, ratio: Bps) -> Result<Usd, MathError> {
        // The requirement is below 2^82 and the equity 2^63 in magnitude.
        let short = self.required_at(ratio).strict_sub(self.equity.wide());
        Usd::from_wide(short.max(0))
    }

    /// Equity above `ratio` × maintenance that can leave without dropping below it,
    /// also capped by what the venue lets withdraw now. Zero if none.
    #[must_use]
    pub fn free_above(&self, ratio: Bps) -> Usd {
        // The requirement is below 2^82 and the equity 2^63 in magnitude; what is free
        // is between zero and what the venue lets withdraw, so it fits.
        let free = self.equity.wide().strict_sub(self.required_at(ratio));
        let free = free.min(self.withdrawable.wide()).max(0);
        Usd::saturating_from_wide(free)
    }

    /// Margin above the initial requirement that the venue does not let withdraw now
    /// (for example, profit it has not settled yet). Zero if the venue lets withdraw
    /// everything above the initial requirement.
    pub(crate) fn locked(&self) -> Usd {
        // Below 2^64 in magnitude, and the result is between zero and the equity, so
        // it fits.
        let above_initial = self.equity.wide().strict_sub(self.initial.wide()).max(0);
        let locked = above_initial.strict_sub(self.withdrawable.wide()).max(0);
        Usd::saturating_from_wide(locked)
    }

    /// Smallest fraction of every position to close so that afterwards
    /// `equity >= ratio × maintenance`.
    ///
    /// Assumes requirements shrink pro rata with the positions and closing costs
    /// `slippage` of the closed notional. Returns `None` if no fraction reaches the
    /// ratio, `Some(Bps::ZERO)` if nothing needs closing.
    #[must_use]
    pub fn reduction_to_ratio(&self, ratio: Bps, slippage: Bps) -> Option<Bps> {
        let requirement = self.maintenance.times(ratio);
        smallest_fraction(&[self.after_closing(requirement, 0, slippage)])
    }

    /// Smallest fraction of every position to close so that afterwards `amount` can be
    /// withdrawn and the account still holds `ratio × maintenance`.
    ///
    /// Withdrawals are gated by the initial requirement, so the equity left must also
    /// cover it, and margin the venue keeps [locked](Self::locked) is assumed to stay
    /// locked. Same assumptions and return values as [`Self::reduction_to_ratio`].
    #[must_use]
    pub fn reduction_to_free(&self, ratio: Bps, amount: Usd, slippage: Bps) -> Option<Bps> {
        smallest_fraction(&self.free_conditions(ratio, amount, slippage))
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
    /// [`MathError::Overflow`] if what the best share leaves the account short is too
    /// large for a [`Usd`].
    pub fn max_free(&self, ratio: Bps, slippage: Bps) -> Result<(Bps, Usd), MathError> {
        let [by_ratio, by_initial] = self.free_conditions(ratio, Usd::ZERO, slippage);
        let (fraction, freed) = most_freed(by_ratio, by_initial);
        Ok((fraction, Usd::from_wide(freed)?))
    }

    /// Conditions for withdrawing `amount` after closing: the account holds the ratio,
    /// and the equity left covers the initial requirement plus locked margin.
    fn free_conditions(&self, ratio: Bps, amount: Usd, slippage: Bps) -> [Condition; 2] {
        let locked_too = amount.wide().strict_add(self.locked().wide());
        [
            self.after_closing(self.maintenance.times(ratio), amount.wide(), slippage),
            self.after_closing(self.initial.times(Bps::ONE), locked_too, slippage),
        ]
    }

    /// The condition `equity − f × notional × slippage − (1 − f) × requirement >= amount`
    /// on the closed fraction `f`, where `requirement` is scaled by basis points
    /// (a ratio times a requirement, below 2^95) and `amount` is below 2^64 in magnitude.
    fn after_closing(&self, requirement: i128, amount: i128, slippage: Bps) -> Condition {
        // Multiplied by 1e4, with f in [0, 1] and R the scaled requirement:
        //   1e4·E − f·N·S − (1 − f)·R >= 1e4·A
        //   f·(R − N·S) >= 1e4·(A − E) + R
        // |A − E| < 2^65, so the need is below 2^96 in magnitude; R and N·S are below
        // 2^95, and so is the gain.
        Condition {
            need: amount
                .strict_sub(self.equity.wide())
                .strict_mul(BPS_ONE_I)
                .strict_add(requirement),
            gain: requirement.strict_sub(self.notional.times(slippage)),
        }
    }
}

/// `f × gain >= need` for the closed fraction `f` in `[0, 1]`.
///
/// `gain` is what closing everything releases net of its cost. It can be negative when
/// closing costs more than it releases; such a condition only gets harder as more closes.
/// [`TradingHealth::after_closing`] makes every condition, so `need` is below 2^96 and
/// `gain` below 2^95 in magnitude.
#[derive(Clone, Copy, Debug)]
struct Condition {
    need: i128,
    gain: i128,
}

impl Condition {
    /// How much more `need` the condition could take at the share `f`, in micro-dollars
    /// times 1e8: `f·gain − 1e4·need`. Below 2^110 in magnitude, as `f` is at most 1e4.
    fn margin(self, f: Bps) -> i128 {
        f.wide()
            .strict_mul(self.gain)
            .strict_sub(self.need.strict_mul(BPS_ONE_I))
    }
}

/// The smallest fraction, in whole basis points, that meets every condition, if any does.
fn smallest_fraction(conditions: &[Condition]) -> Option<Bps> {
    // Conditions that closing helps give lower bounds; the largest is the candidate.
    // Below 2^110 in magnitude: the need times 1e4, over a gain of at least one.
    let candidate = conditions
        .iter()
        .filter_map(|c| {
            let gain = Divisor::new(c.gain)?;
            Some(div_round(c.need.strict_mul(BPS_ONE_I), gain, Rounding::Up))
        })
        .fold(0, i128::max);
    // Above one whole: even closing everything is not enough.
    let fraction = Bps::share(candidate)?;
    // The others only get harder as more closes: if the smallest candidate misses one,
    // so does every larger fraction.
    conditions
        .iter()
        .all(|c| c.margin(fraction) >= 0)
        .then_some(fraction)
}

/// The fraction where the smaller of two conditions' margins is largest (the smallest
/// such fraction on ties), and that margin in micro-dollars, rounded down.
fn most_freed(a: Condition, b: Condition) -> (Bps, i128) {
    // Both margins are linear in the fraction, so their minimum peaks at an end of
    // [0, 1e4] or next to where the lines cross.
    let margin = |f: Bps| a.margin(f).min(b.margin(f));
    let mut best = (Bps::ZERO, margin(Bps::ZERO));
    // Without a crossing, only the far end is left to try (repeats are harmless).
    let mut candidates = [BPS_ONE_I; 3];
    // The difference of two gains is below 2^96, of two needs times 1e4 below 2^110.
    let slope = a.gain.strict_sub(b.gain);
    if let Some(divisor) = Divisor::new(slope.strict_abs()) {
        // f·(gain_a − gain_b) = 1e4·(need_a − need_b)
        let mut cross = a.need.strict_sub(b.need).strict_mul(BPS_ONE_I);
        if slope < 0 {
            cross = cross.strict_neg();
        }
        let below = div_round(cross, divisor, Rounding::Down);
        candidates = [BPS_ONE_I, below, below.strict_add(1)];
    }
    for f in candidates.into_iter().filter_map(Bps::share) {
        let value = margin(f);
        if value > best.1 || (value == best.1 && f < best.0) {
            best = (f, value);
        }
    }
    (
        best.0,
        div_round(best.1, Divisor::BPS_SQUARED, Rounding::Down),
    )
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
        assert!(!l.is_above(Bps::new(8_500)));
        // Cap 50% LTV -> limit $5k; trigger 85% of $8k -> $6.8k; allowed $6.7k.
        assert_eq!(
            l.borrow_capacity(Bps::new(5_000), Bps::new(8_500)),
            usd(2_000)
        );
        assert_eq!(l.excess_debt_over(Bps::new(2_500)), usd(1_000));
        assert_eq!(l.excess_debt_over(Bps::new(5_000)), Usd::ZERO);
    }

    #[test]
    fn debt_without_collateral_is_always_above() {
        let l = LendingHealth::new(Usd::ZERO, usd(1), Usd::ZERO, Usd::ZERO).unwrap();
        assert!(l.is_above(Bps::new(9_999)));
        assert!(l.is_above_cap(Bps::new(9_999)));
    }

    #[test]
    fn the_cap_is_a_share_of_the_collateral() {
        // $10k collateral, cap 50%: up to $5k of debt is within it.
        let at = |debt: Usd| LendingHealth::new(usd(10_000), debt, usd(6_700), usd(8_000)).unwrap();
        assert!(!at(Usd::ZERO).is_above_cap(Bps::new(5_000)));
        assert!(!at(usd(5_000)).is_above_cap(Bps::new(5_000)));
        assert!(at(Usd::from_micros(5_000_000_001)).is_above_cap(Bps::new(5_000)));
        // A borrow of all the capacity the cap leaves stays within it.
        let l = at(usd(3_000));
        let full = l.borrow_capacity(Bps::new(5_000), Bps::new(9_999));
        assert!(!at(usd(3_000).checked_add(full).unwrap()).is_above_cap(Bps::new(5_000)));
        // Nothing borrowed is within any cap, even none.
        assert!(
            !LendingHealth::new(Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO)
                .unwrap()
                .is_above_cap(Bps::ZERO)
        );
    }

    #[test]
    fn trading_ratio_shortfall_and_free() {
        // $1k equity, $800 maintenance -> 125%.
        let t = TradingHealth::new(usd(1_000), usd(800), usd(1_600), usd(16_000), usd(0)).unwrap();
        assert!(t.is_below(Bps::new(13_000)));
        assert!(!t.is_below(Bps::new(12_500)));
        assert_eq!(t.shortfall_to(Bps::new(15_000)).unwrap(), usd(200));
        // Nothing withdrawable -> nothing free even above the ratio.
        assert_eq!(t.free_above(Bps::new(10_000)), Usd::ZERO);
    }

    #[test]
    fn a_withdrawal_takes_equity_and_what_can_be_withdrawn() {
        let t = TradingHealth::new(usd(1_000), usd(100), usd(200), usd(2_000), usd(800)).unwrap();
        let after = t.after_withdrawal(usd(300)).unwrap();
        assert_eq!(
            after,
            TradingHealth::new(usd(700), usd(100), usd(200), usd(2_000), usd(500)).unwrap()
        );
        // More than the venue lets withdraw leaves nothing to withdraw, not less than nothing.
        let after = t.after_withdrawal(usd(900)).unwrap();
        assert_eq!(
            (after.equity(), after.withdrawable()),
            (usd(100), Usd::ZERO)
        );
        assert_eq!(t.after_withdrawal(Usd::ZERO).unwrap(), t);
        // Ten times the maintenance is 1000%; after the withdrawal, 700%.
        assert!(!t.is_below(Bps::new(100_000)));
        assert!(
            t.after_withdrawal(usd(300))
                .unwrap()
                .is_below(Bps::new(70_001))
        );
    }

    #[test]
    fn a_withdrawal_is_never_negative_nor_beyond_the_range() {
        let t = TradingHealth::new(usd(1), usd(1), usd(1), usd(1), usd(1)).unwrap();
        assert_eq!(t.after_withdrawal(usd(-1)), Err(MathError::NegativeValue));
        let deep = TradingHealth::new(
            Usd::from_micros(i64::MIN + 1),
            Usd::ZERO,
            Usd::ZERO,
            Usd::ZERO,
            Usd::ZERO,
        )
        .unwrap();
        assert_eq!(
            deep.after_withdrawal(Usd::from_micros(2)),
            Err(MathError::Overflow)
        );
    }

    #[test]
    fn no_positions_is_never_in_danger() {
        let t = TradingHealth::new(usd(-5), Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO).unwrap();
        assert!(!t.is_below(Bps::new(15_000)));
        // Without requirements, any positive equity counts as above any ratio.
        assert!(!t.is_above(Bps::new(15_000)));
        let t = TradingHealth::new(usd(1), Usd::ZERO, Usd::ZERO, Usd::ZERO, Usd::ZERO).unwrap();
        assert!(t.is_above(Bps::new(u32::MAX)));
    }

    #[test]
    fn reduction_reaches_target() {
        // E=$1k, M=$800, N=$16k, target 150%, slippage 0.5%.
        let t = TradingHealth::new(usd(1_000), usd(800), usd(1_600), usd(16_000), usd(0)).unwrap();
        let f = t
            .reduction_to_ratio(Bps::new(15_000), Bps::new(50))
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
            t.reduction_to_free(ratio, usd(1_600), slippage),
            Some(Bps::new(7_895))
        );
        // Freeing what is already withdrawable needs no closing.
        assert_eq!(
            t.reduction_to_free(ratio, usd(100), slippage),
            Some(Bps::ZERO)
        );
        // Closing everything frees at most 2100 − 100 = $2000.
        assert_eq!(t.reduction_to_free(ratio, usd(2_001), slippage), None);
    }

    #[test]
    fn smallest_fraction_respects_upper_bounds() {
        let helps = Condition { need: 1, gain: 2 }; // f >= 50%
        let wide_cap = Condition { need: -3, gain: -4 }; // f <= 75%
        let tight_cap = Condition { need: -1, gain: -4 }; // f <= 25%
        assert_eq!(smallest_fraction(&[helps]), Some(Bps::new(5_000)));
        assert_eq!(smallest_fraction(&[helps, wide_cap]), Some(Bps::new(5_000)));
        assert_eq!(smallest_fraction(&[helps, tight_cap]), None);
        assert_eq!(smallest_fraction(&[tight_cap]), Some(Bps::ZERO));
        // Closing helps but not enough even in full.
        assert_eq!(smallest_fraction(&[Condition { need: 3, gain: 2 }]), None);
    }

    /// Conditions at the ends of their bounds (`need` below 2^96, `gain` below 2^95 in
    /// magnitude): the arithmetic on them is exact, so nothing here may stop.
    #[test]
    fn conditions_at_their_bounds_are_exact() {
        let need = 1_i128.strict_shl(96).strict_sub(1);
        let gain = 1_i128.strict_shl(95).strict_sub(1);
        let mut conditions = [Condition { need: 0, gain: 0 }; 9];
        for (at, c) in conditions.iter_mut().enumerate() {
            let [n, g] = [at.div_euclid(3), at.rem_euclid(3)].map(|i| [-1, 0, 1][i]);
            *c = Condition {
                need: need.strict_mul(n),
                gain: gain.strict_mul(g),
            };
        }
        for a in conditions {
            for b in conditions {
                if let Some(fraction) = smallest_fraction(&[a, b]) {
                    assert!(fraction <= Bps::ONE);
                }
                let (fraction, _) = most_freed(a, b);
                assert!(fraction <= Bps::ONE);
            }
        }
    }

    #[test]
    fn locked_margin_stays_locked() {
        // $500 above the initial requirement, but the venue lets withdraw only $200.
        let t =
            TradingHealth::new(usd(1_500), usd(500), usd(1_000), usd(10_000), usd(200)).unwrap();
        assert_eq!(t.locked(), usd(300));
        let (ratio, slippage) = (Bps::new(15_000), Bps::new(0));
        // Freeing $700 needs 1500 − (1 − f)·1000 >= 700 + 300 -> f >= 50%.
        assert_eq!(
            t.reduction_to_free(ratio, usd(700), slippage),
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
