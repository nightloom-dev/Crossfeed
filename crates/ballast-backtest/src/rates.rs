//! The rates `fetch_rates.py` writes, checked against its manifest: each day's interest
//! and price of the Kamino reserves the strategies use, and every funding payment of
//! Binance's perpetuals, which stand in for Phoenix's (`docs/research/yield-backtest.md`).
//!
//! Rates are integers, as everything else in the backtest: [`Ppb`], billionths. Kamino
//! publishes APYs, interest compounded over a year; they are kept as the continuously
//! compounded rate, ln(1 + APY), so that interest over any stretch of time is the rate
//! times its length.

use std::collections::BTreeMap;
use std::path::Path;

use ballast_math::{Rounding, Usd};
use serde::Deserialize;

use crate::data::{read, sha256_hex};
use crate::num::{add, div, mul, sub, usd};
use crate::{Asset, Error, PerAsset};

const FORMAT: u32 = 1;
const KAMINO_HEADER: &str = "time,borrow_apy,supply_apy,price,ltv,liquidation_ltv";
const FUNDING_HEADER: &str = "time,interval_hours,rate";

/// Seconds in a day.
pub const DAY: i64 = 86_400;
/// Seconds in an hour.
pub const HOUR: i64 = 3_600;
/// Seconds in a year of 365 days, the year Kamino's APYs are quoted over.
pub const YEAR: i64 = 31_536_000;
/// Billionths in one.
pub const BILLION: i128 = 1_000_000_000;
/// 10^-18 in one: the precision [`ln_1p`] works at.
const WAD: i128 = 1_000_000_000_000_000_000;
/// ln 2 in 10^-18, rounded down.
const LN_2: i128 = 693_147_180_559_945_309;

/// A fraction in billionths, signed: 0.0001 is 100,000.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Ppb(i64);

impl Ppb {
    /// Nothing.
    pub const ZERO: Self = Self(0);

    /// A fraction of `billionths` billionths.
    #[must_use]
    pub const fn new(billionths: i64) -> Self {
        Self(billionths)
    }

    /// The fraction in billionths.
    #[must_use]
    pub const fn get(self) -> i64 {
        self.0
    }

    /// The continuously compounded rate of an APY written as decimal text, such as
    /// `0.0525`: ln(1 + APY), rounded down.
    ///
    /// # Errors
    /// [`Error::Rates`] if the text is not a decimal of at least zero;
    /// [`Error::Overflow`] if the rate does not fit.
    pub fn from_apy(text: &str) -> Result<Self, Error> {
        let apy = fixed(text, 18, Rounding::Down)?;
        if apy < 0 {
            return Err(Error::Rates(format!("a negative APY: {text}")));
        }
        let rate = div(ln_1p(apy)?, BILLION, Rounding::Down)?;
        i64::try_from(rate).map(Self).map_err(|_| Error::Overflow)
    }
}

/// A Kamino reserve whose history `fetch_rates.py` fetches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Reserve {
    /// USDC in Kamino's JLP market: what the strategies on JLP borrow.
    JlpMarketUsdc,
    /// JLP in the JLP market: their collateral.
    JlpMarketJlp,
    /// USDC in Kamino's main market: what the strategies on JitoSOL and USDC borrow, and
    /// the collateral of the trading account on USDC.
    MainUsdc,
    /// JitoSOL in the main market: the LST strategy's collateral.
    MainJitoSol,
    /// SOL in the main market, against which JitoSOL's price in SOL was read.
    MainSol,
}

impl Reserve {
    /// Every reserve, in the order of the manifest.
    pub const ALL: [Self; 5] = [
        Self::JlpMarketUsdc,
        Self::JlpMarketJlp,
        Self::MainUsdc,
        Self::MainJitoSol,
        Self::MainSol,
    ];

    /// The token and its market, for reports.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::JlpMarketUsdc => "USDC, JLP market",
            Self::JlpMarketJlp => "JLP, JLP market",
            Self::MainUsdc => "USDC, main market",
            Self::MainJitoSol => "JitoSOL, main market",
            Self::MainSol => "SOL, main market",
        }
    }

    /// The file `fetch_rates.py` writes its history to.
    #[must_use]
    pub const fn path(self) -> &'static str {
        match self {
            Self::JlpMarketUsdc => "kamino/jlp-market-USDC.csv",
            Self::JlpMarketJlp => "kamino/jlp-market-JLP.csv",
            Self::MainUsdc => "kamino/main-market-USDC.csv",
            Self::MainJitoSol => "kamino/main-market-JITOSOL.csv",
            Self::MainSol => "kamino/main-market-SOL.csv",
        }
    }
}

