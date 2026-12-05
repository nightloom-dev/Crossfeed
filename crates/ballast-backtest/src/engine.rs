//! Replaying minute prices on an account, with or without the autopilot.

use ballast_math::{Action, Portfolio, Rounding, Settings, Usd, decide};

use crate::kamino::Liquidation;
use crate::num::{Qty, add, ratio_bps, usd, usd_add, wide};
use crate::{Account, Bar, Basket, Error, Marks, PerAsset, Prices, Venues};

/// Seconds in an hour: the account is recorded at every hour's start when asked.
const HOUR: i64 = 3_600;
/// Seconds in a minute: a bar's prices close at its start plus a minute.
const MINUTE: i64 = 60;

/// At most this many actions follow one check. The rule asks for one or two in a row
/// (no ping-pong), so reaching the limit is reported as a busy check.
const MAX_ACTIONS_PER_CHECK: u32 = 8;

/// Who looks after the account.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Policy {
    /// Nobody: the account holds its positions and the venues liquidate them.
    Plain,
    /// The autopilot: every `interval` minutes it runs the decision rule at the
    /// minute's closing prices and executes what the rule says, until the rule asks for
    /// nothing more.
    Autopilot {
        /// The owner's settings.
        settings: Settings,
        /// Minutes between checks.
        interval: u32,
    },
}

/// What happened in a run.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Metrics {
    /// Minutes replayed.
    pub minutes: u32,
    /// Top-ups of Phoenix margin from a Kamino loan.
    pub top_ups: u32,
    /// Withdrawals from Phoenix that repaid Kamino because Kamino was in danger.
    pub repays: u32,
    /// Withdrawals of excess margin that repaid Kamino.
    pub returns: u32,
    /// Partial closes of the hedge.
    pub hedge_reductions: u32,
    /// Sales of collateral.
    pub collateral_sales: u32,
    /// Checks at which the rule saw danger it could not remedy and would alert the owner.
    pub alerts: u32,
    /// Checks that reached the limit of actions in a row.
    pub busy_checks: u32,
    /// Margin moved to Phoenix.
    pub topped_up: Usd,
    /// Margin moved back from Phoenix.
    pub withdrawn: Usd,
    /// Paid for closing positions and selling collateral.
    pub trading_cost: Usd,
    /// Minutes in which Phoenix liquidated the account.
    pub phoenix_liquidations: u32,
    /// Notional Phoenix closed in liquidations.
    pub liquidated_notional: Usd,
    /// Kamino liquidation calls.
    pub kamino_liquidations: u32,
    /// Collateral Kamino's liquidators took beyond the debt they repaid.
    pub liquidation_bonus: Usd,
    /// Unix time of the first liquidation on either venue.
    pub first_liquidation: Option<i64>,
    /// Lowest `equity / maintenance` on Phoenix at the worst prices of any minute, in
    /// basis points. `None` if the account never held a position.
    pub min_margin_ratio: Option<i64>,
    /// Highest `debt / liquidation debt` on Kamino at the worst prices of any minute,
    /// in basis points.
    pub max_utilization: i64,
    /// Phoenix equity at each minute's close, summed over minutes.
    pub equity_minutes: i128,
    /// Kamino debt at each minute's close, summed over minutes.
    pub debt_minutes: i128,
    /// Share of the collateral's crypto the positions shorted at the last minute, in
    /// basis points ([`Account::hedge_ratio`]). `None` without crypto in the collateral
    /// or without minutes.
    pub hedge_end: Option<i64>,
    /// Share of the opening positions still open at the last minute, by notional at its
    /// closes, in basis points: 10,000 if the autopilot and the venues closed nothing.
    /// `None` if the account opened without positions or without minutes.
    pub kept_end: Option<i64>,
}

impl Metrics {
    /// Every action executed: one transaction each.
    #[must_use]
    pub const fn actions(&self) -> u32 {
        self.top_ups
            .saturating_add(self.repays)
            .saturating_add(self.returns)
            .saturating_add(self.hedge_reductions)
            .saturating_add(self.collateral_sales)
    }

