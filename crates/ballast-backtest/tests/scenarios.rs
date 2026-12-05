//! Synthetic price paths with known outcomes: the engine, the venue models and the
//! decision rule must do what the venues' rules imply, with and without the autopilot.
//!
//! Every path moves SOL, ETH and BTC together from $100, $2,000 and $50,000, so the
//! hedge moves with them. Its maintenance margin is 1.89% of its notional, so from a
//! margin ratio R (equity over maintenance) it survives a rise of (R − 1) × 1.85%.
#![allow(
    clippy::unwrap_used,
    clippy::arithmetic_side_effects,
    clippy::indexing_slicing,
    missing_docs
)]

use ballast_backtest::engine::{Event, Policy, Record, Run, run};
use ballast_backtest::{Account, Bar, Basket, Book, Marks, Opening, PerAsset, Prices, Venues};
use ballast_math::{Action, Bps, DeleverageOrder, LendingBand, Mode, Settings, TradingBand, Usd};

/// Every asset at `level` basis points of its starting price.
fn at(level: i64) -> Prices {
    let scaled = |dollars: i64| Usd::from_micros(dollars * 1_000_000 * level / 10_000);
    PerAsset {
        sol: scaled(100),
        eth: scaled(2_000),
        btc: scaled(50_000),
    }
}

/// One flat minute per level.
fn bars(levels: &[i64]) -> Vec<Bar> {
    levels
        .iter()
        .enumerate()
        .map(|(minute, &level)| Bar::flat(i64::try_from(minute).unwrap() * 60, at(level)))
        .collect()
}

/// `minutes` levels moving evenly from `from` to `to`.
fn ramp(from: i64, to: i64, minutes: usize) -> Vec<i64> {
    let steps = i64::try_from(minutes).unwrap();
    (1..=steps)
        .map(|i| from + (to - from) * i / steps)
        .collect()
}

fn flat(level: i64, minutes: usize) -> Vec<i64> {
    vec![level; minutes]
}

/// A Phoenix band, as whole percentages of maintenance margin: min, target, max.
#[derive(Clone, Copy)]
struct Band(u32, u32, u32);

const A: Band = Band(130, 150, 200);
const D: Band = Band(400, 600, 1_000);
const E: Band = Band(600, 900, 1_500);
const F: Band = Band(800, 1_200, 2_000);

/// The owner's borrow cap, as LTV, as in the study: 50% at 1×, 75% at 2×.
const fn borrow_cap(leverage: u32) -> u32 {
    if leverage > 1 { 7_500 } else { 5_000 }
}

fn settings(band: Band, leverage: u32) -> Settings {
    Settings {
        mode: Mode::Protect,
        trading: TradingBand {
            min: Bps::new(band.0 * 100),
            target: Bps::new(band.1 * 100),
            max: Bps::new(band.2 * 100),
        },
        lending: LendingBand {
            target: Bps::new(7_000),
            trigger: Bps::new(8_500),
            borrow_cap_ltv: Bps::new(borrow_cap(leverage)),
        },
        return_threshold: Usd::from_micros(50_000_000),
        max_slippage: Bps::new(50),
        deleverage_order: DeleverageOrder::TradingFirst,
    }
}

/// How a scenario is held: $10,000 of the owner's money, JLP at 1× or 2× on Kamino,
/// fully hedged on Phoenix with margin at the band's target.
struct Hold {
    leverage: u32,
    band: Band,
    /// Minutes between checks; `None` without the autopilot.
    every: Option<u32>,
    marks: Marks,
}

impl Hold {
    const fn plain(leverage: u32, band: Band) -> Self {
        Self {
            leverage,
            band,
            every: None,
            marks: Marks::Extremes,
        }
    }

    const fn autopilot(leverage: u32, band: Band, every: u32) -> Self {
        Self {
            every: Some(every),
            ..Self::plain(leverage, band)
        }
    }

    /// Opens at the first bar's close and replays the path, keeping a trace.
    fn replay(&self, path: &[Bar]) -> Run {
        let venues = Venues {
            marks: self.marks,
            ..Venues::mainnet(Bps::new(50))
        };
        let first = path[0].close;
        let basket = Basket::jlp(&first).unwrap();
        let opening = Opening {
            capital: Usd::from_micros(10_000_000_000),
            leverage: Bps::new(self.leverage * 10_000),
            book: Book::Hedge(Bps::ONE),
            margin_ratio: Bps::new(self.band.1 * 100),
        };
        let account = Account::open(&opening, &venues, &basket, &first).unwrap();
        let policy = self
            .every
            .map_or(Policy::Plain, |interval| Policy::Autopilot {
                settings: settings(self.band, self.leverage),
                interval,
            });
        run(account, path, &venues, &basket, &policy, Record::EVENTS).unwrap()
    }
}

