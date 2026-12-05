//! The strategies replayed through the episodes: the scenario tests of
//! `ballast-plan.md`, phase 9, and their report (`docs/research/crash-scenarios.md`).

use crate::engine::{Policy, Record};
use crate::episodes::Episode;
use crate::parallel;
use crate::strategies::{Replay, Strategy};
use crate::{Bar, Error, Marks};

/// How often the autopilot checks the account, if it runs at all.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Checks {
    /// The autopilot checks every so many minutes.
    Every(u32),
    /// No autopilot: the account holds its positions and the venues liquidate them.
    Never,
}

impl Checks {
    /// The policy that runs `strategy` this way.
    #[must_use]
    pub const fn policy(self, strategy: &Strategy) -> Policy {
        match self {
            Self::Every(interval) => strategy.autopilot(interval),
            Self::Never => Policy::Plain,
        }
    }
}

/// One replay: a strategy through an episode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Case {
    /// The strategy, with the settings to replay.
    pub strategy: Strategy,
    /// The window of history.
    pub episode: Episode,
    /// How often the autopilot checks.
    pub checks: Checks,
    /// What the venues' liquidation checks see.
    pub marks: Marks,
}

/// A case and what it did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    /// The case.
    pub case: Case,
    /// What replaying it did.
    pub replay: Replay,
}

/// The episode's minutes, from the first of `histories` that holds all of them.
///
/// # Errors
/// [`Error::Data`] if none does.
pub fn window<'a>(episode: &Episode, histories: &[&'a [Bar]]) -> Result<&'a [Bar], Error> {
    histories
        .iter()
        .find_map(|bars| episode.bars(bars))
        .ok_or_else(|| {
            Error::Data(format!(
                "no prices for all of {}: {} days from {}",
                episode.key, episode.days, episode.start
            ))
        })
}

/// Replays every case on all CPUs and returns the outcomes in the order of `cases`.
///
/// # Errors
/// As [`window`], before anything runs; otherwise as [`Strategy::replay`];
/// [`Error::Panic`] if a worker thread panicked.
pub fn replay_all(cases: &[Case], histories: &[&[Bar]]) -> Result<Vec<Outcome>, Error> {
    let jobs = cases
        .iter()
        .map(|case| Ok((case, window(&case.episode, histories)?)))
        .collect::<Result<Vec<_>, Error>>()?;
    parallel::map(&jobs, |&(case, bars)| replay(case, bars))
}

/// Replays one case on its window.
fn replay(case: &Case, bars: &[Bar]) -> Result<Outcome, Error> {
    let policy = case.checks.policy(&case.strategy);
    Ok(Outcome {
        case: *case,
        replay: case
            .strategy
            .replay(bars, &policy, case.marks, Record::NOTHING)?,
    })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;
    use crate::episodes::EPISODES;
    use crate::strategies::STRATEGIES;
    use crate::{PerAsset, Prices};
    use ballast_math::Usd;

    /// Minutes from `start` with SOL drifting up a cent a minute.
    fn bars(start: i64, minutes: i64) -> Vec<Bar> {
        (0..minutes)
            .map(|m| {
                let prices: Prices = PerAsset {
                    sol: Usd::from_micros(100_000_000 + m * 10_000),
                    eth: Usd::from_micros(2_000_000_000),
                    btc: Usd::from_micros(50_000_000_000),
                };
                Bar::flat(start + m * 60, prices)
            })
            .collect()
    }

    fn short(key: &'static str, start: &'static str) -> Episode {
        Episode {
            key,
            name: key,
            start,
            days: 1,
            story: "",
        }
    }

    #[test]
    fn every_case_replays_in_order_from_the_history_that_holds_it() {
        let early = short("early", "2021-01-02");
        let late = short("late", "2025-01-02");
        let old = bars(early.start_time().unwrap(), 1_440);
        let new = bars(late.start_time().unwrap() - 600, 2_000);
        let mut cases = Vec::new();
        for episode in [late, early] {
            for strategy in &STRATEGIES {
                for checks in [Checks::Every(1), Checks::Every(5), Checks::Never] {
                    cases.push(Case {
                        strategy: *strategy,
                        episode,
                        checks,
                        marks: Marks::Extremes,
                    });
                }
            }
        }
        let outcomes = replay_all(&cases, &[&old, &new]).unwrap();
        assert_eq!(outcomes.len(), cases.len());
        for (outcome, case) in outcomes.iter().zip(&cases) {
            assert_eq!(outcome.case, *case);
            assert_eq!(outcome.replay.run.metrics.minutes, 1_440);
            // The same case alone gives the same outcome.
            let bars = window(&case.episode, &[&old, &new]).unwrap();
            assert_eq!(outcome.replay, replay(case, bars).unwrap().replay);
        }
        // The late episode starts ten minutes into the newer history.
        let late_bars = window(&late, &[&old, &new]).unwrap();
        assert_eq!(late_bars[0].time, late.start_time().unwrap());
        assert_eq!(late_bars.len(), 1_440);
    }

    #[test]
    fn a_missing_episode_fails_before_anything_runs() {
        let case = Case {
            strategy: STRATEGIES[0],
            episode: EPISODES[0],
            checks: Checks::Never,
            marks: Marks::Closes,
        };
        let error = replay_all(&[case], &[]).unwrap_err();
        assert_eq!(
            error.to_string(),
            "price data: no prices for all of may-2021: 45 days from 2021-05-05"
        );
        assert_eq!(replay_all(&[], &[]).unwrap().len(), 0);
    }
}
