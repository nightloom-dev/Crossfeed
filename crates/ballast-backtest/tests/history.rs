//! The scenario tests of `ballast-plan.md`, phase 9: every strategy with its default
//! settings through the crashes and rallies of 2021–2026 ([`EPISODES`]), on Binance's
//! minute prices. What they show is in `docs/research/crash-scenarios.md`.
//!
//! The prices are never committed, so the tests are ignored by default. Fetch them and
//! run the tests with the report:
//!
//! ```text
//! make backtest-data backtest-history
//! make backtest-crashes
//! ```
#![allow(
    clippy::unwrap_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    missing_docs
)]

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::OnceLock;

use ballast_backtest::crashes::{Case, Checks, Outcome, replay_all};
use ballast_backtest::episodes::EPISODES;
use ballast_backtest::strategies::{STRATEGIES, Strategy, WIDEST_BAND};
use ballast_backtest::{Bar, History, Marks};

const NEEDS_PRICES: &str = "needs the fetched prices: make backtest-data backtest-history";

/// The prices of 2020–2023 and of 2024–2026, loaded once for all tests.
fn histories() -> [&'static [Bar]; 2] {
    static LOADED: OnceLock<[History; 2]> = OnceLock::new();
    let [old, new] = LOADED.get_or_init(|| {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let load = |name: &str| {
            History::load(&dir.join(name))
                .unwrap_or_else(|error| panic!("{name}: {error}; {NEEDS_PRICES}"))
        };
        [load("data-history"), load("data")]
    });
    [old.bars.as_slice(), new.bars.as_slice()]
}

/// Every strategy through every episode.
fn replay(strategies: &[Strategy], checks: Checks, marks: Marks) -> Vec<Outcome> {
    let cases: Vec<Case> = strategies
        .iter()
        .flat_map(|strategy| {
            EPISODES.iter().map(move |episode| Case {
                strategy: *strategy,
                episode: *episode,
                checks,
                marks,
            })
        })
        .collect();
    replay_all(&cases, &histories()).unwrap()
}

/// The strategy and episode of every outcome that matches.
fn which(outcomes: &[Outcome], matches: impl Fn(&Outcome) -> bool) -> BTreeSet<(&str, &str)> {
    outcomes
        .iter()
        .filter(|outcome| matches(outcome))
        .map(|outcome| (outcome.case.strategy.key, outcome.case.episode.key))
        .collect()
}

fn liquidated(outcome: &Outcome) -> bool {
    outcome.replay.run.metrics.liquidated()
}

fn pairs<'a>(list: &[(&'a str, &'a str)]) -> BTreeSet<(&'a str, &'a str)> {
    list.iter().copied().collect()
}

#[test]
#[ignore = "needs the fetched prices: make backtest-data backtest-history"]
fn with_the_defaults_no_strategy_is_liquidated_when_the_venues_see_closes() {
    let outcomes = replay(&STRATEGIES, Checks::Every(1), Marks::Closes);
    assert_eq!(outcomes.len(), STRATEGIES.len() * EPISODES.len());
    assert_eq!(which(&outcomes, liquidated), BTreeSet::new());
}

/// When the venues see every Binance wick, only May 19–20, 2021 liquidates: four
/// one-minute wicks of SOL, three of which were gone by the minute's close
/// (11:34 +14.3%, 12:51 +24.5%, 12:55 −15.8%; 17:01 the next day +17.4%, closing
/// +12.9%). 9.1 at 1× survives even those: its hedge is 73% SOL.
#[test]
#[ignore = "needs the fetched prices: make backtest-data backtest-history"]
fn at_every_wick_only_may_2021_liquidates_the_defaults() {
    let outcomes = replay(&STRATEGIES, Checks::Every(1), Marks::Extremes);
    assert_eq!(
        which(&outcomes, liquidated),
        pairs(&[
            ("jlp-2x", "may-2021"),
            ("lst", "may-2021"),
            ("trade-jlp-short", "may-2021"),
            ("trade-usdc-long", "may-2021"),
            ("trade-usdc-short", "may-2021"),
        ])
    );
}

/// The Phoenix band at 1000% / 1500% / 2500% of maintenance survives every wick of every
/// episode: what the defaults would cost to survive May 2021 too.
#[test]
#[ignore = "needs the fetched prices: make backtest-data backtest-history"]
fn a_band_of_1000_to_2500_percent_survives_every_wick() {
    let strategies = STRATEGIES.map(|strategy| strategy.with_trading_band(WIDEST_BAND));
    let outcomes = replay(&strategies, Checks::Every(1), Marks::Extremes);
    assert_eq!(which(&outcomes, liquidated), BTreeSet::new());
}

