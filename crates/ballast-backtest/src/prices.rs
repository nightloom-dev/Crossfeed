//! Minute bars: the high, low and close of every asset within one minute.

use ballast_math::Usd;

use crate::{Error, PerAsset};

/// Prices of the three assets at one moment, in micro-dollars per whole token.
pub type Prices = PerAsset<Usd>;

/// One minute of prices.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bar {
    /// The minute's start, in Unix seconds.
    pub time: i64,
    /// Highest price of each asset within the minute.
    pub high: Prices,
    /// Lowest price of each asset within the minute.
    pub low: Prices,
    /// Last price of each asset in the minute.
    pub close: Prices,
}

impl Bar {
    /// A minute in which nothing moved.
    #[must_use]
    pub const fn flat(time: i64, prices: Prices) -> Self {
        Self {
            time,
            high: prices,
            low: prices,
            close: prices,
        }
    }
}

/// Parses a decimal price such as `105.67000000` into micro-dollars, exactly.
///
/// # Errors
/// [`Error::Data`] if the text is not an unsigned decimal number, or has non-zero
/// digits below a micro-dollar.
pub fn parse_price(text: &str) -> Result<Usd, Error> {
    let invalid = || Error::Data(format!("not a price: {text:?}"));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (whole, fraction) = text.split_once('.').unwrap_or((text, "0"));
    if !digits(whole) || !digits(fraction) {
        return Err(invalid());
    }
    let (kept, below) = fraction.split_at_checked(6).unwrap_or((fraction, ""));
    if below.bytes().any(|b| b != b'0') {
        return Err(Error::Data(format!(
            "price {text} is finer than a micro-dollar"
        )));
    }
    let mut micros: i64 = kept.parse().map_err(|_| invalid())?;
    for _ in kept.len()..6 {
        micros = micros.checked_mul(10).ok_or(Error::Overflow)?;
    }
    let whole: i64 = whole.parse().map_err(|_| invalid())?;
    whole
        .checked_mul(1_000_000)
        .and_then(|w| w.checked_add(micros))
        .map(Usd::from_micros)
        .ok_or(Error::Overflow)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prices_parse_exactly() {
        let parse = |s| parse_price(s).unwrap().micros();
        assert_eq!(parse("105.67000000"), 105_670_000);
        assert_eq!(parse("51333.26"), 51_333_260_000);
        assert_eq!(parse("0.000001"), 1);
        assert_eq!(parse("7"), 7_000_000);
        assert_eq!(parse("1.5"), 1_500_000);
    }

    #[test]
    fn malformed_or_too_fine_prices_are_refused() {
        for text in ["", ".5", "5.", "-1", "1e3", "1.2.3", " 1", "1,5"] {
            assert!(parse_price(text).is_err(), "{text:?}");
        }
        assert!(parse_price("1.0000001").is_err());
        assert!(parse_price("99999999999999999999").is_err());
    }

    #[test]
    fn a_flat_bar_has_one_price() {
        let prices = PerAsset::from_fn(|_| Usd::from_micros(5));
        let bar = Bar::flat(60, prices);
        assert_eq!((bar.high, bar.low, bar.close), (prices, prices, prices));
    }
}