    /// Withdrawals from Phoenix: each may cost Phoenix's queue fee.
    #[must_use]
    pub const fn withdrawals(&self) -> u32 {
        self.repays.saturating_add(self.returns)
    }

    /// True if either venue liquidated the account.
    #[must_use]
    pub const fn liquidated(&self) -> bool {
        self.first_liquidation.is_some()
    }

    fn liquidation_at(&mut self, time: i64) {
        self.first_liquidation.get_or_insert(time);
    }
}

/// What a run did, minute by minute, when asked to keep a trace.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    /// The autopilot executed an action.
    Acted {
        /// Unix time of the minute.
        time: i64,
        /// The action.
        action: Action,
        /// What the rule saw before it: both venues at the minute's close.
        seen: Portfolio,
    },
    /// The rule saw danger it could not remedy.
    Alert {
        /// Unix time of the minute.
        time: i64,
        /// What the rule saw.
        seen: Portfolio,
    },
    /// Phoenix liquidated the positions.
    PhoenixLiquidation {
        /// Unix time of the minute.
        time: i64,
        /// Equity at the minute's worst prices.
        equity: Usd,
        /// Maintenance margin at those prices.
        maintenance: Usd,
        /// Notional closed.
        notional: Usd,
    },
    /// Kamino's liquidators repaid debt for collateral.
    KaminoLiquidation {
        /// Unix time of the minute.
        time: i64,
        /// What they took.
        liquidation: Liquidation,
    },
}

/// The account at one moment, for accounting what it earned between moments: interest
/// on the debt, funding on the positions and the collateral's own yield, which the
/// models leave out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Snapshot {
    /// Unix time.
    pub time: i64,
    /// The prices the account is valued at: the closes of the minute that ends at
    /// `time`, or of the first minute for the account as it opened.
    pub prices: Prices,
    /// Collateral on Kamino, in tokens.
    pub collateral: Qty,
    /// Debt on Kamino.
    pub debt: Usd,
    /// Each position's notional: negative for a short.
    pub notional: PerAsset<Usd>,
    /// What the account is worth ([`Account::net_value`]).
    pub value: Usd,
    /// Paid for reductions since the run began.
    pub cost: Usd,
}

/// What a run keeps besides its metrics.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Record {
    /// Every action and liquidation, in [`Run::events`].
    pub events: bool,
    /// The account at the start and at every hour's start, in [`Run::snapshots`].
    pub snapshots: bool,
}

impl Record {
    /// Only the metrics.
    pub const NOTHING: Self = Self {
        events: false,
        snapshots: false,
    };
    /// The metrics and every event.
    pub const EVENTS: Self = Self {
        events: true,
        snapshots: false,
    };
    /// The metrics and the hourly snapshots.
    pub const SNAPSHOTS: Self = Self {
        events: false,
        snapshots: true,
    };
}

/// The result of a run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Run {
    /// The account at the end.
    pub account: Account,
    /// What happened.
    pub metrics: Metrics,
    /// Every action and liquidation, if asked for.
    pub events: Vec<Event>,
    /// If asked for: the account as it opened, at the first minute's start, and then at
    /// the close of every minute that ends an hour, at its closes. A window that ends on
    /// an hour thus ends with a snapshot.
    pub snapshots: Vec<Snapshot>,
}

