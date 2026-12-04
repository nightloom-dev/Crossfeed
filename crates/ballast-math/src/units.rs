//! Fixed-point units. All money is integer micro-dollars; all fractions are basis points.
//!
//! Arithmetic that some input can overflow is checked and returns [`MathError::Overflow`].
//! Arithmetic that no input can overflow, because the types of its operands bound them,
//! uses `strict_*` and says beside it why the result fits. Every division states its
//! rounding direction, and divides by a [`Divisor`], which is above zero by its type.

use crate::MathError;

/// Basis points in one whole (100%).
pub const BPS_ONE: u32 = 10_000;
/// [`BPS_ONE`] in wide arithmetic.
pub(crate) const BPS_ONE_I: i128 = 10_000;

/// A USD amount in micro-dollars (1e-6 USD), the same scale as USDC base units.
///
/// Signed, because a trading venue's equity can be negative after losses.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Usd(i64);

impl Usd {
    /// Zero dollars.
    pub const ZERO: Self = Self(0);

    /// Creates an amount from micro-dollars.
    #[must_use]
    pub const fn from_micros(micros: i64) -> Self {
        Self(micros)
    }

    /// The amount in micro-dollars.
    #[must_use]
    pub const fn micros(self) -> i64 {
        self.0
    }

    /// True if the amount is below zero.
    #[must_use]
    pub const fn is_negative(self) -> bool {
        self.0 < 0
    }

    /// True if the amount is above zero.
    #[must_use]
    pub const fn is_positive(self) -> bool {
        self.0 > 0
    }

    /// The amount if positive, otherwise zero.
    #[must_use]
    pub const fn positive_part(self) -> Self {
        if self.0 > 0 { self } else { Self::ZERO }
    }

    /// Checked addition.
    ///
    /// # Errors
    /// [`MathError::Overflow`] if the result does not fit.
    pub fn checked_add(self, rhs: Self) -> Result<Self, MathError> {
        self.0
            .checked_add(rhs.0)
            .map(Self)
            .ok_or(MathError::Overflow)
    }

    /// Checked subtraction.
    ///
    /// # Errors
    /// [`MathError::Overflow`] if the result does not fit.
    pub fn checked_sub(self, rhs: Self) -> Result<Self, MathError> {
        self.0
            .checked_sub(rhs.0)
            .map(Self)
            .ok_or(MathError::Overflow)
    }

    /// The amount in wide arithmetic.
    pub(crate) fn wide(self) -> i128 {
        i128::from(self.0)
    }

    /// `self × ratio`, exactly: |self| ≤ 2^63 and `ratio` < 2^32, so the product is below
    /// 2^95 in magnitude.
    pub(crate) fn times(self, ratio: Bps) -> i128 {
        self.wide().strict_mul(ratio.wide())
    }

    /// `v` as an amount.
    pub(crate) fn from_wide(v: i128) -> Result<Self, MathError> {
        i64::try_from(v).map(Self).map_err(|_| MathError::Overflow)
    }

    /// `v` as an amount, or the nearest amount if it does not fit. Exact wherever the
    /// caller bounds the result by amounts anyway: `max(0, ·)` of a value that can only
    /// fall below the range, or a value between two amounts.
    pub(crate) fn saturating_from_wide(v: i128) -> Self {
        let v = v.clamp(i128::from(i64::MIN), i128::from(i64::MAX));
        #[expect(
            clippy::cast_possible_truncation,
            reason = "clamped to the range of i64 above"
        )]
        Self(v as i64)
    }

    pub(crate) fn ensure_non_negative(self) -> Result<Self, MathError> {
        if self.is_negative() {
            Err(MathError::NegativeValue)
        } else {
            Ok(self)
        }
    }
}

/// A fraction in basis points: 10 000 = 100%. Can exceed 100% (margin ratios do).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Bps(u32);

impl Bps {
    /// 100%.
    pub const ONE: Self = Self(BPS_ONE);
    /// 0%.
    pub const ZERO: Self = Self(0);

    /// Creates a fraction from basis points.
    #[must_use]
    pub const fn new(bps: u32) -> Self {
        Self(bps)
    }

    /// The fraction in basis points.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.0
    }

    /// `v` as a share of a whole: a fraction from 0 to 100%, if `v` is one.
    pub(crate) fn share(v: i128) -> Option<Self> {
        u32::try_from(v).ok().filter(|&v| v <= BPS_ONE).map(Self)
    }

    pub(crate) fn wide(self) -> i128 {
        i128::from(self.0)
    }
}

/// Direction of rounding for a division.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rounding {
    /// Towards negative infinity.
    Down,
    /// Towards positive infinity.
    Up,
}

/// A number to divide by: above zero, so dividing by it never fails.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Divisor(i128);

impl Divisor {
    /// One whole in basis points: [`BPS_ONE`].
    pub(crate) const BPS: Self = Self(BPS_ONE_I);
    /// One whole in basis points of basis points: 1e8.
    pub(crate) const BPS_SQUARED: Self = Self(100_000_000);

    /// `value` as a divisor, if it is above zero.
    pub(crate) fn new(value: i128) -> Option<Self> {
        (value > 0).then_some(Self(value))
    }
}

/// `n / d`, rounded as requested.
pub(crate) fn div_round(n: i128, d: Divisor, rounding: Rounding) -> i128 {
    // For a positive divisor, Euclidean division is floor division, and it cannot
    // overflow: only `i128::MIN / -1` does.
    let floor = n.div_euclid(d.0);
    match rounding {
        Rounding::Down => floor,
        // A remainder means the divisor is at least 2, so the floor is at most
        // i128::MAX / 2 and one more fits.
        Rounding::Up => floor.strict_add(i128::from(n.rem_euclid(d.0) > 0)),
    }
}

