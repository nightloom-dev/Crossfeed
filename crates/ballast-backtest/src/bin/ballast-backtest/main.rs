//! The backtest's command line.
//!
//! ```text
//! ballast-backtest [--data DIR] [--days N] [--step N] [--out FILE]
//! ballast-backtest trace --strategy KEY [--band A..F] --every N|none --from DATE [--days N] [--marks wicks|closes] [--data DIR]
//! ballast-backtest crashes [--data DIR] [--history DIR] [--out FILE]
//! ballast-backtest yields [--data DIR] [--rates DIR] [--days N] [--step N] [--out FILE]
//! ```
//!
//! The first form runs the study of `docs/research/backtest.md` and writes its results
//! as Markdown: windows of `--days` days (default 30), one starting every `--step` days
//! (default 7), to the file `--out` (default: standard output), written only after the
//! whole study has run.
//!
//! `trace` replays one configuration from `--from` (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`,
//! UTC) for `--days` days (default 30) and lists every action and liquidation with what
//! the rule saw. The configuration is one of the study's (`--strategy 1x` or `2x` with
//! a `--band`) or a strategy of phase 9 by its key, such as `lst`, with its default
//! settings or another `--band`. The venues see every wick, or with `--marks closes`
//! only each minute's close.
//!
//! `crashes` replays every strategy of phase 9 through the crashes and rallies of
//! 2021–2026 (`docs/research/crash-scenarios.md`) and writes the report like the first
//! form. Its episodes need the prices of 2024–2026 in `--data` and those of 2020–2023
//! in `--history` (default: this crate's `data-history/`).
//!
//! `yields` holds every strategy of phase 9 over the days that both the prices in
//! `--data` and the rates `fetch_rates.py` wrote to `--rates` (default: this crate's
//! `data-rates/`) cover: once over all of them, and for `--days` days (default 90) from
//! every `--step`th midnight (default 30), with each band of `crashes`. It writes what
//! each hold earned, by where it came from (`docs/research/yield-backtest.md`), like the
//! first form.
//!
//! `--data` is the directory `fetch_prices.py` wrote (default: this crate's `data/`).

mod args;
mod cases;
mod crashes;
mod results;
mod trace;
mod yields;

use std::process::ExitCode;

use ballast_backtest::engine::Policy;
use ballast_backtest::report::parse_time;
use ballast_backtest::strategies::{Collateral, STRATEGIES};
use ballast_backtest::{Error, Marks, Venues};

use crate::args::Flags;

const USAGE: &str = "usage:
  ballast-backtest [--data DIR] [--days N] [--step N] [--out FILE]
  ballast-backtest trace --strategy 1x|2x|KEY [--band A..F] --every N|none --from YYYY-MM-DD[THH:MM] [--days N] [--marks wicks|closes] [--data DIR]
  ballast-backtest crashes [--data DIR] [--history DIR] [--out FILE]
  ballast-backtest yields [--data DIR] [--rates DIR] [--days N] [--step N] [--out FILE]";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[String]) -> Result<(), String> {
    match args.split_first() {
        Some((first, _)) if matches!(first.as_str(), "help" | "--help" | "-h") => {
            println!("{USAGE}");
            Ok(())
        }
        Some((first, rest)) if first == "trace" => {
            let flags = Flags::parse(
                rest,
                &["data", "strategy", "band", "every", "from", "days", "marks"],
            )
            .map_err(|e| format!("{e}\n{USAGE}"))?;
            let text = trace::run(&trace_options(&flags)?).map_err(|e| failure(&e))?;
            print!("{text}");
            Ok(())
        }
        Some((first, rest)) if first == "crashes" => {
            let flags = Flags::parse(rest, &["data", "history", "out"])
                .map_err(|e| format!("{e}\n{USAGE}"))?;
            let text = crashes::report(&flags.data(), &flags.history()).map_err(|e| failure(&e))?;
            write(&flags, &text)
        }
        Some((first, rest)) if first == "yields" => {
            let flags = Flags::parse(rest, &["data", "rates", "days", "step", "out"])
                .map_err(|e| format!("{e}\n{USAGE}"))?;
            let days = flags.number("days", 90)?;
            let step = flags.number("step", 30)?;
            let text = yields::report(&flags.data(), &flags.rates(), days, step)
                .map_err(|e| failure(&e))?;
            write(&flags, &text)
        }
        _ => {
            let flags = Flags::parse(args, &["data", "days", "step", "out"])
                .map_err(|e| format!("{e}\n{USAGE}"))?;
            let days = flags.number("days", 30)?;
            let step = flags.number("step", 7)?;
            let text = results::report(&flags.data(), days, step).map_err(|e| failure(&e))?;
            write(&flags, &text)
        }
    }
}

