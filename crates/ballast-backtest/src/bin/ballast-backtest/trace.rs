//! `trace`: replays one configuration of the study, or one strategy of phase 9, over a
//! stretch of history and lists what the autopilot and the venues did, with what the
//! rule saw each time.

use std::path::PathBuf;

use ballast_backtest::engine::{self, Event, Policy};
use ballast_backtest::report::{cents, date, percent};
use ballast_backtest::strategies::Collateral;
use ballast_backtest::{Account, Asset, Bar, Error, History, Opening, Prices, Venues};
use ballast_math::{Action, Portfolio, Usd};

/// What to replay.
pub(crate) struct Options {
    /// The fetched prices.
    pub(crate) data: PathBuf,
    /// What is replayed, in words, for the first line.
    pub(crate) title: String,
    pub(crate) collateral: Collateral,
    pub(crate) opening: Opening,
    pub(crate) policy: Policy,
    pub(crate) venues: Venues,
    /// Unix time of the first minute.
    pub(crate) from: i64,
    pub(crate) days: u32,
}

/// Replays the case and lists its events.
pub(crate) fn run(options: &Options) -> Result<String, Error> {
    let history = History::load(&options.data)?;
    let bars = &history.bars;
    let start = bars.partition_point(|bar| bar.time < options.from);
    let minutes = usize::try_from(options.days)
        .map_err(|_| Error::Overflow)?
        .saturating_mul(1_440);
    let window = bars
        .get(start..start.saturating_add(minutes).min(bars.len()))
        .unwrap_or_default();
    let (Some(first), Some(last)) = (window.first(), window.last()) else {
        return Err(Error::Data(format!(
            "no prices from {}",
            date(options.from)
        )));
    };
    let venues = options.venues;
    let basket = options.collateral.basket(&first.close)?;
    let account = Account::open(&options.opening, &venues, &basket, &first.close)?;
    let run = engine::run(
        account,
        window,
        &venues,
        &basket,
        &options.policy,
        engine::Record::EVENTS,
    )?;
    let mut out = vec![
        format!(
            "{}: {} to {} UTC.\n\n",
            options.title,
            date(first.time),
            date(last.time)
        ),
        format!(
            "{}  opened at {}. {}.\n",
            date(first.time),
            prices(&first.close),
            state(&account.portfolio(&venues, &basket, &first.close)?)
        ),
    ];
    for event in &run.events {
        out.push(line(event, window));
    }
    let m = &run.metrics;
    out.push(format!(
        "{}  closed at {}. {}.\n\n\
         Net value {} at the start, {} at the end. {} actions: {} top-ups, {} withdrawals, {} reductions; \
         {} checks with an alert; {} Phoenix and {} Kamino liquidations.\n",
        date(last.time),
        prices(&last.close),
        state(&run.account.portfolio(&venues, &basket, &last.close)?),
        cents(i128::from(account.net_value(&venues, &basket, &first.close)?.micros())),
        cents(i128::from(run.account.net_value(&venues, &basket, &last.close)?.micros())),
        m.actions(),
        m.top_ups,
        m.withdrawals(),
        m.hedge_reductions.saturating_add(m.collateral_sales),
        m.alerts,
        m.phoenix_liquidations,
        m.kamino_liquidations,
    ));
    Ok(out.concat())
}

fn line(event: &Event, bars: &[Bar]) -> String {
    let bar = |time: i64| bars.get(bars.partition_point(|bar| bar.time < time));
    match *event {
        Event::Acted { time, action, seen } => format!(
            "{}  {}. The rule saw: {}; {}.\n",
            date(time),
            describe(action),
            state(&seen),
            bar(time).map_or_else(String::new, |bar| format!("close {}", prices(&bar.close)))
        ),
        Event::Alert { time, seen } => format!(
            "{}  alert: danger with no remedy. The rule saw: {}.\n",
            date(time),
            state(&seen)
        ),
        Event::PhoenixLiquidation {
            time,
            equity,
            maintenance,
            notional,
        } => format!(
            "{}  Phoenix liquidation: closed {} of positions with equity {} below maintenance {}; high {}, low {}.\n",
            date(time),
            money(notional),
            money(equity),
            money(maintenance),
            bar(time).map_or_else(String::new, |bar| prices(&bar.high)),
            bar(time).map_or_else(String::new, |bar| prices(&bar.low))
        ),
        Event::KaminoLiquidation { time, liquidation } => format!(
            "{}  Kamino liquidation: {} calls repaid {} for {} of collateral; low {}.\n",
            date(time),
            liquidation.calls,
            money(liquidation.repaid),
            money(liquidation.seized),
            bar(time).map_or_else(String::new, |bar| prices(&bar.low))
        ),
    }
}

fn describe(action: Action) -> String {
    match action {
        Action::None => "nothing to do".to_owned(),
        Action::NoRemedy => "no remedy".to_owned(),
        Action::TopUpTrading { amount } => {
            format!("top up Phoenix with {} borrowed on Kamino", money(amount))
        }
        Action::RepayLending { amount } => {
            format!("repay Kamino with {} from Phoenix", money(amount))
        }
        Action::ReturnExcess { amount } => {
            format!("return {} of excess margin to Kamino", money(amount))
        }
        Action::ReduceTrading { fraction } => {
            format!(
                "close {} of the positions",
                percent(i64::from(fraction.get()))
            )
        }
        Action::ReduceLending { collateral } => {
            format!("sell {} of collateral to repay Kamino", money(collateral))
        }
    }
}

/// Both venues: Phoenix margin ratio and Kamino use.
fn state(p: &Portfolio) -> String {
    let t = &p.trading;
    let l = &p.lending;
    let phoenix = if t.maintenance().is_positive() {
        format!(
            "Phoenix at {} of maintenance ({} for {})",
            ratio(t.equity(), t.maintenance()),
            money(t.equity()),
            money(t.maintenance())
        )
    } else {
        format!("Phoenix without positions ({})", money(t.equity()))
    };
    format!(
        "{phoenix}, Kamino at {} of the liquidation debt ({} of {})",
        ratio(l.debt(), l.liquidation_debt()),
        money(l.debt()),
        money(l.liquidation_debt())
    )
}

fn ratio(part: Usd, whole: Usd) -> String {
    i128::from(part.micros())
        .checked_mul(10_000)
        .and_then(|scaled| scaled.checked_div(i128::from(whole.micros())))
        .and_then(|bps| i64::try_from(bps).ok())
        .map_or_else(|| "-".to_owned(), percent)
}

fn money(amount: Usd) -> String {
    cents(i128::from(amount.micros()))
}

fn prices(p: &Prices) -> String {
    Asset::ALL
        .map(|asset| format!("{} {}", asset.symbol(), money(*p.get(asset))))
        .join(", ")
}
