//! The crashes and rallies of 2021–2026 that the strategies must live through
//! (`docs/research/crash-scenarios.md`): a window of minute prices around each.
//!
//! Each window opens a fresh account a few days before the event and runs long enough
//! for the rebound. The moves in [`Episode::story`] are the deepest fall from a high and
//! the highest rise from a low within the window, at Binance's minute highs and lows.

use crate::Bar;
use crate::report::parse_time;

/// Minutes in a day.
const DAY: usize = 1_440;

/// A stretch of history around a crash or a rally.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Episode {
    /// A short name for tables and the command line.
    pub key: &'static str,
    /// What it is called.
    pub name: &'static str,
    /// The window's first day, UTC, `YYYY-MM-DD`.
    pub start: &'static str,
    /// The window's length in days.
    pub days: u32,
    /// What happened, in a few words.
    pub story: &'static str,
}

impl Episode {
    /// The window's first minute, in Unix seconds.
    #[must_use]
    pub fn start_time(&self) -> Option<i64> {
        parse_time(self.start)
    }

    /// The window's minutes within `bars`, a continuous minute grid, if it holds all of
    /// them.
    #[must_use]
    pub fn bars<'a>(&self, bars: &'a [Bar]) -> Option<&'a [Bar]> {
        let first = bars.first()?.time;
        let offset = self.start_time()?.checked_sub(first)?;
        if offset < 0 || offset % 60 != 0 {
            return None;
        }
        let start = usize::try_from(offset / 60).ok()?;
        let length = DAY.checked_mul(usize::try_from(self.days).ok()?)?;
        let window = bars.get(start..start.checked_add(length)?)?;
        (window.first()?.time == self.start_time()?).then_some(window)
    }
}

/// The episodes, oldest first. The first nine need the prices of 2020–2023
/// (`make backtest-history`), the rest those of 2024–2026 (`make backtest-data`).
pub const EPISODES: [Episode; 16] = [
    Episode {
        key: "may-2021",
        name: "May 2021 crash",
        start: "2021-05-05",
        days: 45,
        story: "China's mining ban: BTC −50% to May 19, SOL −67% to May 23, then SOL +131% by June 7",
    },
    Episode {
        key: "sol-rally-2021",
        name: "SOL's rally of 2021",
        start: "2021-07-20",
        days: 60,
        story: "SOL from $25 to $215 by September 9 (+877% from its low), ETH +136%; then −38%",
    },
    Episode {
        key: "dec-2021",
        name: "December 2021 flash crash",
        start: "2021-11-25",
        days: 30,
        story: "BTC −29% on the night of December 4, SOL −39% by December 13",
    },
    Episode {
        key: "jan-2022",
        name: "January 2022 sell-off",
        start: "2022-01-01",
        days: 30,
        story: "SOL −55%, ETH −45%, BTC −31% to January 24",
    },
    Episode {
        key: "luna-2022",
        name: "Terra's collapse",
        start: "2022-05-01",
        days: 30,
        story: "UST lost its peg: SOL −61% to May 12, then +59% in three days",
    },
    Episode {
        key: "3ac-2022",
        name: "Celsius and Three Arrows",
        start: "2022-06-01",
        days: 30,
        story: "ETH −55% and BTC −45% to June 18, SOL −44%, then SOL +66%",
    },
    Episode {
        key: "ftx-2022",
        name: "FTX's collapse",
        start: "2022-11-01",
        days: 30,
        story: "SOL −72% in three weeks, with a +53% bounce on November 10",
    },
    Episode {
        key: "svb-2023",
        name: "Silicon Valley Bank",
        start: "2023-03-05",
        days: 30,
        story: "USDC lost its peg for a weekend: SOL −26% to March 10, then BTC +49%",
    },
    Episode {
        key: "sol-rally-2023",
        name: "SOL's rally of 2023",
        start: "2023-10-01",
        days: 90,
        story: "SOL from $21 to $120 by December 25 (+504% from its low)",
    },
    Episode {
        key: "rally-2024",
        name: "The rally of early 2024",
        start: "2024-02-01",
        days: 60,
        story: "SOL +126% and BTC +76% to mid-March, with a −26% drop on March 5",
    },
    Episode {
        key: "aug-2024",
        name: "August 2024 crash",
        start: "2024-07-25",
        days: 30,
        story: "The yen carry trade unwound: SOL −43%, BTC −30% to August 5, SOL +49% in three days",
    },
    Episode {
        key: "election-2024",
        name: "The US election rally",
        start: "2024-11-01",
        days: 45,
        story: "SOL +70% to November 22, ETH +73% and BTC +57% by mid-December",
    },
    Episode {
        key: "reserve-2025",
        name: "The crypto reserve spike",
        start: "2025-02-25",
        days: 30,
        story: "SOL +43% from its low to March 2, the day of the announcement, then −38% by March 11",
    },
    Episode {
        key: "tariffs-2025",
        name: "April 2025 tariffs",
        start: "2025-04-01",
        days: 30,
        story: "SOL −30% to April 7, then +65% by April 25",
    },
    Episode {
        key: "oct-2025",
        name: "October 10, 2025",
        start: "2025-10-01",
        days: 30,
        story: "The largest day of liquidations: SOL −29% and ETH −28% from their highs, most of it within hours",
    },
    Episode {
        key: "feb-2026",
        name: "February 2026 crash",
        start: "2026-01-25",
        days: 30,
        story: "SOL −47%, ETH −43%, BTC −34% to February 6, then SOL +35%",
    },
];

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
    use super::*;
    use crate::{PerAsset, Prices};
    use ballast_math::Usd;

    fn grid(first: i64, minutes: i64) -> Vec<Bar> {
        let prices: Prices = PerAsset::from_fn(|_| Usd::from_micros(1));
        (0..minutes)
            .map(|m| Bar::flat(first + m * 60, prices))
            .collect()
    }

    #[test]
    fn episodes_are_in_order_with_valid_dates() {
        let mut last = i64::MIN;
        for episode in &EPISODES {
            let start = episode.start_time().unwrap();
            assert!(start > last, "{}", episode.key);
            assert_eq!(start % 86_400, 0, "{}", episode.key);
            assert!((30..=90).contains(&episode.days), "{}", episode.key);
            last = start;
        }
    }

    #[test]
    fn a_window_is_found_only_if_the_bars_hold_all_of_it() {
        let episode = Episode {
            key: "t",
            name: "t",
            start: "2024-01-02",
            days: 1,
            story: "",
        };
        let start = episode.start_time().unwrap();
        let bars = grid(start - 86_400, 3 * 1_440);
        let window = episode.bars(&bars).unwrap();
        assert_eq!(window.len(), 1_440);
        assert_eq!(window[0].time, start);
        // Bars that end within the window, or start after it, do not hold it.
        assert!(episode.bars(&bars[..2 * 1_440 - 1]).is_none());
        assert!(episode.bars(&bars[1_441..]).is_none());
        assert!(episode.bars(&[]).is_none());
        // Nor do bars off the minute grid.
        assert!(
            episode
                .bars(&grid(start - 86_400 + 30, 3 * 1_440))
                .is_none()
        );
    }
}
