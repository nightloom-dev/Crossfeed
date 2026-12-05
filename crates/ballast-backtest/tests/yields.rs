//! The yield backtest of `ballast-plan.md`, phase 9: every strategy with its default
//! settings held through 2024–2026, on Binance's minute prices, Kamino's daily rates and
//! Binance's funding. What the tests show is in `docs/research/yield-backtest.md`.
//!
//! The data is never committed, so the tests are ignored by default. Fetch it and run
//! the tests with the report:
//!
//! ```text
//! make backtest-data backtest-rates
//! make backtest-yields
//! ```
#![allow(
    clippy::unwrap_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    missing_docs
)]

use std::path::PathBuf;
use std::sync::OnceLock;

use ballast_backtest::rates::{DAY, Rates, Reserve};
use ballast_backtest::report::day;
use ballast_backtest::strategies::{STRATEGIES, Strategy, WIDER_BAND, WIDEST_BAND};
use ballast_backtest::yields::{Earned, Hold, earn_all, rolling, span, whole};
use ballast_backtest::{Bar, History};
use ballast_math::Usd;

const NEEDS_DATA: &str = "needs the fetched data: make backtest-data backtest-rates";

/// Days a window is held, and days between the starts of two windows.
const DAYS: u32 = 90;
const STEP: u32 = 30;

struct Data {
    history: History,
    rates: Rates,
    span: (i64, i64),
}

/// The prices and the rates, loaded once for all tests, and the days they share.
fn data() -> &'static Data {
    static LOADED: OnceLock<Data> = OnceLock::new();
    LOADED.get_or_init(|| {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let history = History::load(&dir.join("data"))
            .unwrap_or_else(|error| panic!("data: {error}; {NEEDS_DATA}"));
        let rates = Rates::load(&dir.join("data-rates"))
            .unwrap_or_else(|error| panic!("data-rates: {error}; {NEEDS_DATA}"));
        let collaterals: Vec<_> = STRATEGIES.iter().map(|s| s.collateral).collect();
        let span = span(&collaterals, &history.bars, &rates).unwrap();
        Data {
            history,
            rates,
            span,
        }
    })
}

fn bars() -> &'static [Bar] {
    &data().history.bars
}

fn hold(holds: &[Hold]) -> Vec<Earned> {
    earn_all(holds, bars(), &data().rates).unwrap()
}

/// Every strategy's windows with its defaults, in the order of `STRATEGIES`, held once
/// for all tests.
fn defaults() -> &'static [Vec<Earned>] {
    static HELD: OnceLock<Vec<Vec<Earned>>> = OnceLock::new();
    HELD.get_or_init(|| STRATEGIES.iter().map(windows).collect())
}

fn windows(strategy: &Strategy) -> Vec<Earned> {
    hold(&rolling(strategy, data().span, DAYS, STEP))
}

fn by_key(key: &str) -> &'static [Earned] {
    let index = STRATEGIES.iter().position(|s| s.key == key).unwrap();
    &defaults()[index]
}

fn strategy(key: &str) -> Strategy {
    *STRATEGIES.iter().find(|s| s.key == key).unwrap()
}

/// `amount` as basis points of what the hold opened with, a year: times 365 over its
/// days.
fn a_year(amount: Usd, earned: &Earned) -> i64 {
    let scaled = i128::from(amount.micros()) * 3_650_000;
    let base = i128::from(earned.opened.micros()) * i128::from(earned.hold.days);
    i64::try_from(scaled.div_euclid(base)).unwrap()
}

fn total(earned: &Earned) -> i64 {
    a_year(earned.income.total().unwrap(), earned)
}

fn median(mut values: Vec<i64>) -> i64 {
    values.sort_unstable();
    let middle = values.len() / 2;
    if values.len() % 2 == 1 {
        values[middle]
    } else {
        (values[middle - 1] + values[middle]).div_euclid(2)
    }
}

fn year(earned: &Earned) -> String {
    day(earned.hold.start)[..4].to_owned()
}

/// The share of the opening positions still open at the end, in basis points.
fn kept(earned: &Earned) -> i64 {
    earned.metrics.kept_end.unwrap()
}

fn cut(earned: &Earned) -> bool {
    kept(earned) < 9_000
}

