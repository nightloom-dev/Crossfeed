//! Error types. Every failure is a value; nothing in this crate panics.

use core::fmt;

/// A calculation could not be completed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MathError {
    /// An intermediate or final value does not fit its type.
    Overflow,
    /// Division by zero or by a negative denominator.
    InvalidDivisor,
    /// A value that must be non-negative is negative.
    NegativeValue,
    /// Settings are internally inconsistent.
    InvalidSettings(SettingsError),
}

/// Why a set of autopilot settings was rejected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsError {
    /// Trading band must satisfy `100% < min < target < max`.
    TradingBand,
    /// Lending band must satisfy `0 < target < trigger < 100%`.
    LendingBand,
    /// Borrow cap LTV must be in `(0, 100%)`.
    BorrowCap,
    /// Maximum slippage is above the allowed ceiling.
    Slippage,
    /// Return threshold must not be negative.
    ReturnThreshold,
}

impl fmt::Display for MathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Overflow => f.write_str("arithmetic overflow"),
            Self::InvalidDivisor => f.write_str("division by a non-positive value"),
            Self::NegativeValue => f.write_str("negative value where only non-negative is allowed"),
            Self::InvalidSettings(e) => write!(f, "invalid settings: {e}"),
        }
    }
}

impl fmt::Display for SettingsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::TradingBand => "trading band must satisfy 100% < min < target < max",
            Self::LendingBand => "lending band must satisfy 0 < target < trigger < 100%",
            Self::BorrowCap => "borrow cap LTV must be between 0% and 100%",
            Self::Slippage => "maximum slippage is too high",
            Self::ReturnThreshold => "return threshold must not be negative",
        })
    }
}

impl From<SettingsError> for MathError {
    fn from(e: SettingsError) -> Self {
        Self::InvalidSettings(e)
    }
}

#[cfg(test)]
mod tests {
    extern crate std;

    use super::*;
    use std::string::ToString;

    #[test]
    fn messages_name_the_problem() {
        let settings = [
            SettingsError::TradingBand,
            SettingsError::LendingBand,
            SettingsError::BorrowCap,
            SettingsError::Slippage,
            SettingsError::ReturnThreshold,
        ];
        for e in settings {
            let wrapped = MathError::from(e);
            assert_eq!(wrapped, MathError::InvalidSettings(e));
            assert_eq!(wrapped.to_string(), std::format!("invalid settings: {e}"));
        }
        assert_eq!(
            MathError::from(SettingsError::Slippage).to_string(),
            "invalid settings: maximum slippage is too high"
        );
        for e in [
            MathError::Overflow,
            MathError::InvalidDivisor,
            MathError::NegativeValue,
        ] {
            assert_ne!(e.to_string(), "");
        }
    }
}