/// Checks every five minutes miss more: the wicks of May 2021 reach 9.1 at 1× too, and a
/// one-minute rise of SOL on 2021-09-07 liquidates the SOL-only shorts.
#[test]
#[ignore = "needs the fetched prices: make backtest-data backtest-history"]
fn checks_every_five_minutes_are_not_enough() {
    let wicks = replay(&STRATEGIES, Checks::Every(5), Marks::Extremes);
    let failed = which(&wicks, liquidated);
    assert!(failed.contains(&("jlp-1x", "may-2021")));
    assert!(failed.contains(&("lst", "sol-rally-2021")));
    let closes = replay(&STRATEGIES, Checks::Every(5), Marks::Closes);
    assert_eq!(which(&closes, liquidated), BTreeSet::new());
}

/// Without the autopilot every strategy is liquidated in at least four episodes, at
/// closes as well as at wicks.
#[test]
#[ignore = "needs the fetched prices: make backtest-data backtest-history"]
fn without_the_autopilot_every_strategy_is_liquidated() {
    let outcomes = replay(&STRATEGIES, Checks::Never, Marks::Closes);
    for strategy in &STRATEGIES {
        let count = outcomes
            .iter()
            .filter(|o| o.case.strategy.key == strategy.key && liquidated(o))
            .count();
        assert!(count >= 4, "{}: {count}", strategy.key);
    }
}

/// The rule's limit (`docs/research/backtest.md`): when Kamino cannot lend more, the rule
/// closes part of the positions, and a hedged account ends long. With the defaults it
/// happens only in the long rallies, and at 1× only in SOL's rallies of 2021 and 2023.
#[test]
#[ignore = "needs the fetched prices: make backtest-data backtest-history"]
fn the_hedge_is_cut_only_in_long_rallies() {
    let hedged: Vec<Strategy> = STRATEGIES
        .iter()
        .filter(|s| ["jlp-1x", "jlp-2x", "lst"].contains(&s.key))
        .copied()
        .collect();
    let outcomes = replay(&hedged, Checks::Every(1), Marks::Closes);
    let cut = which(&outcomes, |o| {
        o.replay
            .run
            .metrics
            .hedge_end
            .is_some_and(|hedge| hedge < 9_000)
    });
    let rallies = [
        "sol-rally-2021",
        "sol-rally-2023",
        "rally-2024",
        "election-2024",
    ];
    for (strategy, episode) in &cut {
        assert!(rallies.contains(episode), "{strategy} in {episode}");
    }
    assert_eq!(
        cut.iter()
            .filter(|(strategy, _)| *strategy == "jlp-1x")
            .copied()
            .collect::<BTreeSet<_>>(),
        pairs(&[("jlp-1x", "sol-rally-2021"), ("jlp-1x", "sol-rally-2023")])
    );
}

/// What the owner of a trading account must be told (9.2): the autopilot keeps adding
/// margin borrowed on Kamino, so a position that keeps losing costs up to the borrow
/// cap, 70% of the capital in USDC, where without it Phoenix would have liquidated
/// the posted margin, about a third.
#[test]
#[ignore = "needs the fetched prices: make backtest-data backtest-history"]
fn a_losing_trade_costs_up_to_the_borrow_cap() {
    let trading: Vec<Strategy> = STRATEGIES
        .iter()
        .filter(|s| s.key.starts_with("trade-usdc"))
        .copied()
        .collect();
    let with = replay(&trading, Checks::Every(1), Marks::Closes);
    let without = replay(&trading, Checks::Never, Marks::Closes);
    let change = |o: &Outcome| {
        let (opened, closed) = (o.replay.opened.micros(), o.replay.closed.micros());
        (closed - opened) * 10_000 / opened
    };
    let mut worst = (0, 0);
    for (a, b) in with.iter().zip(&without) {
        assert_eq!(a.case.episode, b.case.episode);
        // Never more than the cap, 70% of the capital, plus trading costs.
        assert!(change(a) >= -7_100, "{}: {}", a.case.episode.key, change(a));
        worst = (worst.0.min(change(a)), worst.1.min(change(b)));
    }
    assert!(worst.0 <= -6_900, "{worst:?}");
    assert!((-3_700..=-3_200).contains(&worst.1), "{worst:?}");
}