/// Replays `bars` on `account`.
///
/// Every minute the venues come first. Phoenix liquidates if the account is below
/// maintenance margin at the minute's worst prices for its positions (the highs for
/// shorts), and closes all of them at those prices. Kamino liquidates if the debt
/// reaches the liquidation threshold at JLP's lowest price in the minute, which takes
/// every asset at its low at once. Both are conservative: the real extremes of
/// different assets rarely coincide, and the venues' oracles smooth spot wicks.
/// With [`Marks::Closes`] both look at the minute's closes instead.
///
/// Then, at check minutes, the autopilot acts at the minute's close: it runs the
/// decision rule and executes the action, up to a few times in a row, as a keeper
/// would on seeing the new state in the next block.
///
/// `record` says what to keep besides the metrics.
///
/// # Errors
/// [`Error::Venue`] if an action is something a venue would refuse, which is a bug in
/// the rule or the models; [`Error::Overflow`] on extreme values.
pub fn run(
    mut account: Account,
    bars: &[Bar],
    venues: &Venues,
    basket: &Basket,
    policy: &Policy,
    record: Record,
) -> Result<Run, Error> {
    let trace = record.events;
    let mut metrics = Metrics::default();
    let mut events = Vec::new();
    let mut snapshots = Vec::new();
    let opened = account;
    if let (true, Some(first)) = (record.snapshots, bars.first()) {
        snapshots.push(snapshot(
            &account,
            first.time,
            &first.close,
            venues,
            basket,
            &metrics,
        )?);
    }
    let mut until_check = match policy {
        Policy::Plain => 0,
        Policy::Autopilot { interval, .. } => (*interval).max(1),
    };
    for bar in bars {
        venue_risk(
            &mut account,
            bar,
            venues,
            basket,
            &mut metrics,
            trace.then_some(&mut events),
        )?;
        if let Policy::Autopilot { settings, interval } = policy {
            until_check = until_check.saturating_sub(1);
            if until_check == 0 {
                until_check = (*interval).max(1);
                check(
                    &mut account,
                    bar,
                    venues,
                    basket,
                    settings,
                    &mut metrics,
                    trace.then_some(&mut events),
                )?;
            }
        }
        let health = account.portfolio(venues, basket, &bar.close)?;
        metrics.equity_minutes = add(metrics.equity_minutes, wide(health.trading.equity()))?;
        metrics.debt_minutes = add(metrics.debt_minutes, wide(account.kamino.debt))?;
        metrics.minutes = metrics.minutes.saturating_add(1);
        let end = bar.time.checked_add(MINUTE).ok_or(Error::Overflow)?;
        if record.snapshots && end.rem_euclid(HOUR) == 0 {
            snapshots.push(snapshot(
                &account, end, &bar.close, venues, basket, &metrics,
            )?);
        }
    }
    if let Some(last) = bars.last() {
        metrics.hedge_end = account.hedge_ratio(basket, &last.close)?;
        let before = opened.hedge_notional(&last.close)?;
        if before.is_positive() {
            let after = account.hedge_notional(&last.close)?;
            metrics.kept_end = Some(
                i64::try_from(ratio_bps(wide(after), wide(before))?)
                    .map_err(|_| Error::Overflow)?,
            );
        }
    }
    Ok(Run {
        account,
        metrics,
        events,
        snapshots,
    })
}

/// The account at `time`, valued at `prices`.
fn snapshot(
    account: &Account,
    time: i64,
    prices: &Prices,
    venues: &Venues,
    basket: &Basket,
    metrics: &Metrics,
) -> Result<Snapshot, Error> {
    Ok(Snapshot {
        time,
        prices: *prices,
        collateral: account.kamino.collateral,
        debt: account.kamino.debt,
        notional: PerAsset::try_from_fn(|asset| {
            account
                .phoenix
                .positions
                .get(asset)
                .size
                .value(*prices.get(asset), Rounding::Down)
        })?,
        value: account.net_value(venues, basket, prices)?,
        cost: metrics.trading_cost,
    })
}

