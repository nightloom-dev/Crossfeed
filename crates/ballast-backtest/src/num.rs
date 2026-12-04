//! Checked integer arithmetic for the models.
//!
//! Money is [`Usd`] (micro-dollars) as in the decision rule; token amounts are
//! [`Qty`] (billionths of a token). Intermediate products are `i128`. Every
//! division states its rounding direction.

use ballast_math::{BPS_ONE, Bps, Rounding, Usd};

use crate::Error;

/// Billionths in one whole token.
pub const NANO: i128 = 1_000_000_000;
const BPS: i128 = BPS_ONE as i128;

/// An amount of a token (or of JLP) in billionths of one, signed: a short position is negative.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Qty(i128);

impl Qty {
    /// Nothing.
    pub const ZERO: Self = Self(0);

    /// An amount in billionths of a token.
    #[must_use]
    pub const fn from_nanos(nanos: i128) -> Self {
        Self(nanos)
    }

    /// The amount in billionths of a token.
    #[must_use]
    pub const fn nanos(self) -> i128 {
        self.0
    }

    /// True for a negative amount (a short position).
    #[must_use]
    pub const fn is_negative(self) -> bool {
        self.0 < 0
    }

    /// The value at `price` (dollars per whole token), signed like the amount.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn value(self, price: Usd, rounding: Rounding) -> Result<Usd, Error> {
        usd(div(
            mul(self.0, i128::from(price.micros()))?,
            NANO,
            rounding,
        )?)
    }

    /// The amount worth `value` at `price`.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values or a price that is not positive.
    pub fn worth(value: Usd, price: Usd, rounding: Rounding) -> Result<Self, Error> {
        div(
            mul(i128::from(value.micros()), NANO)?,
            i128::from(price.micros()),
            rounding,
        )
        .map(Self)
    }
}

/// Checked `a + b`.
pub(crate) fn add(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_add(b).ok_or(Error::Overflow)
}

/// Checked `a - b`.
pub(crate) fn sub(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_sub(b).ok_or(Error::Overflow)
}

/// Checked `a * b`.
pub(crate) fn mul(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_mul(b).ok_or(Error::Overflow)
}

/// `n / d` rounded as asked. The divisor must be positive.
pub(crate) fn div(n: i128, d: i128, rounding: Rounding) -> Result<i128, Error> {
    if d <= 0 {
        return Err(Error::Overflow);
    }
    match rounding {
        // For a positive divisor, Euclidean division is floor division.
        Rounding::Down => n.checked_div_euclid(d),
        Rounding::Up => n
            .checked_neg()
            .and_then(|neg| neg.checked_div_euclid(d))
            .and_then(i128::checked_neg),
    }
    .ok_or(Error::Overflow)
}

/// `value × fraction`, rounded as asked.
pub(crate) fn bps_of(value: i128, fraction: Bps, rounding: Rounding) -> Result<i128, Error> {
    div(mul(value, i128::from(fraction.get()))?, BPS, rounding)
}

/// `a / b` in basis points, rounded down. `b` must be positive.
pub(crate) fn ratio_bps(a: i128, b: i128) -> Result<i128, Error> {
    div(mul(a, BPS)?, b, Rounding::Down)
}

/// Dollars from a wide value.
pub(crate) fn usd(v: i128) -> Result<Usd, Error> {
    i64::try_from(v)
        .map(Usd::from_micros)
        .map_err(|_| Error::Overflow)
}

/// A dollar amount as a wide value.
pub(crate) fn wide(v: Usd) -> i128 {
    i128::from(v.micros())
}

/// Checked sum of dollar amounts.
pub(crate) fn usd_add(a: Usd, b: Usd) -> Result<Usd, Error> {
    Ok(a.checked_add(b)?)
}

/// Checked difference of dollar amounts.
pub(crate) fn usd_sub(a: Usd, b: Usd) -> Result<Usd, Error> {
    Ok(a.checked_sub(b)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_round_as_asked() {
        // A third of a token at $1: 333,333.33 micro-dollars.
        let third = Qty::from_nanos(333_333_333);
        let dollar = Usd::from_micros(1_000_000);
        assert_eq!(
            third.value(dollar, Rounding::Down).unwrap(),
            Usd::from_micros(333_333)
        );
        assert_eq!(
            third.value(dollar, Rounding::Up).unwrap(),
            Usd::from_micros(333_334)
        );
        // A short is worth a negative amount; rounding down makes it more negative.
        let short = Qty::from_nanos(-333_333_333);
        assert_eq!(
            short.value(dollar, Rounding::Down).unwrap(),
            Usd::from_micros(-333_334)
        );
    }

    #[test]
    fn amounts_from_values() {
        let price = Usd::from_micros(3_000_000);
        let dollar = Usd::from_micros(1_000_000);
        assert_eq!(
            Qty::worth(dollar, price, Rounding::Down).unwrap(),
            Qty::from_nanos(333_333_333)
        );
        assert_eq!(
            Qty::worth(dollar, price, Rounding::Up).unwrap(),
            Qty::from_nanos(333_333_334)
        );
        assert!(Qty::worth(dollar, Usd::ZERO, Rounding::Up).is_err());
    }

    #[test]
    fn helpers_check_overflow_and_rounding() {
        assert!(add(i128::MAX, 1).is_err());
        assert!(sub(i128::MIN, 1).is_err());
        assert!(mul(i128::MAX, 2).is_err());
        assert!(div(1, 0, Rounding::Down).is_err());
        assert_eq!(div(-7, 2, Rounding::Down).unwrap(), -4);
        assert_eq!(div(-7, 2, Rounding::Up).unwrap(), -3);
        assert_eq!(bps_of(3, Bps::new(5_000), Rounding::Up).unwrap(), 2);
        assert_eq!(ratio_bps(3, 2).unwrap(), 15_000);
        assert!(usd(i128::MAX).is_err());
        assert_eq!(wide(Usd::from_micros(-5)), -5);
    }
}
