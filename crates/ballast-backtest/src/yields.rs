//! The yield backtest of `ballast-plan.md`, phase 9: each strategy held over stretches of
//! 2024–2026, earning Kamino's interest, Binance's funding and its collateral's own
//! yield (`docs/research/yield-backtest.md`).
//!
//! Every hold runs the autopilot with the strategy's settings, checking every minute,
//! and the venues see each minute's close: the crashes and their wicks are the scenario
//! tests' ([`crate::crashes`]).

use ballast_math::Usd;

use crate::engine::{Metrics, Record};
use crate::income::{Income, earn};
use crate::parallel;
use crate::rates::{DAY, Rates, Reserve};
use crate::strategies::{Collateral, Strategy};
use crate::{Bar, Error, Marks};

/// Minutes in a day.
const MINUTES: usize = 1_440;
/// Seconds in a minute.
const MINUTE: i64 = 60;

/// A strategy held for whole days from a midnight UTC.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hold {
    /// The strategy, with the settings to hold it with.
    pub strategy: Strategy,
    /// The first minute, a midnight, in Unix seconds.
    pub start: i64,
    /// Days held.
    pub days: u32,
}

impl Hold {
    /// The midnight after the last day.
    ///
    /// # Errors
    /// [`Error::Overflow`] on extreme values.
    pub fn end(&self) -> Result<i64, Error> {
        DAY.checked_mul(i64::from(self.days))
            .and_then(|length| self.start.checked_add(length))
            .ok_or(Error::Overflow)
    }

    /// Its minutes within `bars`, a continuous minute grid.
    ///
    /// # Errors
    /// [`Error::Data`] if `bars` do not hold all of them.
    pub fn bars<'a>(&self, bars: &'a [Bar]) -> Result<&'a [Bar], Error> {
        let missing = || {
            Error::Data(format!(
                "no prices for all of {} days from {}",
                self.days, self.start
            ))
        };
        let first = bars.first().ok_or_else(missing)?.time;
        let offset = self.start.checked_sub(first).ok_or(Error::Overflow)?;
        if offset < 0 || offset % MINUTE != 0 {
            return Err(missing());
        }
        let from = usize::try_from(offset / MINUTE).map_err(|_| Error::Overflow)?;
        let length = usize::try_from(self.days)
            .ok()
            .and_then(|days| days.checked_mul(MINUTES))
            .ok_or(Error::Overflow)?;
        let window = from
            .checked_add(length)
            .and_then(|to| bars.get(from..to))
            .ok_or_else(missing)?;
        let ends = (window.first(), window.last());
        match ends {
            (Some(head), Some(tail))
                if head.time == self.start
                    && tail.time.checked_add(MINUTE) == Some(self.end()?) =>
            {
                Ok(window)
            }
            _ => Err(missing()),
        }
    }
}

/// What a hold made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Earned {
    /// The hold.
    pub hold: Hold,
    /// The account's net value as it opened.
    pub opened: Usd,
    /// What the run did.
    pub metrics: Metrics,
    /// What it earned, by where it came from.
    pub income: Income,
}

/// The midnights between which `bars` and `rates` hold everything that strategies on
/// each of `collaterals` need: the first and the last.
///
/// # Errors
/// [`Error::Rates`] if a reserve's history was not loaded; [`Error::Data`] if there is
/// not a whole day in common.
pub fn span(collaterals: &[Collateral], bars: &[Bar], rates: &Rates) -> Result<(i64, i64), Error> {
    let reserves: Vec<Reserve> = collaterals
        .iter()
        .flat_map(|collateral| {
            let (held, lent) = collateral.reserves();
            [held, lent]
        })
        .collect();
    let (from, until) = rates.span(&reserves)?;
    let (Some(first), Some(last)) = (bars.first(), bars.last()) else {
        return Err(Error::Data("no prices".to_owned()));
    };
    let from = from.max(first.time);
    let until = until.min(last.time.saturating_add(MINUTE));
    // The first midnight at or after `from`, the last at or before `until`.
    let start = from
        .checked_add(DAY.saturating_sub(1))
        .map(|t| t.div_euclid(DAY).saturating_mul(DAY))
        .ok_or(Error::Overflow)?;
    let end = until.div_euclid(DAY).saturating_mul(DAY);
    if end <= start {
        return Err(Error::Data(format!(
            "the prices and rates have no whole day in common between {from} and {until}"
        )));
    }
    Ok((start, end))
}

/// Holds of `strategy` for `days` days, one starting every `step` days from the first
/// midnight of `span`, as many as end by its last.
#[must_use]
pub fn rolling(strategy: &Strategy, span: (i64, i64), days: u32, step: u32) -> Vec<Hold> {
    let (start, end) = span;
    let length = DAY.saturating_mul(i64::from(days));
    let stride = DAY.saturating_mul(i64::from(step.max(1)));
    std::iter::successors(Some(start), |at| at.checked_add(stride))
        .take_while(|at| days > 0 && at.saturating_add(length) <= end)
        .map(|at| Hold {
            strategy: *strategy,
            start: at,
            days,
        })
        .collect()
}

/// `strategy` held over the whole of `span`.
///
/// # Errors
/// [`Error::Overflow`] if the span is longer than `u32::MAX` days.
pub fn whole(strategy: &Strategy, span: (i64, i64)) -> Result<Hold, Error> {
    let (start, end) = span;
    let days = end.saturating_sub(start).div_euclid(DAY);
    Ok(Hold {
        strategy: *strategy,
        start,
        days: u32::try_from(days).map_err(|_| Error::Overflow)?,
    })
}

