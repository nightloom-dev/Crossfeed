//! The backtest's command line.
//!
//! ```text
//! ballast-backtest [--data DIR] [--days N] [--step N] [--out FILE]
//! ballast-backtest trace --strategy 1x|2x --band A..F --every N|none --from DATE [--days N] [--data DIR]
//! ```
//!
//! The first form runs the study of `docs/research/backtest.md` and writes its results
//! as Markdown: windows of `--days` days (default 30), one starting every `--step` days
//! (default 7), to the file `--out` (default: standard output), written only after the
//! whole study has run.
//!
//! `trace` replays one configuration of the study from `--from` (`YYYY-MM-DD` or
//! `YYYY-MM-DDTHH:MM`, UTC) for `--days` days (default 30) and lists every action and
//! liquidation with what the rule saw.
//!
//! `--data` is the directory `fetch_prices.py` wrote (default: this crate's `data/`).

mod args;
mod cases;
mod results;
mod trace;

use std::process::ExitCode;

use ballast_backtest::Error;
use ballast_backtest::report::parse_time;

use crate::args::Flags;

const USAGE: &str = "usage:
  ballast-backtest [--data DIR] [--days N] [--step N] [--out FILE]
  ballast-backtest trace --strategy 1x|2x --band A..F --every N|none --from YYYY-MM-DD[THH:MM] [--days N] [--data DIR]";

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
            let flags = Flags::parse(rest, &["data", "strategy", "band", "every", "from", "days"])
                .map_err(|e| format!("{e}\n{USAGE}"))?;
            let text = trace::run(&trace_options(&flags)?).map_err(|e| failure(&e))?;
            print!("{text}");
            Ok(())
        }
        _ => {
            let flags = Flags::parse(args, &["data", "days", "step", "out"])
                .map_err(|e| format!("{e}\n{USAGE}"))?;
            let days = flags.number("days", 30)?;
            let step = flags.number("step", 7)?;
            let text = results::report(&flags.data(), days, step).map_err(|e| failure(&e))?;
            match flags.text("out") {
                None => print!("{text}"),
                Some(path) => {
                    std::fs::write(path, text).map_err(|e| format!("cannot write {path}: {e}"))?;
                    eprintln!("wrote {path}");
                }
            }
            Ok(())
        }
    }
}

fn trace_options(flags: &Flags) -> Result<trace::Options, String> {
    let every = flags.required("every")?;
    let interval = if every == "none" {
        None
    } else {
        let minutes = every.parse::<u32>().ok().filter(|n| *n > 0);
        Some(minutes.ok_or_else(|| format!("--every needs minutes or none, not {every}"))?)
    };
    let from = flags.required("from")?;
    Ok(trace::Options {
        data: flags.data(),
        case: cases::Case::new(
            cases::strategy(flags.required("strategy")?)?,
            cases::band(flags.required("band")?)?,
            interval,
        ),
        from: parse_time(from)
            .ok_or_else(|| format!("--from needs YYYY-MM-DD or YYYY-MM-DDTHH:MM, not {from}"))?,
        days: flags.number("days", 30)?,
    })
}

fn failure(error: &Error) -> String {
    let hint = if matches!(error, Error::Io { .. }) {
        "\nfetch the prices first: make backtest-data"
    } else {
        ""
    };
    format!("backtest failed: {error}{hint}")
}