/// Writes a report to `--out`, or to standard output without it.
fn write(flags: &Flags, text: &str) -> Result<(), String> {
    match flags.text("out") {
        None => print!("{text}"),
        Some(path) => {
            std::fs::write(path, text).map_err(|e| format!("cannot write {path}: {e}"))?;
            eprintln!("wrote {path}");
        }
    }
    Ok(())
}

fn trace_options(flags: &Flags) -> Result<trace::Options, String> {
    let every = flags.required("every")?;
    let interval = if every == "none" {
        None
    } else {
        let minutes = every.parse::<u32>().ok().filter(|n| *n > 0);
        Some(minutes.ok_or_else(|| format!("--every needs minutes or none, not {every}"))?)
    };
    let (marks, seen) = match flags.text("marks") {
        None | Some("wicks") => (Marks::Extremes, "the venues seeing every wick"),
        Some("closes") => (Marks::Closes, "the venues seeing only closes"),
        Some(other) => return Err(format!("--marks needs wicks or closes, not {other}")),
    };
    let key = flags.required("strategy")?;
    let checks = cases::Case::label(interval);
    let (title, collateral, opening, policy, venues) = if let Ok(study) = cases::strategy(key) {
        let case = cases::Case::new(study, cases::band(flags.required("band")?)?, interval);
        (
            format!(
                "{}, band {}, checks {checks}, {seen}",
                study.name,
                case.band_name()
            ),
            Collateral::Jlp,
            case.config.opening,
            case.config.policy,
            Venues {
                marks,
                ..Venues::mainnet(cases::SLIPPAGE)
            },
        )
    } else {
        let strategy = STRATEGIES
            .iter()
            .find(|strategy| strategy.key == key)
            .ok_or_else(|| {
                let keys: Vec<&str> = STRATEGIES.iter().map(|strategy| strategy.key).collect();
                format!("unknown strategy {key}; use 1x, 2x or {}", keys.join(", "))
            })?;
        let (strategy, band) = match flags.text("band") {
            None => (*strategy, "default".to_owned()),
            Some(name) => {
                let band = cases::band(name)?;
                (
                    strategy.with_trading_band(cases::trading_band(band)),
                    band.name.to_owned(),
                )
            }
        };
        let policy = interval.map_or(Policy::Plain, |interval| strategy.autopilot(interval));
        (
            format!(
                "{} ({}), band {band}, checks {checks}, {seen}",
                strategy.name, strategy.key
            ),
            strategy.collateral,
            strategy.opening,
            policy,
            strategy.venues(marks),
        )
    };
    let from = flags.required("from")?;
    Ok(trace::Options {
        data: flags.data(),
        title,
        collateral,
        opening,
        policy,
        venues,
        from: parse_time(from)
            .ok_or_else(|| format!("--from needs YYYY-MM-DD or YYYY-MM-DDTHH:MM, not {from}"))?,
        days: flags.number("days", 30)?,
    })
}

fn failure(error: &Error) -> String {
    let hint = if matches!(error, Error::Io { .. }) {
        "\nfetch the data first: make backtest-data for the prices, \
         and make backtest-history for crashes or make backtest-rates for yields"
    } else {
        ""
    };
    format!("backtest failed: {error}{hint}")
}