/// Replays every hold on all CPUs; what each made, in the order of `holds`.
///
/// # Errors
/// As [`Hold::bars`], before anything runs; otherwise as
/// [`Strategy::replay`] and [`earn`]; [`Error::Panic`] if a worker thread panicked.
pub fn earn_all(holds: &[Hold], bars: &[Bar], rates: &Rates) -> Result<Vec<Earned>, Error> {
    let jobs = holds
        .iter()
        .map(|hold| Ok((hold, hold.bars(bars)?)))
        .collect::<Result<Vec<_>, Error>>()?;
    parallel::map(&jobs, |&(hold, window)| hold_one(hold, window, rates))
}

/// Replays one hold on its minutes and accounts for what it earned.
fn hold_one(hold: &Hold, window: &[Bar], rates: &Rates) -> Result<Earned, Error> {
    let strategy = &hold.strategy;
    let first = window
        .first()
        .ok_or_else(|| Error::Data("an empty hold".to_owned()))?;
    let replay = strategy.replay(
        window,
        &strategy.autopilot(1),
        Marks::Closes,
        Record::SNAPSHOTS,
    )?;
    let basket = strategy.collateral.basket(&first.close)?;
    let income = earn(&replay.run.snapshots, strategy.collateral, &basket, rates)?;
    Ok(Earned {
        hold: *hold,
        opened: replay.opened,
        metrics: replay.run.metrics,
        income,
    })
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::rates::{Funding, HOUR, Ppb, ReserveDay};
    use crate::strategies::{STRATEGIES, lst};
    use crate::{PerAsset, Prices};

    /// Flat prices for `days` days from midnight `start`.
    fn bars(start: i64, days: i64) -> Vec<Bar> {
        let prices: Prices = PerAsset {
            sol: Usd::from_micros(100_000_000),
            eth: Usd::from_micros(2_000_000_000),
            btc: Usd::from_micros(50_000_000_000),
        };
        (0..days * 1_440)
            .map(|minute| Bar::flat(start + minute * 60, prices))
            .collect()
    }

    /// Kamino's main market for `days` days and funding of 0.01% every 8 hours, from
    /// midnight `start`.
    fn rates(start: i64, days: i64) -> Rates {
        let history = |price: i64, borrow: i64, supply: i64| {
            (0..=days)
                .map(|d| ReserveDay {
                    time: start + d * DAY,
                    borrow: Ppb::new(borrow),
                    supply: Ppb::new(supply),
                    price: Usd::from_micros(price),
                })
                .collect::<Vec<_>>()
        };
        let reserves = BTreeMap::from([
            (Reserve::MainJitoSol, history(130_910_000, 0, 0)),
            (
                Reserve::MainUsdc,
                history(1_000_000, 100_000_000, 50_000_000),
            ),
        ]);
        let funding = PerAsset::from_fn(|_| {
            (0..=days * 3)
                .map(|i| Funding {
                    time: start + i * 8 * HOUR,
                    hours: 8,
                    rate: Ppb::new(100_000),
                })
                .collect()
        });
        Rates::new(reserves, funding).unwrap()
    }

    const START: i64 = 20_000 * DAY;

    #[test]
    fn holds_roll_within_the_span() {
        let span = (START, START + 10 * DAY);
        let holds = rolling(&lst(), span, 4, 3);
        let starts: Vec<i64> = holds.iter().map(|h| (h.start - START) / DAY).collect();
        assert_eq!(starts, [0, 3, 6]);
        assert_eq!(rolling(&lst(), span, 11, 1).len(), 0);
        assert_eq!(rolling(&lst(), span, 0, 1).len(), 0);
        assert_eq!(whole(&lst(), span).unwrap().days, 10);
    }

    #[test]
    fn the_span_is_whole_days_that_prices_and_rates_share() {
        let rates = rates(START, 5);
        // Prices from noon of the first day: the span starts at the next midnight; the
        // funding after the last payment is missing, so it ends a day before the rates.
        let prices = bars(START + DAY / 2, 6);
        assert_eq!(
            span(&[Collateral::JitoSol], &prices, &rates).unwrap(),
            (START + DAY, START + 5 * DAY)
        );
        // The JLP market is not loaded.
        assert!(span(&[Collateral::Jlp], &prices, &rates).is_err());
    }

    #[test]
    fn a_flat_hold_earns_its_rates() {
        let days = 3;
        let prices = bars(START, days + 1);
        let rates = rates(START, days + 1);
        let hold = Hold {
            strategy: lst(),
            start: START,
            days: u32::try_from(days).unwrap(),
        };
        let earned = earn_all(&[hold], &prices, &rates).unwrap();
        let [earned] = earned.as_slice() else {
            panic!("one hold, one result")
        };
        let income = earned.income;
        // Nothing moved: no change in value, nothing reduced, no yield beyond the basket.
        assert_eq!(
            (income.prices, income.costs, income.collateral),
            (Usd::ZERO, Usd::ZERO, Usd::ZERO)
        );
        // The short of $10,000 of SOL receives 0.01% nine times: $9.
        assert_eq!(income.funding, Usd::from_micros(9_000_000));
        // About $1,800 borrowed at 10% for three days: about $1.48.
        let borrow = income.borrow.micros();
        assert!((-1_490_000..=-1_470_000).contains(&borrow), "{borrow}");
        assert!(!earned.metrics.liquidated());
    }

    #[test]
    fn holds_need_all_their_minutes() {
        let prices = bars(START, 2);
        let hold = |start, days| Hold {
            strategy: STRATEGIES[0],
            start,
            days,
        };
        assert_eq!(hold(START, 2).bars(&prices).unwrap().len(), 2 * 1_440);
        assert!(hold(START, 3).bars(&prices).is_err());
        assert!(hold(START - DAY, 1).bars(&prices).is_err());
        assert!(hold(START + 30, 1).bars(&prices).is_err());
    }
}
