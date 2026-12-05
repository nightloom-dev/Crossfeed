//! Many runs over a history: rolling windows, configurations and their summaries.

use std::{num::NonZero, ops::Range};

use crate::engine::{Metrics, Policy, Record, run};
use crate::num::{add, wide};
use crate::{Account, Bar, Basket, Error, Opening, Venues};

/// Hedge ratios, in basis points of JLP's crypto, that still count as neutral.
const NEUTRAL: std::ops::RangeInclusive<i64> = 9_000..=11_000;

/// One way to hold the strategy: how it opens and who looks after it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Config {
    /// How the account opens.
    pub opening: Opening,
    /// Who looks after it.
    pub policy: Policy,
}

/// Windows of `days` days, one starting every `step` days, within a continuous minute
/// grid of `minutes` bars.
#[must_use]
pub fn windows(minutes: usize, days: u32, step: u32) -> Vec<Range<usize>> {
    let day = 24_usize.saturating_mul(60);
    let length = day.saturating_mul(usize::try_from(days).unwrap_or(usize::MAX));
    let step = day
        .saturating_mul(usize::try_from(step).unwrap_or(usize::MAX))
        .max(1);
    (0..minutes)
        .step_by(step)
        .map(|start| start..start.saturating_add(length))
        .take_while(|window| length > 0 && window.end <= minutes)
        .collect()
}

/// One configuration's outcomes across windows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Summary {
    /// Windows run.
    pub windows: u32,
    /// Windows in which either venue liquidated the account.
    pub liquidated: u32,
    /// Windows in which Phoenix liquidated it.
    pub phoenix_liquidated: u32,
    /// Windows in which Kamino liquidated it.
    pub kamino_liquidated: u32,
    /// Windows with an alert: danger the rule could not remedy.
    pub alerted: u32,
    /// Windows with a check that reached the limit of actions in a row.
    pub busy: u32,
    /// Windows that ended no longer neutral: the hedge shorted less than 90% or more
    /// than 110% of JLP's crypto.
    pub unbalanced: u32,
    /// Actions over all windows.
    pub actions: u64,
    /// Top-ups over all windows.
    pub top_ups: u64,
    /// Withdrawals from Phoenix over all windows.
    pub withdrawals: u64,
    /// Reductions (hedge closes and collateral sales) over all windows.
    pub reductions: u64,
    /// Most actions in one window.
    pub max_actions: u32,
    /// Paid for reductions over all windows, in micro-dollars.
    pub trading_cost: i128,
    /// Lowest Phoenix margin ratio in any window, in basis points.
    pub min_margin_ratio: Option<i64>,
    /// Highest Kamino utilization in any window, in basis points.
    pub max_utilization: i64,
    /// Phoenix equity summed over all minutes of all windows, in micro-dollars.
    pub equity_minutes: i128,
    /// Kamino debt summed over all minutes of all windows, in micro-dollars.
    pub debt_minutes: i128,
    /// Minutes over all windows.
    pub minutes: u64,
}

impl Summary {
    /// Adds one window's metrics.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn add(&mut self, m: &Metrics) -> Result<(), Error> {
        let flag = |b: bool| u32::from(b);
        self.merge(&Self {
            windows: 1,
            liquidated: flag(m.liquidated()),
            phoenix_liquidated: flag(m.phoenix_liquidations > 0),
            kamino_liquidated: flag(m.kamino_liquidations > 0),
            alerted: flag(m.alerts > 0),
            busy: flag(m.busy_checks > 0),
            unbalanced: flag(m.hedge_end.is_some_and(|h| !NEUTRAL.contains(&h))),
            actions: u64::from(m.actions()),
            top_ups: u64::from(m.top_ups),
            withdrawals: u64::from(m.withdrawals()),
            reductions: u64::from(m.hedge_reductions.saturating_add(m.collateral_sales)),
            max_actions: m.actions(),
            trading_cost: wide(m.trading_cost),
            min_margin_ratio: m.min_margin_ratio,
            max_utilization: m.max_utilization,
            equity_minutes: m.equity_minutes,
            debt_minutes: m.debt_minutes,
            minutes: u64::from(m.minutes),
        })
    }

    /// Adds another summary.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn merge(&mut self, o: &Self) -> Result<(), Error> {
        self.windows = self.windows.saturating_add(o.windows);
        self.liquidated = self.liquidated.saturating_add(o.liquidated);
        self.phoenix_liquidated = self.phoenix_liquidated.saturating_add(o.phoenix_liquidated);
        self.kamino_liquidated = self.kamino_liquidated.saturating_add(o.kamino_liquidated);
        self.alerted = self.alerted.saturating_add(o.alerted);
        self.busy = self.busy.saturating_add(o.busy);
        self.unbalanced = self.unbalanced.saturating_add(o.unbalanced);
        self.actions = self.actions.saturating_add(o.actions);
        self.top_ups = self.top_ups.saturating_add(o.top_ups);
        self.withdrawals = self.withdrawals.saturating_add(o.withdrawals);
        self.reductions = self.reductions.saturating_add(o.reductions);
        self.max_actions = self.max_actions.max(o.max_actions);
        self.trading_cost = add(self.trading_cost, o.trading_cost)?;
        self.min_margin_ratio = match (self.min_margin_ratio, o.min_margin_ratio) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        self.max_utilization = self.max_utilization.max(o.max_utilization);
        self.equity_minutes = add(self.equity_minutes, o.equity_minutes)?;
        self.debt_minutes = add(self.debt_minutes, o.debt_minutes)?;
        self.minutes = self.minutes.saturating_add(o.minutes);
        Ok(())
    }
}