/// A reserve at the end of one day.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReserveDay {
    /// The end of the day, in Unix seconds. Kamino labels each day with its start and
    /// gives the values at its end: its SOL price matches Binance's close at the next
    /// midnight to 0.12% (median), and the close at the label's own midnight only to
    /// 2.3% (`docs/research/yield-backtest.md`).
    pub time: i64,
    /// Interest borrowers pay, a year, continuously compounded.
    pub borrow: Ppb,
    /// Interest suppliers earn, a year, continuously compounded.
    pub supply: Ppb,
    /// The token's price, rounded down to a micro-dollar.
    pub price: Usd,
}

/// One funding payment of a perpetual.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Funding {
    /// When it was paid, in Unix seconds.
    pub time: i64,
    /// Hours since the payment before, which is also the next one's interval.
    pub hours: u32,
    /// The rate: longs pay shorts this fraction of their notional, shorts pay longs if
    /// it is negative.
    pub rate: Ppb,
}

impl Funding {
    /// Binance's interest part of the rate, which it pays whenever the perpetual trades
    /// near the index: 0.01% per 8 hours, about 11% a year to shorts.
    #[must_use]
    pub const fn baseline(&self) -> Ppb {
        Ppb(12_500_i64.saturating_mul(self.hours as i64))
    }
}

/// Where the rates came from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RatesSource {
    /// Kamino's API.
    pub kamino: String,
    /// Binance's funding archives.
    pub funding: String,
    /// First month, `YYYY-MM`.
    pub from: String,
    /// Last month, `YYYY-MM`.
    pub to: String,
    /// When they were fetched (UTC, ISO 8601).
    pub fetched_at: String,
}

/// Kamino's reserves day by day, and Binance's funding payment by payment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rates {
    reserves: BTreeMap<Reserve, Vec<ReserveDay>>,
    funding: PerAsset<Vec<Funding>>,
    /// Where they came from, if they were loaded from files.
    pub source: Option<RatesSource>,
}

/// The manifest `fetch_rates.py` writes.
#[derive(Deserialize)]
struct Manifest {
    format: u32,
    kamino: String,
    funding: String,
    from: String,
    to: String,
    fetched_at: String,
    files: Vec<FileRecord>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum FileRecord {
    Kamino {
        path: String,
        sha256: String,
        rows: usize,
        first: i64,
        last: i64,
    },
    Funding {
        asset: String,
        path: String,
        sha256: String,
        rows: usize,
        first: i64,
        last: i64,
    },
}

impl Rates {
    /// Rates from parsed histories, checked: each reserve's days follow one another
    /// without a gap, and each asset's payments follow one another at their intervals.
    ///
    /// # Errors
    /// [`Error::Rates`] if a history is empty, has a gap or is out of order.
    pub fn new(
        reserves: BTreeMap<Reserve, Vec<ReserveDay>>,
        funding: PerAsset<Vec<Funding>>,
    ) -> Result<Self, Error> {
        for (reserve, days) in &reserves {
            if days.is_empty() {
                return Err(Error::Rates(format!("{}: no days", reserve.path())));
            }
            for pair in days.windows(2) {
                if let [before, after] = pair
                    && after.time.checked_sub(before.time) != Some(DAY)
                {
                    return Err(Error::Rates(format!(
                        "{}: the day after {} is missing or out of order",
                        reserve.path(),
                        before.time
                    )));
                }
            }
        }
        for asset in Asset::ALL {
            let payments = funding.get(asset);
            if payments.is_empty() {
                return Err(Error::Rates(format!("{}: no funding", asset.symbol())));
            }
            for pair in payments.windows(2) {
                if let [before, after] = pair
                    && after.time.checked_sub(before.time)
                        != Some(HOUR.saturating_mul(i64::from(after.hours)))
                {
                    return Err(Error::Rates(format!(
                        "{}: a funding payment is missing after {}",
                        asset.symbol(),
                        before.time
                    )));
                }
            }
        }
        Ok(Self {
            reserves,
            funding,
            source: None,
        })
    }

