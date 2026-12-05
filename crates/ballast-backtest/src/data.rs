//! The minute prices `fetch_prices.py` writes, checked against its manifest and put
//! on one minute grid.

use std::{fmt::Write as _, path::Path};

use ballast_math::Usd;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::{Asset, Bar, Error, PerAsset, Prices, prices::parse_price};

const FORMAT: u32 = 1;
const HEADER: &str = "time,high,low,close";

/// The manifest `fetch_prices.py` writes.
#[derive(Deserialize)]
struct Manifest {
    format: u32,
    source: String,
    interval: String,
    from: String,
    to: String,
    fetched_at: String,
    files: Vec<FileRecord>,
}

#[derive(Deserialize)]
struct FileRecord {
    asset: String,
    month: String,
    path: String,
    sha256: String,
    rows: usize,
    first: i64,
    last: i64,
}

/// Where loaded prices came from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source {
    /// Base URL of the archives.
    pub url: String,
    /// When they were fetched (UTC, ISO 8601).
    pub fetched_at: String,
    /// First month, `YYYY-MM`.
    pub from: String,
    /// Last month, `YYYY-MM`.
    pub to: String,
    /// Number of monthly files.
    pub files: usize,
}

/// One minute of one asset.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Row {
    /// The minute's start, in Unix seconds.
    pub time: i64,
    /// Highest price.
    pub high: Usd,
    /// Lowest price.
    pub low: Usd,
    /// Last price.
    pub close: Usd,
}

/// Minute bars of all three assets on one continuous minute grid.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct History {
    /// One bar per minute, without gaps.
    pub bars: Vec<Bar>,
    /// For each asset, the minutes without its own data, where its last close was
    /// carried forward (exchange outages).
    pub filled: PerAsset<u64>,
    /// Where the prices came from, if they were loaded from files.
    pub source: Option<Source>,
}

impl History {
    /// Loads `dir/manifest.json` and every file it lists, checking each file's SHA-256.
    ///
    /// # Errors
    /// [`Error::Io`] if a file cannot be read; [`Error::Data`] if the manifest or a file
    /// is malformed or does not match.
    pub fn load(dir: &Path) -> Result<Self, Error> {
        let manifest: Manifest = serde_json::from_slice(&read(&dir.join("manifest.json"))?)
            .map_err(|e| Error::Data(format!("manifest.json: {e}")))?;
        if manifest.format != FORMAT || manifest.interval != "1m" {
            return Err(Error::Data(format!(
                "manifest format {} with {} bars; expected format {FORMAT} with 1m bars",
                manifest.format, manifest.interval
            )));
        }
        let mut files: Vec<&FileRecord> = manifest.files.iter().collect();
        files.sort_by(|a, b| (&a.asset, &a.month).cmp(&(&b.asset, &b.month)));
        let mut rows: PerAsset<Vec<Row>> = PerAsset::default();
        for record in files {
            let asset = Asset::ALL
                .into_iter()
                .find(|a| a.symbol() == record.asset)
                .ok_or_else(|| Error::Data(format!("unknown asset {}", record.asset)))?;
            let raw = read(&dir.join(&record.path))?;
            if sha256_hex(&raw) != record.sha256 {
                return Err(Error::Data(format!(
                    "{}: SHA-256 differs from the manifest; fetch again",
                    record.path
                )));
            }
            let text = std::str::from_utf8(&raw)
                .map_err(|_| Error::Data(format!("{}: not UTF-8", record.path)))?;
            let parsed = parse_rows(text, record)?;
            let all = rows.get_mut(asset);
            if let (Some(before), Some(after)) = (all.last(), parsed.first())
                && after.time <= before.time
            {
                return Err(Error::Data(format!(
                    "{}: overlaps the month before",
                    record.path
                )));
            }
            all.extend(parsed);
        }
        let mut history = Self::align(&rows)?;
        history.source = Some(Source {
            url: manifest.source,
            fetched_at: manifest.fetched_at,
            from: manifest.from,
            to: manifest.to,
            files: manifest.files.len(),
        });
        Ok(history)
    }