/// Opens `config` at the first minute of `bars` and replays them.
///
/// JLP's basket starts from its measured weights ([`Basket::JLP_WEIGHTS`]) at the first
/// minute's close, and the account opens at those prices.
///
/// # Errors
/// [`Error::Data`] for an empty window; otherwise as [`run`].
pub fn run_window(bars: &[Bar], config: &Config, venues: &Venues) -> Result<Metrics, Error> {
    let first = bars
        .first()
        .ok_or_else(|| Error::Data("an empty window".to_owned()))?;
    let basket = Basket::jlp(&first.close)?;
    let account = Account::open(&config.opening, venues, &basket, &first.close)?;
    Ok(run(
        account,
        bars,
        venues,
        &basket,
        &config.policy,
        Record::NOTHING,
    )?
    .metrics)
}

/// Runs every configuration on every window, on all CPUs, and sums each
/// configuration's outcomes.
///
/// # Errors
/// As [`run_window`]; [`Error::Panic`] if a worker thread panicked.
pub fn study(
    bars: &[Bar],
    windows: &[Range<usize>],
    configs: &[Config],
    venues: &Venues,
) -> Result<Vec<Summary>, Error> {
    let per_window = per_window(bars, windows, configs, venues)?;
    let mut totals = vec![Summary::default(); configs.len()];
    for metrics in &per_window {
        for (total, m) in totals.iter_mut().zip(metrics) {
            total.add(m)?;
        }
    }
    Ok(totals)
}

/// Every configuration's metrics in every window: `result[window][config]`.
///
/// # Errors
/// As [`study`].
pub fn per_window(
    bars: &[Bar],
    windows: &[Range<usize>],
    configs: &[Config],
    venues: &Venues,
) -> Result<Vec<Vec<Metrics>>, Error> {
    let threads = std::thread::available_parallelism().map_or(1, NonZero::get);
    let chunk = windows.len().div_ceil(threads).max(1);
    std::thread::scope(|scope| {
        let workers: Vec<_> = windows
            .chunks(chunk)
            .map(|part| {
                scope.spawn(move || {
                    part.iter()
                        .map(|window| {
                            let bars = bars.get(window.clone()).ok_or_else(|| {
                                Error::Data("a window outside the history".to_owned())
                            })?;
                            configs
                                .iter()
                                .map(|config| run_window(bars, config, venues))
                                .collect::<Result<Vec<_>, _>>()
                        })
                        .collect::<Result<Vec<_>, Error>>()
                })
            })
            .collect();
        let mut all = Vec::with_capacity(windows.len());
        for worker in workers {
            all.extend(worker.join().map_err(|_| Error::Panic)??);
        }
        Ok(all)
    })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;

    #[test]
    fn windows_tile_the_history() {
        let day = 1_440;
        let all = windows(10 * day, 3, 2);
        assert_eq!(
            all,
            [
                0..3 * day,
                2 * day..5 * day,
                4 * day..7 * day,
                6 * day..9 * day
            ]
        );
        assert_eq!(windows(day, 3, 1), Vec::<Range<usize>>::new());
        assert_eq!(windows(day, 0, 1), Vec::<Range<usize>>::new());
    }

    #[test]
    fn summaries_add_up() {
        let calm = Metrics {
            top_ups: 2,
            returns: 1,
            min_margin_ratio: Some(30_000),
            max_utilization: 1_000,
            minutes: 10,
            ..Metrics::default()
        };
        let rough = Metrics {
            hedge_reductions: 1,
            phoenix_liquidations: 1,
            first_liquidation: Some(60),
            min_margin_ratio: Some(9_000),
            max_utilization: 2_000,
            minutes: 10,
            ..Metrics::default()
        };
        let mut summary = Summary::default();
        summary.add(&calm).unwrap();
        summary.add(&rough).unwrap();
        assert_eq!(summary.windows, 2);
        assert_eq!(
            (
                summary.liquidated,
                summary.phoenix_liquidated,
                summary.kamino_liquidated
            ),
            (1, 1, 0)
        );
        assert_eq!(
            (
                summary.actions,
                summary.top_ups,
                summary.withdrawals,
                summary.reductions
            ),
            (4, 2, 1, 1)
        );
        assert_eq!(summary.max_actions, 3);
        assert_eq!(summary.min_margin_ratio, Some(9_000));
        assert_eq!(summary.max_utilization, 2_000);
        assert_eq!(summary.minutes, 20);
    }
}