/// The window of `windows` from `date`.
fn from<'a>(windows: &'a [Earned], date: &str) -> &'a Earned {
    windows
        .iter()
        .find(|earned| day(earned.hold.start) == date)
        .unwrap()
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn kamino_gives_each_day_its_end() {
    // Kamino labels a day with its start and gives the values at its end: its SOL price
    // matches Binance's close at the next midnight, not at the label's own.
    let bars = bars();
    let first = bars[0].time;
    let close_at = |time: i64| -> Option<i64> {
        let index = usize::try_from((time - 60 - first) / 60).ok()?;
        bars.get(index)
            .filter(|bar| bar.time + 60 == time)
            .map(|bar| bar.close.sol.micros())
    };
    let gap = |shift: i64| {
        let gaps: Vec<i64> = data()
            .rates
            .reserve(Reserve::MainSol)
            .unwrap()
            .iter()
            .filter_map(|day| {
                let binance = close_at(day.time - shift)?;
                Some(((day.price.micros() - binance) * 10_000 / binance).abs())
            })
            .collect();
        assert!(gaps.len() > 900, "{} days", gaps.len());
        median(gaps)
    };
    assert!(gap(0) <= 20, "at the day's end: {} bps", gap(0));
    assert!(gap(DAY) >= 150, "at the label's midnight: {} bps", gap(DAY));
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn with_the_defaults_no_hold_is_liquidated() {
    let span = data().span;
    assert_eq!(day(span.0), "2024-02-28");
    assert_eq!(day(span.1), "2026-10-31");
    for windows in defaults() {
        assert_eq!(windows.len(), 30);
        assert!(windows.iter().all(|w| !w.metrics.liquidated()));
    }
    let wholes: Vec<Hold> = STRATEGIES.iter().map(|s| whole(s, span).unwrap()).collect();
    assert!(hold(&wholes).iter().all(|w| !w.metrics.liquidated()));
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn the_yields_fell_year_by_year() {
    for key in ["jlp-1x", "jlp-2x", "lst"] {
        let by_year = |y: &str| {
            median(
                by_key(key)
                    .iter()
                    .filter(|w| year(w) == y)
                    .map(total)
                    .collect(),
            )
        };
        let (a, b, c) = (by_year("2024"), by_year("2025"), by_year("2026"));
        assert!(a > b && b > c && c > 0, "{key}: {a} {b} {c}");
    }
    // 9.1 at 1× earned about 20% a year at the median window, mostly JLP's own yield.
    let jlp = by_key("jlp-1x");
    let median_total = median(jlp.iter().map(total).collect());
    assert!((1_500..=2_500).contains(&median_total), "{median_total}");
    let own = median(jlp.iter().map(|w| a_year(w.income.collateral, w)).collect());
    assert!(own * 2 > median_total, "{own} of {median_total}");
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn the_second_jlp_adds_little_and_cuts_the_hedge() {
    let one = by_key("jlp-1x");
    let two = by_key("jlp-2x");
    let gain = median(two.iter().map(total).collect()) - median(one.iter().map(total).collect());
    assert!((0..1_000).contains(&gain), "{gain}");
    let borrow = median(two.iter().map(|w| a_year(w.income.borrow, w)).collect());
    assert!(borrow < -800, "{borrow}");
    assert_eq!(one.iter().filter(|w| cut(w)).count(), 0);
    assert!(two.iter().filter(|w| cut(w)).count() >= 5);
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn the_lst_basis_lives_on_funding() {
    let lst = by_key("lst");
    assert!(median(lst.iter().map(total).collect()) > 0);
    // Without Binance's interest part of funding, the median window loses money.
    let without = median(
        lst.iter()
            .map(|w| {
                let income = w.income.total().unwrap();
                a_year(income.checked_sub(w.income.funding_baseline).unwrap(), w)
            })
            .collect(),
    );
    assert!(without < 0, "{without}");
    // Staking alone is about 6–7% a year.
    let staking = median(lst.iter().map(|w| a_year(w.income.collateral, w)).collect());
    assert!((500..=800).contains(&staking), "{staking}");
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn held_without_a_rebuild_the_hedges_go() {
    let span = data().span;
    let keys = ["jlp-1x", "jlp-2x", "lst"];
    let holds: Vec<Hold> = keys
        .iter()
        .map(|key| whole(&strategy(key), span).unwrap())
        .collect();
    let held = hold(&holds);
    let made = |earned: &Earned| earned.income.total().unwrap().micros() / 1_000_000;
    let [one, two, lst] = held.as_slice() else {
        panic!("three holds")
    };
    // 9.1 at 1× cut about a third of its hedge and still made money from JLP.
    assert!((5_000..8_000).contains(&kept(one)), "{}", kept(one));
    assert!(made(one) > 5_000, "{}", made(one));
    assert!(a_year(one.income.prices, one) < 0);
    // 9.1 at 2× and 9.3 lost all of it; 9.3 lost half its capital.
    assert_eq!(kept(two), 0);
    assert_eq!(kept(lst), 0);
    assert!(made(lst) < -4_000, "{}", made(lst));
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn a_wider_band_cuts_2x_jlp_before_the_crash_of_2025() {
    let base = strategy("jlp-2x");
    let held = hold(
        &[base, base.with_trading_band(WIDER_BAND)].map(|strategy| Hold {
            strategy,
            start: from(by_key("jlp-2x"), "2024-12-24").hold.start,
            days: DAYS,
        }),
    );
    let [default, wider] = held.as_slice() else {
        panic!("two holds")
    };
    assert_eq!(kept(default), 10_000);
    assert!(default.income.total().unwrap().is_positive());
    assert!(kept(wider) < 1_000, "{}", kept(wider));
    let lost = wider.income.total().unwrap().micros() * 100 / wider.opened.micros();
    assert!(lost < -40, "{lost}%");
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn the_widest_band_costs_9_3_interest_and_cuts() {
    let lst = by_key("lst");
    let widest = windows(&strategy("lst").with_trading_band(WIDEST_BAND));
    let borrow =
        |windows: &[Earned]| median(windows.iter().map(|w| a_year(w.income.borrow, w)).collect());
    let extra = borrow(lst) - borrow(&widest);
    assert!((50..=150).contains(&extra), "{extra}");
    let cuts = |windows: &[Earned]| windows.iter().filter(|w| cut(w)).count();
    assert!(cuts(&widest) > cuts(lst));
}

#[test]
#[ignore = "needs the fetched data: make backtest-data backtest-rates"]
fn jlp_hedged_at_its_holdings_misses_its_delta() {
    // From 2024-08-26 SOL rose 60%; JLP's traders were long, so JLP rose less than its
    // holdings, and the hedge of its holdings lost about a tenth of the capital.
    let window = from(by_key("jlp-1x"), "2024-08-26");
    let bars = window.hold.bars(bars()).unwrap();
    let (open, close) = (bars[0].close.sol, bars[bars.len() - 1].close.sol);
    assert!(
        close.micros() * 10 > open.micros() * 15,
        "{open:?} {close:?}"
    );
    let own = window.income.collateral.micros() * 100 / window.opened.micros();
    assert!(own <= -8, "{own}%");
    assert!(total(window) < 0);
}