/// Liquidations at the minute's worst prices, and the closest each venue came to one.
fn venue_risk(
    account: &mut Account,
    bar: &Bar,
    venues: &Venues,
    basket: &Basket,
    metrics: &mut Metrics,
    events: Option<&mut Vec<Event>>,
) -> Result<(), Error> {
    let mut events = events;
    if account.phoenix.has_positions() {
        let worst = match venues.marks {
            Marks::Extremes => account.phoenix.worst_prices(bar),
            Marks::Closes => bar.close,
        };
        let health = account.phoenix.health(&venues.phoenix, &worst)?;
        if health.maintenance().is_positive() {
            let ratio = i64::try_from(ratio_bps(
                wide(health.equity()),
                wide(health.maintenance()),
            )?)
            .map_err(|_| Error::Overflow)?;
            metrics.min_margin_ratio =
                Some(metrics.min_margin_ratio.map_or(ratio, |m| m.min(ratio)));
        }
        if health.equity() < health.maintenance() {
            let closed =
                account
                    .phoenix
                    .close(ballast_math::Bps::ONE, &worst, venues.trade_cost)?;
            metrics.phoenix_liquidations = metrics.phoenix_liquidations.saturating_add(1);
            metrics.liquidated_notional = usd_add(metrics.liquidated_notional, closed.notional)?;
            metrics.liquidation_at(bar.time);
            if let Some(events) = events.as_deref_mut() {
                events.push(Event::PhoenixLiquidation {
                    time: bar.time,
                    equity: health.equity(),
                    maintenance: health.maintenance(),
                    notional: closed.notional,
                });
            }
        }
    }
    let low = basket.price(match venues.marks {
        Marks::Extremes => &bar.low,
        Marks::Closes => &bar.close,
    })?;
    let health = account.kamino.health(&venues.kamino, low)?;
    if account.kamino.debt.is_positive() {
        let utilization = if health.liquidation_debt().is_positive() {
            i64::try_from(ratio_bps(
                wide(account.kamino.debt),
                wide(health.liquidation_debt()),
            )?)
            .map_err(|_| Error::Overflow)?
        } else {
            i64::MAX
        };
        metrics.max_utilization = metrics.max_utilization.max(utilization);
    }
    if account.kamino.is_liquidatable(&venues.kamino, low)? {
        let liquidation = account.kamino.liquidate(&venues.kamino, low)?;
        metrics.kamino_liquidations = metrics
            .kamino_liquidations
            .saturating_add(liquidation.calls);
        let bonus = usd(wide(liquidation.seized).saturating_sub(wide(liquidation.repaid)))?;
        metrics.liquidation_bonus = usd_add(metrics.liquidation_bonus, bonus)?;
        metrics.liquidation_at(bar.time);
        if let Some(events) = events {
            events.push(Event::KaminoLiquidation {
                time: bar.time,
                liquidation,
            });
        }
    }
    Ok(())
}

/// One check of the autopilot at the minute's close.
fn check(
    account: &mut Account,
    bar: &Bar,
    venues: &Venues,
    basket: &Basket,
    settings: &Settings,
    metrics: &mut Metrics,
    events: Option<&mut Vec<Event>>,
) -> Result<(), Error> {
    let mut events = events;
    let prices = &bar.close;
    for _ in 0..MAX_ACTIONS_PER_CHECK {
        let seen = account.portfolio(venues, basket, prices)?;
        let action = decide(&seen, settings)?;
        match action {
            Action::None => return Ok(()),
            Action::NoRemedy => {
                metrics.alerts = metrics.alerts.saturating_add(1);
                if let Some(events) = events.as_deref_mut() {
                    events.push(Event::Alert {
                        time: bar.time,
                        seen,
                    });
                }
                return Ok(());
            }
            Action::TopUpTrading { amount } => {
                metrics.top_ups = metrics.top_ups.saturating_add(1);
                metrics.topped_up = usd_add(metrics.topped_up, amount)?;
            }
            Action::RepayLending { amount } => {
                metrics.repays = metrics.repays.saturating_add(1);
                metrics.withdrawn = usd_add(metrics.withdrawn, amount)?;
            }
            Action::ReturnExcess { amount } => {
                metrics.returns = metrics.returns.saturating_add(1);
                metrics.withdrawn = usd_add(metrics.withdrawn, amount)?;
            }
            Action::ReduceTrading { .. } => {
                metrics.hedge_reductions = metrics.hedge_reductions.saturating_add(1);
            }
            Action::ReduceLending { .. } => {
                metrics.collateral_sales = metrics.collateral_sales.saturating_add(1);
            }
        }
        let done = account.execute(action, venues, basket, prices)?;
        metrics.trading_cost = usd_add(metrics.trading_cost, done.cost)?;
        if let Some(events) = events.as_deref_mut() {
            events.push(Event::Acted {
                time: bar.time,
                action,
                seen,
            });
        }
    }
    metrics.busy_checks = metrics.busy_checks.saturating_add(1);
    Ok(())
}