/// The shorts still match the crypto in the JLP.
fn neutral(run: &Run) -> bool {
    run.metrics
        .hedge_end
        .is_some_and(|h| (9_990..=10_010).contains(&h))
}

/// How many of the executed actions `pick` matches.
fn acted(run: &Run, pick: fn(&Action) -> bool) -> u32 {
    let count = run
        .events
        .iter()
        .filter(|e| matches!(e, Event::Acted { action, .. } if pick(action)))
        .count();
    u32::try_from(count).unwrap()
}

#[test]
fn a_flat_market_needs_nothing() {
    let path = bars(&flat(10_000, 1_440));
    for hold in [
        Hold::plain(1, E),
        Hold::autopilot(1, E, 1),
        Hold::autopilot(2, A, 1),
    ] {
        let run = hold.replay(&path);
        assert_eq!(run.metrics.actions(), 0);
        assert_eq!(run.metrics.alerts, 0);
        assert!(!run.metrics.liquidated());
        assert!(neutral(&run));
        assert_eq!(run.metrics.minutes, 1_440);
    }
}

#[test]
fn a_rally_liquidates_the_plain_hedge_while_the_autopilot_tops_it_up() {
    // +30% over three days. From 900% of maintenance the hedge survives +14.8%.
    let path = bars(&ramp(10_000, 13_000, 3 * 1_440));
    let plain = Hold::plain(1, E).replay(&path);
    assert_eq!(plain.metrics.phoenix_liquidations, 1);
    assert_eq!(plain.metrics.hedge_end, Some(0), "the JLP is left unhedged");

    let guarded = Hold::autopilot(1, E, 5).replay(&path);
    assert!(!guarded.metrics.liquidated());
    // Each top-up restores 900% after the ratio falls below 600%: about every 6%.
    assert!(
        (4..=7).contains(&guarded.metrics.top_ups),
        "{:?}",
        guarded.metrics
    );
    let top_ups = acted(&guarded, |a| matches!(a, Action::TopUpTrading { .. }));
    assert_eq!(top_ups, guarded.metrics.actions());
    assert!(guarded.metrics.min_margin_ratio.unwrap() > 59_000);
    assert!(neutral(&guarded));
    // The top-ups are borrowed on Kamino.
    assert!(guarded.account.kamino.debt > plain.account.kamino.debt);
}

#[test]
fn at_two_times_a_crash_liquidates_kamino_unless_the_hedge_profit_repays_it() {
    // −60% over three days: JLP, 62% crypto, falls 37%, and a loan at 61% of the
    // collateral goes past Kamino's liquidation threshold of 85%.
    let path = bars(&ramp(10_000, 4_000, 3 * 1_440));
    let plain = Hold::plain(2, E).replay(&path);
    assert!(plain.metrics.kamino_liquidations > 0);
    assert!(plain.metrics.liquidation_bonus.is_positive());

    let guarded = Hold::autopilot(2, E, 5).replay(&path);
    assert!(!guarded.metrics.liquidated());
    // The shorts gain, and each return of the excess margin repays Kamino.
    assert!(guarded.metrics.returns > 0);
    assert_eq!(guarded.metrics.actions(), guarded.metrics.returns);
    assert!(
        guarded.metrics.max_utilization < 8_500,
        "{:?}",
        guarded.metrics
    );
    assert!(neutral(&guarded));
}

#[test]
fn a_one_minute_wick_takes_a_narrow_band_but_not_a_wide_one() {
    // Quiet minutes around one whose high is 15% up: no check sees it coming.
    let mut path = bars(&flat(10_000, 20));
    path[10].high = at(11_500);
    let narrow = Hold::autopilot(1, A, 1).replay(&path);
    assert_eq!(narrow.metrics.phoenix_liquidations, 1);
    assert_eq!(narrow.metrics.first_liquidation, Some(600));

    // From 1200% the hedge survives +20%.
    let wide = Hold::autopilot(1, F, 1).replay(&path);
    assert!(!wide.metrics.liquidated());
    assert!(wide.metrics.min_margin_ratio.unwrap() < 40_000);

    // A venue that never sees the wick never liquidates.
    let smooth = Hold {
        marks: Marks::Closes,
        ..Hold::autopilot(1, A, 1)
    };
    assert!(!smooth.replay(&path).metrics.liquidated());
}

