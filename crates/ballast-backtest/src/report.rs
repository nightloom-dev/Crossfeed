//! Formatting for the Markdown report: money, percentages, dates and tables.

/// Micro-dollars as whole dollars with thousands separators, e.g. `$12,345`.
#[must_use]
pub fn dollars(micros: i128) -> String {
    let rounded = micros.saturating_add(500_000).div_euclid(1_000_000);
    let sign = if rounded < 0 { "-" } else { "" };
    format!("{sign}${}", thousands(rounded.unsigned_abs()))
}

/// Micro-dollars with cents, e.g. `$1,234.56`.
#[must_use]
pub fn cents(micros: i128) -> String {
    let cents = micros.saturating_add(5_000).div_euclid(10_000);
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    format!("{sign}${}.{:02}", thousands(abs / 100), abs % 100)
}

/// Basis points as a percentage with one decimal, e.g. `12.3%`.
#[must_use]
pub fn percent(bps: i64) -> String {
    let tenths = i128::from(bps).saturating_add(5).div_euclid(10);
    let sign = if tenths < 0 { "-" } else { "" };
    let abs = tenths.unsigned_abs();
    format!("{sign}{}.{}%", abs / 10, abs % 10)
}

/// `n / d` with one decimal, e.g. `2.5`; `-` if `d` is zero.
#[must_use]
pub fn per(n: u64, d: u64) -> String {
    let rounded = u128::from(n)
        .saturating_mul(10)
        .saturating_add(u128::from(d) / 2);
    match rounded.checked_div(u128::from(d)) {
        Some(tenths) => format!("{}.{}", thousands(tenths / 10), tenths % 10),
        None => "-".to_owned(),
    }
}

/// Unix seconds as a UTC date and time, e.g. `2026-02-05 14:23`.
#[must_use]
pub fn date(unix: i64) -> String {
    let seconds = unix.rem_euclid(86_400);
    format!(
        "{} {:02}:{:02}",
        day(unix),
        seconds / 3_600,
        seconds % 3_600 / 60
    )
}

/// Unix seconds as a UTC date, e.g. `2026-02-05`.
#[must_use]
pub fn day(unix: i64) -> String {
    let (year, month, day) = civil(unix.div_euclid(86_400));
    format!("{year:04}-{month:02}-{day:02}")
}

/// A UTC date, `YYYY-MM-DD`, or a date and time, `YYYY-MM-DDTHH:MM`, as Unix seconds.
#[must_use]
pub fn parse_time(text: &str) -> Option<i64> {
    let (date, time) = match text.split_once('T') {
        Some((date, time)) => (date, Some(time)),
        None => (text, None),
    };
    let mut parts = date.split('-');
    let mut next = || parts.next().and_then(|part| part.parse::<i64>().ok());
    let (year, month, day) = (next()?, next()?, next()?);
    if parts.next().is_some() {
        return None;
    }
    let seconds = match time {
        None => 0,
        Some(time) => {
            let (hours, minutes) = time.split_once(':')?;
            let (hours, minutes) = (hours.parse::<i64>().ok()?, minutes.parse::<i64>().ok()?);
            if !(0..24).contains(&hours) || !(0..60).contains(&minutes) {
                return None;
            }
            hours
                .checked_mul(3_600)?
                .checked_add(minutes.checked_mul(60)?)?
        }
    };
    days_from_civil(year, month, day)?
        .checked_mul(86_400)?
        .checked_add(seconds)
}