    /// Loads `dir/manifest.json` and every file it lists, checking each file's SHA-256,
    /// row count and range.
    ///
    /// # Errors
    /// [`Error::Io`] if a file cannot be read; [`Error::Rates`] if the manifest or a
    /// file is malformed or does not match.
    pub fn load(dir: &Path) -> Result<Self, Error> {
        let manifest: Manifest = serde_json::from_slice(&read(&dir.join("manifest.json"))?)
            .map_err(|e| Error::Rates(format!("manifest.json: {e}")))?;
        if manifest.format != FORMAT {
            return Err(Error::Rates(format!(
                "manifest format {}; expected {FORMAT}",
                manifest.format
            )));
        }
        let mut reserves = BTreeMap::new();
        let mut funding: PerAsset<Vec<Funding>> = PerAsset::default();
        for record in &manifest.files {
            match record {
                FileRecord::Kamino {
                    path,
                    sha256,
                    rows,
                    first,
                    last,
                } => {
                    let reserve = Reserve::ALL
                        .into_iter()
                        .find(|r| r.path() == path)
                        .ok_or_else(|| Error::Rates(format!("unknown reserve file {path}")))?;
                    let text = checked_text(dir, path, sha256)?;
                    let days = kamino_days(&text, path, *rows, *first, *last)?;
                    if reserves.insert(reserve, days).is_some() {
                        return Err(Error::Rates(format!("{path} is listed twice")));
                    }
                }
                FileRecord::Funding {
                    asset,
                    path,
                    sha256,
                    rows,
                    first,
                    last,
                } => {
                    let asset = Asset::ALL
                        .into_iter()
                        .find(|a| a.symbol() == asset)
                        .ok_or_else(|| Error::Rates(format!("unknown asset {asset}")))?;
                    let text = checked_text(dir, path, sha256)?;
                    let payments = funding_payments(&text, path, *rows, *first, *last)?;
                    let slot = funding.get_mut(asset);
                    if !slot.is_empty() {
                        return Err(Error::Rates(format!("{path}: a second funding file")));
                    }
                    *slot = payments;
                }
            }
        }
        let mut rates = Self::new(reserves, funding)?;
        rates.source = Some(RatesSource {
            kamino: manifest.kamino,
            funding: manifest.funding,
            from: manifest.from,
            to: manifest.to,
            fetched_at: manifest.fetched_at,
        });
        Ok(rates)
    }

    /// The days of `reserve`.
    ///
    /// # Errors
    /// [`Error::Rates`] if its history was not loaded.
    pub fn reserve(&self, reserve: Reserve) -> Result<&[ReserveDay], Error> {
        self.reserves
            .get(&reserve)
            .map(Vec::as_slice)
            .ok_or_else(|| Error::Rates(format!("no history of {}", reserve.path())))
    }

    /// The funding payments of `asset`'s perpetual.
    #[must_use]
    pub fn funding(&self, asset: Asset) -> &[Funding] {
        self.funding.get(asset)
    }

    /// The day of `reserve` that ended at `time`, or the last one before it, if it
    /// ended less than a day before: the values in force at `time`.
    ///
    /// # Errors
    /// [`Error::Rates`] if the history has no such day.
    pub fn day_at(&self, reserve: Reserve, time: i64) -> Result<&ReserveDay, Error> {
        let days = self.reserve(reserve)?;
        let count = days.partition_point(|day| day.time <= time);
        count
            .checked_sub(1)
            .and_then(|last| days.get(last))
            .filter(|day| time.saturating_sub(day.time) < DAY)
            .ok_or_else(|| {
                Error::Rates(format!("{} has no day in force at {time}", reserve.path()))
            })
    }