#[test]
fn checking_less_often_saves_little_and_risks_much() {
    // +1% a minute for twelve minutes, +12.7% in all. From 400%, band D's minimum, the
    // hedge survives +5.6%, so a check must come within about six minutes of the last.
    let mut levels = flat(10_000, 1);
    for _ in 0..12 {
        levels.push(levels[levels.len() - 1] * 101 / 100);
    }
    levels.extend(flat(levels[levels.len() - 1], 120));
    let path = bars(&levels);

    let [minute, five, fifteen, hourly] =
        [1, 5, 15, 60].map(|every| Hold::autopilot(1, D, every).replay(&path));
    for run in [&minute, &five] {
        assert!(!run.metrics.liquidated(), "{:?}", run.metrics);
        assert!(neutral(run));
    }
    for run in [&fifteen, &hourly] {
        assert_eq!(run.metrics.phoenix_liquidations, 1, "{:?}", run.metrics);
    }
    // Checking every minute costs one transfer more than every five minutes, and keeps
    // more margin in the worst minute.
    assert_eq!(minute.metrics.top_ups, five.metrics.top_ups + 1);
    assert!(minute.metrics.min_margin_ratio > five.metrics.min_margin_ratio);
}

#[test]
fn a_whipsaw_wider_than_the_band_costs_transfers_and_a_wider_band_holds_still() {
    // ±6% around the start, a two-hour cycle, for two days. A band can sit through a
    // swing from L to H without acting only if the hedge's loss from L to H, (H − L) of
    // its notional, fits between max × maintenance at L and min × maintenance at H.
    // Here that is 12% of the notional against 1.89% × (10 × 0.94 − 4 × 1.06) = 9.8%
    // for band D and 1.89% × (20 × 0.94 − 8 × 1.06) = 19.5% for band F.
    let cycle: Vec<i64> = ramp(10_000, 10_600, 30)
        .into_iter()
        .chain(ramp(10_600, 9_400, 60))
        .chain(ramp(9_400, 10_000, 30))
        .collect();
    let levels: Vec<i64> = cycle.iter().copied().cycle().take(24 * 120).collect();
    let path = bars(&levels);

    let d = Hold::autopilot(1, D, 1).replay(&path);
    let f = Hold::autopilot(1, F, 1).replay(&path);
    for run in [&d, &f] {
        assert!(!run.metrics.liquidated());
        assert!(neutral(run));
        assert_eq!(run.metrics.trading_cost, Usd::ZERO, "no reductions");
        assert_eq!(run.metrics.busy_checks, 0, "no ping-pong within a check");
    }
    // Band D tops up on every rise and returns on every fall.
    assert!(d.metrics.top_ups >= 24, "{:?}", d.metrics);
    assert!(d.metrics.returns >= 24, "{:?}", d.metrics);
    assert_eq!(f.metrics.actions(), 0, "{:?}", f.metrics);
}

// The rule's known limit (docs/research/backtest.md): once Kamino can lend no more, a
// rally makes the rule close part of the hedge, and the account is no longer neutral.

#[test]
fn at_the_borrow_cap_the_rule_closes_part_of_the_hedge_instead_of_topping_up() {
    // +150% over ten days at 1×: the top-ups take the loan to the owner's 50% cap.
    let path = bars(&ramp(10_000, 25_000, 10 * 1_440));
    let run = Hold::autopilot(1, F, 1).replay(&path);
    assert!(!run.metrics.liquidated());
    assert!(run.metrics.top_ups > 20, "{:?}", run.metrics);
    let reductions = acted(&run, |a| matches!(a, Action::ReduceTrading { .. }));
    assert!(reductions > 0, "{:?}", run.metrics);
    assert_eq!(reductions, run.metrics.hedge_reductions);
    assert!(
        run.metrics.trading_cost.is_positive(),
        "closing costs slippage"
    );
    // Never more than the cap: 50% LTV is 58.8% of the debt Kamino liquidates at.
    assert!(run.metrics.max_utilization <= 5_883, "{:?}", run.metrics);
    assert!(run.metrics.hedge_end.unwrap() < 9_000);
}

#[test]
fn at_two_times_a_long_rally_makes_the_rule_close_part_of_the_hedge() {
    // At 2× each top-up is borrowed against JLP whose value rises by less than the
    // hedge loses, so a long rally pushes Kamino past its trigger. Hedge-first
    // deleveraging then closes part of the hedge to repay it.
    let path = bars(&ramp(10_000, 16_000, 10 * 1_440));
    let run = Hold::autopilot(2, F, 1).replay(&path);
    assert!(!run.metrics.liquidated());
    assert!(run.metrics.hedge_reductions >= 1, "{:?}", run.metrics);
    assert!(run.metrics.trading_cost.is_positive());
    assert!(run.metrics.max_utilization <= 8_500);
    assert!(
        run.metrics.hedge_end.unwrap() < 9_000,
        "{:?}",
        run.metrics.hedge_end
    );
    // The same rally at 1× stays neutral: Kamino is far from its trigger and the cap.
    let unlevered = Hold::autopilot(1, F, 1).replay(&path);
    assert!(neutral(&unlevered));
    assert_eq!(unlevered.metrics.hedge_reductions, 0);
}
