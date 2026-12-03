//! Exact price changes.

use std::num::NonZeroU64;

use crate::ForkError;

/// A price change by an exact ratio: the new price is the old one × numerator ÷
/// denominator, rounded down. No floating point, so a test moves a price by exactly
/// what it says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Scale {
    numerator: u64,
    /// Never zero.
    denominator: u64,
}

impl Scale {
    /// `percent` of the current price: `Scale::percent(80)` is a 20% drop,
    /// `Scale::percent(125)` a 25% rise.
    #[must_use]
    pub const fn percent(percent: u64) -> Self {
        Self {
            numerator: percent,
            denominator: 100,
        }
    }

    /// `numerator / denominator` of the current price.
    #[must_use]
    pub const fn ratio(numerator: u64, denominator: NonZeroU64) -> Self {
        Self {
            numerator,
            denominator: denominator.get(),
        }
    }

    /// The scaled value, rounded down.
    ///
    /// # Errors
    ///
    /// [`ForkError::OutOfRange`] if it does not fit in `u64`.
    pub fn apply(self, value: u64) -> Result<u64, ForkError> {
        // A product of two u64 always fits in a u128, and the denominator is not zero.
        let scaled = u128::from(value)
            .checked_mul(u128::from(self.numerator))
            .and_then(|product| product.checked_div(u128::from(self.denominator)));
        scaled
            .and_then(|scaled| u64::try_from(scaled).ok())
            .ok_or_else(|| ForkError::OutOfRange(format!("{value} scaled by {self}")))
    }
}

impl std::fmt::Display for Scale {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}/{}", self.numerator, self.denominator)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_scales_exactly_and_rounds_down() {
        assert_eq!(Scale::percent(80).apply(1_000).unwrap(), 800);
        assert_eq!(Scale::percent(125).apply(1_000).unwrap(), 1_250);
        assert_eq!(Scale::percent(80).apply(999).unwrap(), 799);
        assert_eq!(Scale::percent(100).apply(u64::MAX).unwrap(), u64::MAX);
        assert_eq!(Scale::percent(0).apply(12_345).unwrap(), 0);
    }

    #[test]
    fn ratio_scales_exactly() {
        let third = Scale::ratio(1, NonZeroU64::new(3).unwrap());
        assert_eq!(third.apply(10).unwrap(), 3);
        assert_eq!(third.to_string(), "1/3");
    }

    #[test]
    fn overflow_is_an_error_not_a_wrap() {
        let error = Scale::percent(101).apply(u64::MAX).unwrap_err();
        assert!(matches!(error, ForkError::OutOfRange(_)));
    }
}
