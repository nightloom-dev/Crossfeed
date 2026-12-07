//! What the study compares: two ways to hold the strategy, six Phoenix bands and four
//! check intervals, each also without the autopilot.

use ballast_backtest::engine::Policy;
use ballast_backtest::study::Config;
use ballast_backtest::{Book, Opening};
use ballast_math::{Bps, DeleverageOrder, LendingBand, Mode, Settings, TradingBand, Usd};

/// A Phoenix band, as `equity / maintenance` in basis points.
pub(crate) struct Band {
    pub(crate) name: &'static str,
    pub(crate) min: u32,
    pub(crate) target: u32,
    pub(crate) max: u32,
}

/// The bands of the study. A is the example the decision rule's scenarios use
/// (`crates/ballast-math/tests/scenarios.rs`); the others widen it step by step. Phoenix's
/// initial margin is 200% of maintenance.
pub(crate) static BANDS: [Band; 6] = [
    Band {
        name: "A",
        min: 13_000,
        target: 15_000,
        max: 20_000,
    },
    Band {
        name: "B",
        min: 20_000,
        target: 30_000,
        max: 50_000,
    },
    Band {
        name: "C",
        min: 30_000,
        target: 45_000,
        max: 75_000,
    },
    Band {
        name: "D",
        min: 40_000,
        target: 60_000,
        max: 100_000,
    },
    Band {
        name: "E",
        min: 60_000,
        target: 90_000,
        max: 150_000,
    },
    Band {
        name: "F",
        min: 80_000,
        target: 120_000,
        max: 200_000,
    },
];

/// Minutes between the autopilot's checks.
pub(crate) const INTERVALS: [u32; 4] = [1, 5, 15, 60];

/// How the strategy is held.
pub(crate) struct Strategy {
    /// Its name on the command line.
    pub(crate) key: &'static str,
    pub(crate) name: &'static str,
    pub(crate) leverage: u32,
    /// The owner's borrow cap, as LTV. It must leave room above the opening LTV
    /// (up to 64% for 2× with the widest band), or the autopilot can hardly top up.
    pub(crate) borrow_cap: u32,
}

pub(crate) static STRATEGIES: [Strategy; 2] = [
    Strategy {
        key: "1x",
        name: "JLP 1× (no loop)",
        leverage: 10_000,
        borrow_cap: 5_000,
    },
    Strategy {
        key: "2x",
        name: "JLP 2× (Multiply)",
        leverage: 20_000,
        borrow_cap: 7_500,
    },
];

/// The owner's own money.
pub(crate) const CAPITAL: Usd = Usd::from_micros(10_000_000_000);
/// Slippage the owner allows, and what the models charge for every reduction.
pub(crate) const SLIPPAGE: Bps = Bps::new(50);
/// Kamino's band, as `debt / liquidation debt`.
pub(crate) const LENDING_TARGET: Bps = Bps::new(7_000);
pub(crate) const LENDING_TRIGGER: Bps = Bps::new(8_500);
/// Excess margin smaller than this stays on Phoenix.
pub(crate) const RETURN_THRESHOLD: Usd = Usd::from_micros(50_000_000);

/// One configuration of the study.
pub(crate) struct Case {
    pub(crate) strategy: &'static Strategy,
    pub(crate) band: &'static Band,
    /// Minutes between checks; `None` without the autopilot.
    pub(crate) interval: Option<u32>,
    pub(crate) config: Config,
}

impl Case {
    /// The strategy opened with Phoenix margin at the band's target, looked after by
    /// the autopilot every `interval` minutes, or by nobody.
    pub(crate) fn new(
        strategy: &'static Strategy,
        band: &'static Band,
        interval: Option<u32>,
    ) -> Self {
        let opening = Opening {
            capital: CAPITAL,
            leverage: Bps::new(strategy.leverage),
            book: Book::Hedge(Bps::ONE),
            margin_ratio: Bps::new(band.target),
        };
        let policy = interval.map_or(Policy::Plain, |interval| Policy::Autopilot {
            settings: settings(strategy, band),
            interval,
        });
        Self {
            strategy,
            band,
            interval,
            config: Config { opening, policy },
        }
    }