/// Days from 1970-01-01 to a date, by Howard Hinnant's `days_from_civil`; `None` for
/// dates that do not exist, such as 2026-02-30.
fn days_from_civil(year: i64, month: i64, day: i64) -> Option<i64> {
    if !(1..=9_999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = year.checked_sub(i64::from(month <= 2))?;
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let shifted = if month > 2 {
        month.checked_sub(3)?
    } else {
        month.checked_add(9)?
    };
    let doy = shifted.checked_mul(153)?.checked_add(2)? / 5;
    let doy = doy.checked_add(day)?.checked_sub(1)?;
    let doe = yoe
        .checked_mul(365)?
        .checked_add(yoe / 4)?
        .checked_sub(yoe / 100)?
        .checked_add(doy)?;
    let days = era
        .checked_mul(146_097)?
        .checked_add(doe)?
        .checked_sub(719_468)?;
    (civil(days) == (year, month, day)).then_some(days)
}

/// The date `days` after 1970-01-01, by Howard Hinnant's `civil_from_days`.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days.saturating_add(719_468);
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = doe
        .saturating_sub(doe / 1_460)
        .saturating_add(doe / 36_524)
        .saturating_sub(doe / 146_096)
        / 365;
    let doy = doe.saturating_sub(
        yoe.saturating_mul(365)
            .saturating_add(yoe / 4)
            .saturating_sub(yoe / 100),
    );
    let mp = doy.saturating_mul(5).saturating_add(2) / 153;
    let day = doy
        .saturating_sub(mp.saturating_mul(153).saturating_add(2) / 5)
        .saturating_add(1);
    let month = if mp < 10 {
        mp.saturating_add(3)
    } else {
        mp.saturating_sub(9)
    };
    let year = yoe
        .saturating_add(era.saturating_mul(400))
        .saturating_add(i64::from(month <= 2));
    (year, month, day)
}

fn thousands(n: u128) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len().saturating_mul(4) / 3);
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && digits.len().saturating_sub(i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A Markdown table.
#[must_use]
pub fn table(header: &[&str], rows: &[Vec<String>]) -> String {
    let line = |cells: &[String]| format!("| {} |\n", cells.join(" | "));
    let mut out = line(&header.iter().map(|h| (*h).to_owned()).collect::<Vec<_>>());
    out.push_str(&line(
        &header.iter().map(|_| "---".to_owned()).collect::<Vec<_>>(),
    ));
    for row in rows {
        out.push_str(&line(row));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn money_and_ratios() {
        assert_eq!(dollars(12_345_499_999), "$12,345");
        assert_eq!(dollars(-1_500_000), "-$1");
        assert_eq!(dollars(0), "$0");
        assert_eq!(cents(1_234_567_890), "$1,234.57");
        assert_eq!(cents(-50_000), "-$0.05");
        assert_eq!(percent(1_234), "12.3%");
        assert_eq!(percent(-55), "-0.5%");
        assert_eq!(percent(1_000_000), "10000.0%");
        assert_eq!(per(5, 2), "2.5");
        assert_eq!(per(1, 0), "-");
        assert_eq!(per(12_345, 1), "12,345.0");
    }

    #[test]
    fn dates_in_utc() {
        assert_eq!(date(0), "1970-01-01 00:00");
        // 2026-02-05 14:23 UTC.
        assert_eq!(date(1_770_301_380), "2026-02-05 14:23");
        assert_eq!(date(1_709_208_000), "2024-02-29 12:00");
        assert_eq!(date(1_704_067_199), "2023-12-31 23:59");
        assert_eq!(day(1_704_067_199), "2023-12-31");
        assert_eq!(day(-1), "1969-12-31");
    }

    #[test]
    fn times_parse_back() {
        assert_eq!(parse_time("1970-01-01"), Some(0));
        assert_eq!(parse_time("2026-02-05T14:23"), Some(1_770_301_380));
        assert_eq!(parse_time("2024-02-29T12:00"), Some(1_709_208_000));
        for unix in [1_704_067_140, 1_709_208_000, 1_770_301_380, 4_102_444_740] {
            let text = date(unix).replace(' ', "T");
            assert_eq!(parse_time(&text), Some(unix), "{text}");
        }
        for bad in [
            "2026-02-30",
            "2025-02-29",
            "2026-13-01",
            "2026-1",
            "2026-01-01-1",
            "2026-01-01T24:00",
            "2026-01-01T1",
            "x",
        ] {
            assert_eq!(parse_time(bad), None, "{bad}");
        }
    }

    #[test]
    fn tables_in_markdown() {
        let rows = vec![vec!["1".to_owned(), "2".to_owned()]];
        assert_eq!(
            table(&["a", "b"], &rows),
            "| a | b |\n| --- | --- |\n| 1 | 2 |\n"
        );
    }
}