    /// Puts per-asset rows (each in strictly increasing minutes) on one minute grid,
    /// from the first minute all assets have data to the last. Where an asset has no
    /// row for a minute, its last close is carried forward.
    ///
    /// # Errors
    /// [`Error::Data`] if an asset has no rows or the assets' ranges do not overlap.
    pub fn align(rows: &PerAsset<Vec<Row>>) -> Result<Self, Error> {
        let first = |a: Asset| rows.get(a).first().map(|r| r.time);
        let last = |a: Asset| rows.get(a).last().map(|r| r.time);
        let missing = || Error::Data("an asset has no prices".to_owned());
        let start = Asset::ALL
            .into_iter()
            .map(first)
            .try_fold(i64::MIN, |m, t| t.map(|t| m.max(t)))
            .ok_or_else(missing)?;
        let end = Asset::ALL
            .into_iter()
            .map(last)
            .try_fold(i64::MAX, |m, t| t.map(|t| m.min(t)))
            .ok_or_else(missing)?;
        if start > end {
            return Err(Error::Data(
                "the assets' price ranges do not overlap".to_owned(),
            ));
        }
        // Each asset's cursor: the next row at or after the current minute, and the last
        // close before it.
        let mut cursors = PerAsset::try_from_fn(|a| {
            let all = rows.get(a);
            let next = all.partition_point(|r| r.time < start);
            let before = next
                .checked_sub(1)
                .and_then(|i| all.get(i))
                .or_else(|| all.get(next))
                .map(|r| r.close)
                .ok_or_else(missing)?;
            Ok::<_, Error>((next, before))
        })?;
        let span = end.checked_sub(start).ok_or(Error::Overflow)?;
        let minutes = usize::try_from(span / 60).map_err(|_| Error::Overflow)?;
        let mut bars = Vec::with_capacity(minutes.saturating_add(1));
        let mut filled = PerAsset::<u64>::default();
        let mut time = start;
        while time <= end {
            let mut bar = Bar::flat(time, Prices::default());
            for asset in Asset::ALL {
                let (next, before) = cursors.get_mut(asset);
                let row = match rows.get(asset).get(*next) {
                    Some(row) if row.time == time => {
                        *next = next.saturating_add(1);
                        *row
                    }
                    _ => {
                        let gap = filled.get_mut(asset);
                        *gap = gap.saturating_add(1);
                        Row {
                            time,
                            high: *before,
                            low: *before,
                            close: *before,
                        }
                    }
                };
                *before = row.close;
                *bar.high.get_mut(asset) = row.high;
                *bar.low.get_mut(asset) = row.low;
                *bar.close.get_mut(asset) = row.close;
            }
            bars.push(bar);
            time = time.checked_add(60).ok_or(Error::Overflow)?;
        }
        Ok(Self {
            bars,
            filled,
            source: None,
        })
    }
}

fn parse_rows(text: &str, record: &FileRecord) -> Result<Vec<Row>, Error> {
    let bad = |line: usize, what: &str| Error::Data(format!("{} line {line}: {what}", record.path));
    let mut lines = text.lines();
    if lines.next() != Some(HEADER) {
        return Err(bad(1, "expected the header `time,high,low,close`"));
    }
    let mut rows: Vec<Row> = Vec::with_capacity(record.rows);
    for (index, line) in lines.enumerate() {
        let number = index.saturating_add(2);
        let mut fields = line.split(',');
        let (Some(time), Some(high), Some(low), Some(close), None) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
        ) else {
            return Err(bad(number, "expected four fields"));
        };
        let time: i64 = time.parse().map_err(|_| bad(number, "not a time"))?;
        let row = Row {
            time,
            high: parse_price(high)?,
            low: parse_price(low)?,
            close: parse_price(close)?,
        };
        if time % 60 != 0 || rows.last().is_some_and(|r| r.time >= time) {
            return Err(bad(number, "minutes out of order"));
        }
        if !(row.low.is_positive() && row.low <= row.close && row.close <= row.high) {
            return Err(bad(number, "expected 0 < low <= close <= high"));
        }
        rows.push(row);
    }
    let (Some(first), Some(last)) = (rows.first(), rows.last()) else {
        return Err(bad(2, "no rows"));
    };
    if rows.len() != record.rows || first.time != record.first || last.time != record.last {
        return Err(Error::Data(format!(
            "{}: rows or range differ from the manifest",
            record.path
        )));
    }
    Ok(rows)
}

/// The bytes of `path`.
pub(crate) fn read(path: &Path) -> Result<Vec<u8>, Error> {
    std::fs::read(path).map_err(|source| Error::Io {
        path: path.display().to_string(),
        source,
    })
}

