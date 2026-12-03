//! Fixed-point units. All money is integer micro-dollars; all fractions are basis points.
//! Every operation is checked and every division states its rounding direction.

use crate::MathError;

/// Basis points in one whole (100%).
pub const BPS_ONE: u32 = 10_000;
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

    pub(crate) fn wide(self) -> i128 {
        i128::from(self.0)
    }

    pub(crate) fn from_wide(v: i128) -> Result<Self, MathError> {
        i64::try_from(v).map(Self).map_err(|_| MathError::Overflow)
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

/// `n / d` rounded as requested. The divisor must be positive.
pub(crate) fn div_round(n: i128, d: i128, rounding: Rounding) -> Result<i128, MathError> {
    if d <= 0 {
        return Err(MathError::InvalidDivisor);
    }
    match rounding {
        // For a positive divisor, Euclidean division is floor division.
        Rounding::Down => n.checked_div_euclid(d).ok_or(MathError::Overflow),
        Rounding::Up => n
            .checked_neg()
            .and_then(|neg| neg.checked_div_euclid(d))
            .and_then(i128::checked_neg)
            .ok_or(MathError::Overflow),
    }
}

/// Checked `a * b` in wide arithmetic.
pub(crate) fn mul(a: i128, b: i128) -> Result<i128, MathError> {
    a.checked_mul(b).ok_or(MathError::Overflow)
}

/// Checked `a + b` in wide arithmetic.
pub(crate) fn add(a: i128, b: i128) -> Result<i128, MathError> {
    a.checked_add(b).ok_or(MathError::Overflow)
}

/// Checked `a - b` in wide arithmetic.
pub(crate) fn sub(a: i128, b: i128) -> Result<i128, MathError> {
    a.checked_sub(b).ok_or(MathError::Overflow)
}

/// `value * fraction` with explicit rounding.
///
/// # Errors
/// [`MathError::Overflow`] if the result does not fit.
pub fn mul_bps(value: Usd, fraction: Bps, rounding: Rounding) -> Result<Usd, MathError> {
    let product = mul(value.wide(), fraction.wide())?;
    Usd::from_wide(div_round(product, BPS_ONE_I, rounding)?)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(div_round(7, 2, Rounding::Down), Ok(3));
        assert_eq!(div_round(7, 2, Rounding::Up), Ok(4));
        assert_eq!(div_round(-7, 2, Rounding::Down), Ok(-4));
        assert_eq!(div_round(-7, 2, Rounding::Up), Ok(-3));
        assert_eq!(div_round(6, 2, Rounding::Up), Ok(3));
        assert_eq!(
            div_round(1, 0, Rounding::Down),
            Err(MathError::InvalidDivisor)
        );
        assert_eq!(
            div_round(1, -1, Rounding::Down),
            Err(MathError::InvalidDivisor)
        );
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
            mul_bps(max, Bps::new(20_000), Rounding::Down),
            Err(MathError::Overflow)
        );
    }
}