    /// The first and last moments every rate is known at: from the latest first day's
    /// end of `reserves` and first funding payment, to the earliest last day's end and
    /// the earliest moment a funding payment is missing.
    ///
    /// # Errors
    /// As [`Self::reserve`].
    pub fn span(&self, reserves: &[Reserve]) -> Result<(i64, i64), Error> {
        let mut from = i64::MIN;
        let mut until = i64::MAX;
        for reserve in reserves {
            let days = self.reserve(*reserve)?;
            if let (Some(first), Some(last)) = (days.first(), days.last()) {
                from = from.max(first.time);
                until = until.min(last.time);
            }
        }
        for asset in Asset::ALL {
            let payments = self.funding(asset);
            if let (Some(first), Some(last)) = (payments.first(), payments.last()) {
                from = from.max(first.time);
                // The next payment, the first one missing.
                let next = last
                    .time
                    .saturating_add(HOUR.saturating_mul(i64::from(last.hours)));
                until = until.min(next.saturating_sub(1));
            }
        }
        Ok((from, until))
    }
}

/// The text of `dir/path`, if its SHA-256 is `sha256`.
fn checked_text(dir: &Path, path: &str, sha256: &str) -> Result<String, Error> {
    let raw = read(&dir.join(path))?;
    if sha256_hex(&raw) != sha256 {
        return Err(Error::Rates(format!(
            "{path}: SHA-256 differs from the manifest; fetch again"
        )));
    }
    String::from_utf8(raw).map_err(|_| Error::Rates(format!("{path}: not UTF-8")))
}

/// The rows of a reserve's history, each moved to the end of its day.
fn kamino_days(
    text: &str,
    path: &str,
    rows: usize,
    first: i64,
    last: i64,
) -> Result<Vec<ReserveDay>, Error> {
    let bad = |line: usize, what: &str| Error::Rates(format!("{path} line {line}: {what}"));
    let mut lines = text.lines();
    if lines.next() != Some(KAMINO_HEADER) {
        return Err(bad(1, "expected the header of a reserve's history"));
    }
    let mut days: Vec<ReserveDay> = Vec::with_capacity(rows);
    let mut labels = (None, None);
    for (index, line) in lines.enumerate() {
        let number = index.saturating_add(2);
        let fields: Vec<&str> = line.split(',').collect();
        let [label, borrow, supply, price, _ltv, _liquidation] = fields.as_slice() else {
            return Err(bad(number, "expected six fields"));
        };
        let label: i64 = label.parse().map_err(|_| bad(number, "not a time"))?;
        if label.rem_euclid(DAY) != 0 {
            return Err(bad(number, "not the start of a day"));
        }
        let price = usd(fixed(price, 6, Rounding::Down)?)?;
        if !price.is_positive() {
            return Err(bad(number, "a price that is not positive"));
        }
        days.push(ReserveDay {
            time: label.checked_add(DAY).ok_or(Error::Overflow)?,
            borrow: Ppb::from_apy(borrow)?,
            supply: Ppb::from_apy(supply)?,
            price,
        });
        labels = (labels.0.or(Some(label)), Some(label));
    }
    if days.len() != rows || labels != (Some(first), Some(last)) {
        return Err(Error::Rates(format!(
            "{path}: rows or range differ from the manifest"
        )));
    }
    Ok(days)
}

/// The rows of a perpetual's funding history.
fn funding_payments(
    text: &str,
    path: &str,
    rows: usize,
    first: i64,
    last: i64,
) -> Result<Vec<Funding>, Error> {
    let bad = |line: usize, what: &str| Error::Rates(format!("{path} line {line}: {what}"));
    let mut lines = text.lines();
    if lines.next() != Some(FUNDING_HEADER) {
        return Err(bad(1, "expected the header of a funding history"));
    }
    let mut payments: Vec<Funding> = Vec::with_capacity(rows);
    for (index, line) in lines.enumerate() {
        let number = index.saturating_add(2);
        let fields: Vec<&str> = line.split(',').collect();
        let [time, hours, rate] = fields.as_slice() else {
            return Err(bad(number, "expected three fields"));
        };
        let time: i64 = time.parse().map_err(|_| bad(number, "not a time"))?;
        let hours: u32 = hours.parse().map_err(|_| bad(number, "not hours"))?;
        if ![1, 2, 4, 8].contains(&hours) {
            return Err(bad(number, "an interval of other than 1, 2, 4 or 8 hours"));
        }
        let rate = i64::try_from(fixed(rate, 9, Rounding::Down)?).map_err(|_| Error::Overflow)?;
        payments.push(Funding {
            time,
            hours,
            rate: Ppb(rate),
        });
    }
    let (Some(head), Some(tail)) = (payments.first(), payments.last()) else {
        return Err(bad(2, "no rows"));
    };
    if payments.len() != rows || head.time != first || tail.time != last {
        return Err(Error::Rates(format!(
            "{path}: rows or range differ from the manifest"
        )));
    }
    Ok(payments)
}

/// A decimal such as `-0.00012` as an integer count of 10^-`digits`, rounded as asked.
fn fixed(text: &str, digits: usize, rounding: Rounding) -> Result<i128, Error> {
    let invalid = || Error::Rates(format!("not a decimal: {text:?}"));
    let (negative, unsigned) = text
        .strip_prefix('-')
        .map_or((false, text), |rest| (true, rest));
    let (whole, fraction) = match unsigned.split_once('.') {
        Some((whole, fraction)) if !fraction.is_empty() => (whole, fraction),
        Some(_) => return Err(invalid()),
        None => (unsigned, ""),
    };
    let numeral = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty() || !numeral(whole) || !numeral(fraction) {
        return Err(invalid());
    }
    let (kept, dropped) = fraction.split_at(fraction.len().min(digits));
    let mut magnitude: i128 = whole.parse().map_err(|_| Error::Overflow)?;
    for _ in 0..digits {
        magnitude = mul(magnitude, 10)?;
    }
    let mut part: i128 = if kept.is_empty() {
        0
    } else {
        kept.parse().map_err(|_| invalid())?
    };
    for _ in kept.len()..digits {
        part = mul(part, 10)?;
    }
    magnitude = add(magnitude, part)?;
    let inexact = dropped.bytes().any(|b| b != b'0');
    let value = if negative {
        sub(0, magnitude)?
    } else {
        magnitude
    };
    match (inexact, rounding, negative) {
        (true, Rounding::Down, true) => sub(value, 1),
        (true, Rounding::Up, false) => add(value, 1),
        _ => Ok(value),
    }
}

/// ln(1 + `x`) for `x` of at least zero, both in 10^-18, rounded down.
///
/// Halves 1 + x until it is below 2, then sums the series of 2 atanh(y), with
/// y = (v − 1) / (v + 1) at most a third: each term is a ninth of the one before.
fn ln_1p(x: i128) -> Result<i128, Error> {
    if x < 0 {
        return Err(Error::Rates(format!("ln(1 + x) of a negative x: {x}")));
    }
    let two = mul(WAD, 2)?;
    let mut v = add(WAD, x)?;
    let mut halvings = 0_i128;
    while v >= two {
        v = div(v, 2, Rounding::Down)?;
        halvings = add(halvings, 1)?;
    }
    let y = div(mul(sub(v, WAD)?, WAD)?, add(v, WAD)?, Rounding::Down)?;
    let y2 = div(mul(y, y)?, WAD, Rounding::Down)?;
    let mut power = y;
    let mut odd = 1_i128;
    let mut sum = 0_i128;
    while power > 0 {
        sum = add(sum, div(power, odd, Rounding::Down)?)?;
        power = div(mul(power, y2)?, WAD, Rounding::Down)?;
        odd = add(odd, 2)?;
    }
    add(mul(sum, 2)?, mul(halvings, LN_2)?)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;

    #[test]
    fn decimals_parse_exactly_and_round_as_asked() {
        assert_eq!(fixed("0.00022410", 9, Rounding::Down).unwrap(), 224_100);
        assert_eq!(fixed("-0.00302761", 9, Rounding::Down).unwrap(), -3_027_610);
        assert_eq!(fixed("7", 6, Rounding::Down).unwrap(), 7_000_000);
        assert_eq!(fixed("-0", 6, Rounding::Down).unwrap(), 0);
        // Kamino's prices carry forty digits; what lies below a micro-dollar is dropped.
        let price = "0.9997297099999999789019721613270168476406";
        assert_eq!(fixed(price, 6, Rounding::Down).unwrap(), 999_729);
        assert_eq!(fixed(price, 6, Rounding::Up).unwrap(), 999_730);
        // Rounding down a negative number makes it more negative.
        assert_eq!(fixed("-0.0000000015", 9, Rounding::Down).unwrap(), -2);
        assert_eq!(fixed("-0.0000000015", 9, Rounding::Up).unwrap(), -1);
        assert_eq!(fixed("0.0000000015", 9, Rounding::Up).unwrap(), 2);
        assert_eq!(
            fixed("0.10000000000", 9, Rounding::Up).unwrap(),
            100_000_000
        );
        for bad in [
            "", "-", ".5", "5.", "1e-7", "-1.0E-7", " 1", "1,5", "--1", "+1",
        ] {
            assert!(fixed(bad, 9, Rounding::Down).is_err(), "{bad:?}");
        }
        assert!(fixed("99999999999999999999999999999999", 18, Rounding::Down).is_err());
    }

    #[test]
    fn logarithms_are_exact_to_a_few_units_of_the_eighteenth_digit() {
        // ln(1 + x) to 10^-18, rounded down (Python's decimal module at 60 digits).
        for (x, ln) in [
            (0, 0),
            (50_000_000_000_000_000, 48_790_164_169_432_003),
            (200_000_000_000_000_000, 182_321_556_793_954_626),
            (WAD, 693_147_180_559_945_309),
            (225_845_714_714_029_140, 203_630_985_152_879_146),
            (833_474_000_000_000_000, 606_212_527_899_656_183),
            (10 * WAD, 2_397_895_272_798_370_544),
        ] {
            let got = ln_1p(x).unwrap();
            assert!(got <= ln && ln - got < 50, "ln(1 + {x}): {got}, not {ln}");
        }
        assert!(ln_1p(-1).is_err());
    }

    #[test]
    fn apys_become_continuous_rates_in_billionths() {
        assert_eq!(Ppb::from_apy("0.05").unwrap(), Ppb::new(48_790_164));
        assert_eq!(Ppb::from_apy("0.2").unwrap(), Ppb::new(182_321_556));
        assert_eq!(Ppb::from_apy("1").unwrap(), Ppb::new(693_147_180));
        assert_eq!(Ppb::from_apy("0").unwrap(), Ppb::ZERO);
        assert_eq!(
            Ppb::from_apy("0.000007001548288650128").unwrap(),
            Ppb::new(7_001)
        );
        assert!(Ppb::from_apy("-0.01").is_err());
    }

    #[test]
    fn the_funding_baseline_is_a_hundredth_of_a_percent_per_eight_hours() {
        let payment = |hours| Funding {
            time: 0,
            hours,
            rate: Ppb::ZERO,
        };
        assert_eq!(payment(8).baseline(), Ppb::new(100_000));
        assert_eq!(payment(4).baseline(), Ppb::new(50_000));
        assert_eq!(payment(1).baseline(), Ppb::new(12_500));
    }

    const KAMINO: &str = "time,borrow_apy,supply_apy,price,ltv,liquidation_ltv\n\
        86400,0.05,0.01,1.0001,,0.9\n\
        172800,0.2,0.02,0.9999,0.8,0.9\n";

    const FUNDING: &str = "time,interval_hours,rate\n0,8,0.00010000\n28800,8,-0.00005\n";

    #[test]
    fn rows_are_checked() {
        let days = kamino_days(KAMINO, "k.csv", 2, 86_400, 172_800).unwrap();
        assert_eq!(days[0].time, 2 * DAY, "the values hold at the day's end");
        assert_eq!(days[0].borrow, Ppb::new(48_790_164));
        assert_eq!(days[1].price, Usd::from_micros(999_900));
        assert!(kamino_days(KAMINO, "k.csv", 3, 86_400, 172_800).is_err());
        assert!(kamino_days(KAMINO, "k.csv", 2, 0, 172_800).is_err());
        for bad in [
            "time,borrow,supply,price\n86400,0.05,0.01,1\n",
            "time,borrow_apy,supply_apy,price,ltv,liquidation_ltv\n86401,0.05,0.01,1,,\n",
            "time,borrow_apy,supply_apy,price,ltv,liquidation_ltv\n86400,0.05,0.01,0,,\n",
            "time,borrow_apy,supply_apy,price,ltv,liquidation_ltv\n86400,,0.01,1,,\n",
            "time,borrow_apy,supply_apy,price,ltv,liquidation_ltv\n86400,0.05,0.01,1,\n",
        ] {
            assert!(
                kamino_days(bad, "k.csv", 1, 86_400, 86_400).is_err(),
                "{bad:?}"
            );
        }

        let payments = funding_payments(FUNDING, "f.csv", 2, 0, 28_800).unwrap();
        assert_eq!(payments[1].rate, Ppb::new(-50_000));
        for bad in [
            "time,interval_hours,rate\n0,3,0.0001\n",
            "time,interval_hours,rate\n0,8,1E-4\n",
            "time,interval_hours,rate\n0,8\n",
            "time,hours,rate\n0,8,0.0001\n",
        ] {
            assert!(funding_payments(bad, "f.csv", 1, 0, 0).is_err(), "{bad:?}");
        }
    }

    fn day(time: i64) -> ReserveDay {
        ReserveDay {
            time,
            borrow: Ppb::new(1),
            supply: Ppb::ZERO,
            price: Usd::from_micros(1_000_000),
        }
    }

    fn payments(times: &[i64]) -> Vec<Funding> {
        times
            .iter()
            .map(|&time| Funding {
                time,
                hours: 8,
                rate: Ppb::ZERO,
            })
            .collect()
    }

    fn funding() -> PerAsset<Vec<Funding>> {
        PerAsset::from_fn(|_| payments(&[0, 28_800, 57_600]))
    }

    #[test]
    fn histories_must_have_no_gaps() {
        let days = |times: &[i64]| {
            BTreeMap::from([(Reserve::MainUsdc, times.iter().map(|&t| day(t)).collect())])
        };
        assert!(Rates::new(days(&[DAY, 2 * DAY]), funding()).is_ok());
        assert!(Rates::new(days(&[DAY, 3 * DAY]), funding()).is_err());
        assert!(Rates::new(days(&[2 * DAY, DAY]), funding()).is_err());
        assert!(Rates::new(days(&[]), funding()).is_err());
        let mut gap = funding();
        gap.eth = payments(&[0, 57_600]);
        assert!(Rates::new(days(&[DAY]), gap).is_err());
    }

    #[test]
    fn the_day_in_force_ended_less_than_a_day_before() {
        let reserves = BTreeMap::from([(Reserve::MainUsdc, vec![day(DAY), day(2 * DAY)])]);
        let rates = Rates::new(reserves, funding()).unwrap();
        assert!(rates.day_at(Reserve::MainUsdc, DAY - 1).is_err());
        assert_eq!(rates.day_at(Reserve::MainUsdc, DAY).unwrap().time, DAY);
        assert_eq!(
            rates.day_at(Reserve::MainUsdc, 2 * DAY - 1).unwrap().time,
            DAY
        );
        assert_eq!(
            rates.day_at(Reserve::MainUsdc, 3 * DAY - 1).unwrap().time,
            2 * DAY
        );
        assert!(rates.day_at(Reserve::MainUsdc, 3 * DAY).is_err(), "stale");
        assert!(
            rates.day_at(Reserve::MainJitoSol, DAY).is_err(),
            "not loaded"
        );
        // From the first day's end to the second's; funding stops before 86,400, when the
        // payment after 57,600 is missing.
        assert_eq!(rates.span(&[Reserve::MainUsdc]).unwrap(), (DAY, 86_399));
    }

    #[test]
    fn files_are_checked_against_the_manifest() {
        let dir = std::env::temp_dir().join(format!("ballast-rates-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("kamino")).unwrap();
        std::fs::create_dir_all(dir.join("funding")).unwrap();
        std::fs::write(dir.join("kamino/main-market-USDC.csv"), KAMINO).unwrap();
        let mut files = vec![format!(
            r#"{{"kind":"kamino","path":"kamino/main-market-USDC.csv","sha256":"{}","rows":2,"first":86400,"last":172800,"url":"u"}}"#,
            sha256_hex(KAMINO.as_bytes())
        )];
        for asset in Asset::ALL {
            let path = format!("funding/{}.csv", asset.symbol());
            std::fs::write(dir.join(&path), FUNDING).unwrap();
            files.push(format!(
                r#"{{"kind":"funding","asset":"{}","path":"{path}","sha256":"{}","rows":2,"first":0,"last":28800,"archives":[]}}"#,
                asset.symbol(),
                sha256_hex(FUNDING.as_bytes())
            ));
        }
        let manifest = format!(
            r#"{{"format":1,"kamino":"k","funding":"f","from":"1970-01","to":"1970-01","fetched_at":"now","files":[{}]}}"#,
            files.join(",")
        );
        std::fs::write(dir.join("manifest.json"), manifest).unwrap();
        let rates = Rates::load(&dir).unwrap();
        assert_eq!(rates.reserve(Reserve::MainUsdc).unwrap().len(), 2);
        assert_eq!(rates.funding(Asset::Btc).len(), 2);
        assert_eq!(rates.source.unwrap().kamino, "k");

        std::fs::write(
            dir.join("funding/ETH.csv"),
            FUNDING.replace("-0.00005", "-0.00006"),
        )
        .unwrap();
        let error = Rates::load(&dir).unwrap_err().to_string();
        assert!(error.contains("SHA-256"), "{error}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