/// `value × fraction` with explicit rounding.
///
/// # Errors
/// [`MathError::Overflow`] if the result does not fit.
pub fn mul_bps(value: Usd, fraction: Bps, rounding: Rounding) -> Result<Usd, MathError> {
    Usd::from_wide(div_round(value.times(fraction), Divisor::BPS, rounding))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn divisor(value: i128) -> Divisor {
        Divisor::new(value).unwrap()
    }

    #[test]
    fn usd_round_trips_and_signs() {
        let v = Usd::from_micros(-7);
        assert_eq!(v.micros(), -7);
        assert!(v.is_negative() && !v.is_positive());
        assert_eq!(v.positive_part(), Usd::ZERO);
        assert_eq!(Usd::from_micros(7).positive_part().micros(), 7);
        assert_eq!(Bps::new(1_234).get(), 1_234);
    }

    #[test]
    fn rounding_directions() {
        assert_eq!(div_round(7, divisor(2), Rounding::Down), 3);
        assert_eq!(div_round(7, divisor(2), Rounding::Up), 4);
        assert_eq!(div_round(-7, divisor(2), Rounding::Down), -4);
        assert_eq!(div_round(-7, divisor(2), Rounding::Up), -3);
        assert_eq!(div_round(6, divisor(2), Rounding::Up), 3);
        assert!(Divisor::new(0).is_none());
        assert!(Divisor::new(-1).is_none());
    }

    #[test]
    fn division_is_exact_at_the_ends_of_i128() {
        for rounding in [Rounding::Down, Rounding::Up] {
            assert_eq!(div_round(i128::MIN, divisor(1), rounding), i128::MIN);
            assert_eq!(div_round(i128::MAX, divisor(1), rounding), i128::MAX);
            assert_eq!(div_round(0, divisor(i128::MAX), rounding), 0);
        }
        assert_eq!(
            div_round(i128::MAX, divisor(2), Rounding::Up),
            i128::MAX.div_euclid(2).strict_add(1)
        );
        assert_eq!(
            div_round(i128::MIN, divisor(2), Rounding::Down),
            i128::MIN.div_euclid(2)
        );
        assert_eq!(
            div_round(i128::MIN + 1, divisor(i128::MAX), Rounding::Down),
            -1
        );
        assert_eq!(div_round(i128::MAX, divisor(i128::MAX), Rounding::Up), 1);
        assert_eq!(div_round(1, divisor(i128::MAX), Rounding::Up), 1);
        assert_eq!(div_round(-1, divisor(i128::MAX), Rounding::Down), -1);
    }

    #[test]
    fn products_are_exact_at_the_ends_of_their_types() {
        let (min, max) = (Usd::from_micros(i64::MIN), Usd::from_micros(i64::MAX));
        let ratio = Bps::new(u32::MAX);
        assert_eq!(
            min.times(ratio),
            i128::from(i64::MIN).strict_mul(i128::from(u32::MAX))
        );
        assert_eq!(
            max.times(ratio),
            i128::from(i64::MAX).strict_mul(i128::from(u32::MAX))
        );
        assert_eq!(max.times(Bps::ZERO), 0);
    }

    #[test]
    fn saturating_conversion_keeps_what_fits() {
        assert_eq!(Usd::saturating_from_wide(-5), Usd::from_micros(-5));
        let (min, max) = (i128::from(i64::MIN), i128::from(i64::MAX));
        assert_eq!(Usd::saturating_from_wide(min).micros(), i64::MIN);
        assert_eq!(
            Usd::saturating_from_wide(min.strict_sub(1)).micros(),
            i64::MIN
        );
        assert_eq!(
            Usd::saturating_from_wide(max.strict_add(1)).micros(),
            i64::MAX
        );
        assert_eq!(Usd::saturating_from_wide(i128::MIN).micros(), i64::MIN);
        assert_eq!(Usd::saturating_from_wide(i128::MAX).micros(), i64::MAX);
    }

    #[test]
    fn a_share_is_between_nothing_and_everything() {
        assert_eq!(Bps::share(0), Some(Bps::ZERO));
        assert_eq!(Bps::share(10_000), Some(Bps::ONE));
        assert_eq!(Bps::share(10_001), None);
        assert_eq!(Bps::share(-1), None);
        assert_eq!(Bps::share(i128::MAX), None);
    }

    #[test]
    fn mul_bps_rounds_as_asked() {
        let v = Usd::from_micros(3);
        assert_eq!(
            mul_bps(v, Bps::new(5_000), Rounding::Down),
            Ok(Usd::from_micros(1))
        );
        assert_eq!(
            mul_bps(v, Bps::new(5_000), Rounding::Up),
            Ok(Usd::from_micros(2))
        );
    }

    #[test]
    fn overflow_is_an_error() {
        let max = Usd::from_micros(i64::MAX);
        assert_eq!(
            max.checked_add(Usd::from_micros(1)),
            Err(MathError::Overflow)
        );
        assert_eq!(
            Usd::from_micros(i64::MIN).checked_sub(Usd::from_micros(1)),
            Err(MathError::Overflow)
        );
        assert_eq!(
            mul_bps(max, Bps::new(20_000), Rounding::Down),
            Err(MathError::Overflow)
        );
    }
}