    /// The band as a label, e.g. `A 130%/150%/200%`.
    pub(crate) fn band_name(&self) -> String {
        let b = self.band;
        format!(
            "{} {}/{}/{}",
            b.name,
            whole_percent(b.min),
            whole_percent(b.target),
            whole_percent(b.max)
        )
    }

    /// The check interval as a label.
    pub(crate) fn checks(&self) -> String {
        Self::label(self.interval)
    }

    /// A check interval as a label: `every 5 min`, or `none (plain)` without the
    /// autopilot.
    pub(crate) fn label(interval: Option<u32>) -> String {
        match interval {
            None => "none (plain)".to_owned(),
            Some(1) => "every minute".to_owned(),
            Some(minutes) => format!("every {minutes} min"),
        }
    }
}

/// Per strategy and band: the plain account, then the autopilot at each interval.
pub(crate) fn all() -> Vec<Case> {
    let mut cases = Vec::new();
    for strategy in &STRATEGIES {
        for band in &BANDS {
            cases.push(Case::new(strategy, band, None));
            cases.extend(INTERVALS.map(|interval| Case::new(strategy, band, Some(interval))));
        }
    }
    cases
}

/// The strategy called `key` on the command line.
pub(crate) fn strategy(key: &str) -> Result<&'static Strategy, String> {
    STRATEGIES
        .iter()
        .find(|s| s.key == key)
        .ok_or_else(|| format!("unknown strategy {key}; use 1x or 2x"))
}

/// The band called `name`.
pub(crate) fn band(name: &str) -> Result<&'static Band, String> {
    BANDS
        .iter()
        .find(|b| b.name.eq_ignore_ascii_case(name))
        .ok_or_else(|| format!("unknown band {name}; use A to F"))
}

/// The band as the decision rule takes it.
pub(crate) const fn trading_band(band: &Band) -> TradingBand {
    TradingBand {
        min: Bps::new(band.min),
        target: Bps::new(band.target),
        max: Bps::new(band.max),
    }
}

fn settings(strategy: &Strategy, band: &Band) -> Settings {
    Settings {
        mode: Mode::Protect,
        trading: trading_band(band),
        lending: LendingBand {
            target: LENDING_TARGET,
            trigger: LENDING_TRIGGER,
            borrow_cap_ltv: Bps::new(strategy.borrow_cap),
        },
        return_threshold: RETURN_THRESHOLD,
        max_slippage: SLIPPAGE,
        deleverage_order: DeleverageOrder::TradingFirst,
    }
}

/// Basis points as a whole percentage, e.g. `150%`.
pub(crate) fn whole_percent(bps: u32) -> String {
    format!("{}%", bps / 100)
}

/// Basis points as a multiple, e.g. `2×`.
pub(crate) fn times(bps: u32) -> String {
    format!("{}×", bps / 10_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_case_has_valid_settings() {
        let cases = all();
        assert_eq!(
            cases.len(),
            STRATEGIES.len() * BANDS.len() * (INTERVALS.len() + 1)
        );
        for case in cases {
            if let Policy::Autopilot { settings, .. } = case.config.policy {
                assert_eq!(settings.validate(), Ok(()), "{}", case.band_name());
            }
        }
    }

    #[test]
    fn labels_and_lookups() {
        let case = Case::new(strategy("2x").unwrap(), band("a").unwrap(), Some(15));
        assert_eq!(case.band_name(), "A 130%/150%/200%");
        assert_eq!(case.checks(), "every 15 min");
        assert_eq!(
            Case::new(&STRATEGIES[0], &BANDS[5], None).checks(),
            "none (plain)"
        );
        assert_eq!(
            Case::new(&STRATEGIES[0], &BANDS[5], Some(1)).checks(),
            "every minute"
        );
        assert_eq!(times(case.strategy.leverage), "2×");
        assert!(strategy("3x").is_err());
        assert!(band("G").is_err());
    }
}