/// The SHA-256 of `raw` in lowercase hex, as the manifests write it.
pub(crate) fn sha256_hex(raw: &[u8]) -> String {
    Sha256::digest(raw)
        .iter()
        .fold(String::with_capacity(64), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;

    fn usd(dollars: i64) -> Usd {
        Usd::from_micros(dollars * 1_000_000)
    }

    fn row(minute: i64, close: i64) -> Row {
        Row {
            time: minute * 60,
            high: usd(close + 1),
            low: usd(close - 1),
            close: usd(close),
        }
    }

    #[test]
    fn gaps_carry_the_last_close_forward() {
        let rows = PerAsset {
            sol: vec![row(0, 100), row(1, 101), row(2, 102), row(3, 103)],
            eth: vec![row(1, 2_000), row(3, 2_003)],
            btc: vec![
                row(0, 50_000),
                row(1, 50_001),
                row(2, 50_002),
                row(3, 50_003),
                row(4, 50_004),
            ],
        };
        let history = History::align(&rows).unwrap();
        // ETH starts at minute 1 and SOL ends at minute 3.
        let times: Vec<i64> = history.bars.iter().map(|b| b.time).collect();
        assert_eq!(times, [60, 120, 180]);
        let eth: Vec<Usd> = history.bars.iter().map(|b| b.close.eth).collect();
        assert_eq!(eth, [usd(2_000), usd(2_000), usd(2_003)]);
        // The filled minute is flat at the last close.
        assert_eq!(history.bars[1].high.eth, usd(2_000));
        assert_eq!(history.bars[1].low.eth, usd(2_000));
        assert_eq!(
            history.filled,
            PerAsset {
                sol: 0,
                eth: 1,
                btc: 0
            }
        );
    }

    #[test]
    fn ranges_must_overlap() {
        let rows = PerAsset {
            sol: vec![row(0, 100)],
            eth: vec![row(5, 2_000)],
            btc: vec![row(0, 50_000)],
        };
        assert!(History::align(&rows).is_err());
        let empty = PerAsset {
            sol: vec![],
            eth: vec![row(0, 2_000)],
            btc: vec![row(0, 50_000)],
        };
        assert!(History::align(&empty).is_err());
    }

    fn record(rows: usize, first: i64, last: i64) -> FileRecord {
        FileRecord {
            asset: "SOL".to_owned(),
            month: "2026-02".to_owned(),
            path: "SOL/2026-02.csv".to_owned(),
            sha256: String::new(),
            rows,
            first,
            last,
        }
    }

    #[test]
    fn rows_are_checked() {
        let good = "time,high,low,close\n60,2,1,1.5\n120,3,2,2\n";
        assert_eq!(parse_rows(good, &record(2, 60, 120)).unwrap().len(), 2);
        assert!(parse_rows(good, &record(3, 60, 120)).is_err(), "row count");
        assert!(
            parse_rows(good, &record(2, 0, 120)).is_err(),
            "first minute"
        );
        for bad in [
            "time,open,high,low,close\n60,1,2,1,1.5\n",
            "time,high,low,close\n61,2,1,1.5\n",
            "time,high,low,close\n120,2,1,1.5\n60,2,1,1.5\n",
            "time,high,low,close\n60,2,1,2.5\n",
            "time,high,low,close\n60,2,0,0\n",
            "time,high,low,close\n60,2,1\n",
            "time,high,low,close\n",
        ] {
            assert!(parse_rows(bad, &record(1, 60, 60)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn files_are_checked_against_the_manifest() {
        let dir = std::env::temp_dir().join(format!("ballast-backtest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for asset in Asset::ALL {
            std::fs::create_dir_all(dir.join(asset.symbol())).unwrap();
        }
        let csv = "time,high,low,close\n60,2,1,1.5\n120,3,2,2\n";
        let entry = |asset: &str| {
            format!(
                r#"{{"asset":"{asset}","month":"1970-01","path":"{asset}/1970-01.csv","sha256":"{}","rows":2,"first":60,"last":120}}"#,
                sha256_hex(csv.as_bytes())
            )
        };
        let manifest = format!(
            r#"{{"format":1,"source":"test","interval":"1m","from":"1970-01","to":"1970-01","fetched_at":"now","files":[{},{},{}]}}"#,
            entry("SOL"),
            entry("ETH"),
            entry("BTC")
        );
        std::fs::write(dir.join("manifest.json"), manifest).unwrap();
        for asset in Asset::ALL {
            std::fs::write(dir.join(asset.symbol()).join("1970-01.csv"), csv).unwrap();
        }
        let history = History::load(&dir).unwrap();
        assert_eq!(history.bars.len(), 2);
        assert_eq!(history.source.unwrap().files, 3);

        std::fs::write(dir.join("ETH/1970-01.csv"), csv.replace("1.5", "1.6")).unwrap();
        let error = History::load(&dir).unwrap_err().to_string();
        assert!(error.contains("SHA-256"), "{error}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
