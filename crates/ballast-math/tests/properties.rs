//! Property tests for the decision rule. Each action is checked against the
//! expected-effect model (`simulate`) on random but realistic portfolios.
//! More cases: `PROPTEST_CASES=100000 cargo test -p ballast-math --test properties`.
#![allow(clippy::arithmetic_side_effects, clippy::unwrap_used, missing_docs)]

mod common;

use ballast_math::{
    Action, BPS_ONE, Bps, DeleverageOrder, LendingBand, LendingHealth, Mode, Portfolio, Settings,
    TradingBand, TradingHealth, Usd, decide, simulate,
};
use common::{BRANCHES, MAX, branch, frac, portfolio, settings, usd};
use proptest::prelude::*;
use proptest::strategy::ValueTree;
use proptest::test_runner::TestRunner;

/// Rounding slack for reduction estimates, in micro-dollars.
const SLACK: i128 = 10;

/// The generators must reach every branch of the rule often enough that a default
/// run (256 cases) checks each, or the properties prove less than they seem to.
/// `NoRemedy` needs bad debt, which they never produce; a scenario covers it.
#[test]
fn generators_reach_every_branch() {
    const CASES: usize = 20_000;
    // At 1%, a 256-case run misses a branch with probability under 8%; the rarest
    // branch (top up, about 2%) is missed with probability under 1%.
    const MIN_SHARE: usize = CASES / 100;
    let mut runner = TestRunner::deterministic();
    let cases = (portfolio(), settings());
    let mut counts = [0usize; BRANCHES.len()];
    for _ in 0..CASES {
        let (p, s) = cases.new_tree(&mut runner).unwrap().current();
        if let Some(i) = branch(&p, decide(&p, &s).unwrap(), &s) {
            counts[i] += 1;
        }
    }
    let report: Vec<_> = BRANCHES.iter().zip(counts).collect();
    assert!(
        counts.iter().all(|&c| c >= MIN_SHARE),
        "rare branches in {CASES} cases: {report:?}"
    );
}

/// `equity >= ratio × maintenance` up to `slack` micro-dollars.
fn trading_at_least(t: &TradingHealth, ratio: Bps, slack: i128) -> bool {
    let lhs = (i128::from(t.equity().micros()) + slack) * i128::from(BPS_ONE);
    lhs >= i128::from(ratio.get()) * i128::from(t.maintenance().micros())
}

/// `debt <= ratio × liquidation_debt` up to `slack` micro-dollars.
fn lending_at_most(l: &LendingHealth, ratio: Bps, slack: i128) -> bool {
    let lhs = (i128::from(l.debt().micros()) - slack) * i128::from(BPS_ONE);
    lhs <= i128::from(ratio.get()) * i128::from(l.liquidation_debt().micros())
}

proptest! {
    #[test]
    fn every_action_keeps_its_promise(p in portfolio(), s in settings()) {
        let action = decide(&p, &s).unwrap();
        let after = simulate(&p, action, &s).unwrap();
        let (l, t) = (&p.lending, &p.trading);
        let trading_danger = t.is_below(s.trading.min).unwrap();
        let lending_danger = l.is_above(s.lending.trigger).unwrap();

        match action {
            Action::None => {
                prop_assert!(!trading_danger && !lending_danger);
            }
            Action::TopUpTrading { amount } => {
                prop_assert!(trading_danger && amount.is_positive());
                prop_assert!(!after.trading.is_below(s.trading.min).unwrap());
                prop_assert!(!after.lending.is_above(s.lending.trigger).unwrap());
                prop_assert!(after.lending.debt() <= l.allowed_debt().max(l.debt()));
                let cap = frac(l.collateral().micros(), s.lending.borrow_cap_ltv.get());
                prop_assert!(after.lending.debt().micros() <= cap.max(l.debt().micros()));
                // Aims at the target whenever the lending venue can lend that much.
                let capacity =
                    l.borrow_capacity(s.lending.borrow_cap_ltv, s.lending.trigger).unwrap();
                if capacity >= t.shortfall_to(s.trading.target).unwrap() {
                    prop_assert!(!after.trading.is_below(s.trading.target).unwrap());
                }
            }
            Action::RepayLending { amount } => {
                prop_assert!(!trading_danger && lending_danger && amount.is_positive());
                prop_assert!(amount <= t.withdrawable());
                prop_assert!(!after.lending.is_above(s.lending.trigger).unwrap());
                prop_assert!(!after.trading.is_below(s.trading.target).unwrap());
                // Aims at the target whenever enough margin is free.
                let free = t.free_above(s.trading.target).unwrap();
                if free >= l.excess_debt_over(s.lending.target).unwrap() {
                    prop_assert!(!after.lending.is_above(s.lending.target).unwrap());
                }
            }
            Action::ReturnExcess { amount } => {
                prop_assert!(!trading_danger && !lending_danger);
                prop_assert!(t.is_above(s.trading.max).unwrap());
                prop_assert!(amount.is_positive() && amount >= s.return_threshold);
                prop_assert!(amount <= t.withdrawable() && amount <= l.debt());
                prop_assert!(!after.trading.is_below(s.trading.target).unwrap());
            }
            Action::ReduceTrading { fraction } => {
                prop_assert!(fraction > Bps::ZERO && fraction <= Bps::ONE);
                if trading_danger {
                    // Closing everything is the fallback when nothing restores the target.
                    if fraction < Bps::ONE {
                        prop_assert!(trading_at_least(&after.trading, s.trading.target, SLACK));
                    }
                } else {
                    // Cutting the hedge to repay the lending venue: only when the owner
                    // prefers it, and enough that the repayment clears the trigger.
                    prop_assert!(lending_danger);
                    prop_assert_eq!(s.deleverage_order, DeleverageOrder::TradingFirst);
                    let freed = after.trading.free_above(s.trading.target).unwrap().micros();
                    let needed = l.excess_debt_over(s.lending.trigger).unwrap().micros();
                    prop_assert!(
                        i128::from(freed) + SLACK >= i128::from(needed),
                        "freed {freed}, needed {needed}"
                    );
                    prop_assert!(trading_at_least(&after.trading, s.trading.target, SLACK));
                }
            }
            Action::ReduceLending { collateral } => {
                prop_assert!(!trading_danger && lending_danger);
                prop_assert!(collateral.is_positive() && collateral <= l.collateral());
                if collateral < l.collateral() {
                    prop_assert!(lending_at_most(&after.lending, s.lending.target, SLACK));
                }
            }
            Action::NoRemedy => {
                prop_assert!(trading_danger || lending_danger);
            }
        }
    }

    #[test]
    fn transfers_never_ping_pong(p in portfolio(), s in settings()) {
        let first = decide(&p, &s).unwrap();
        let after = simulate(&p, first, &s).unwrap();
        let second = decide(&after, &s).unwrap();
        match first {
            Action::TopUpTrading { .. } => prop_assert!(
                !matches!(second, Action::RepayLending { .. } | Action::ReturnExcess { .. }),
                "{first:?} then {second:?}"
            ),
            Action::RepayLending { .. } | Action::ReturnExcess { .. } => prop_assert!(
                !matches!(second, Action::TopUpTrading { .. }),
                "{first:?} then {second:?}"
            ),
            _ => {}
        }
    }

    #[test]
    fn mode_does_not_change_the_decision(p in portfolio(), s in settings()) {
        let mut off = s;
        off.mode = Mode::Off;
        let mut protect = s;
        protect.mode = Mode::Protect;
        prop_assert_eq!(decide(&p, &off).unwrap(), decide(&p, &protect).unwrap());
    }

    #[test]
    fn healthy_needs_nothing(p in portfolio(), s in settings()) {
        let (l, t) = (&p.lending, &p.trading);
        let healthy = !t.is_below(s.trading.min).unwrap()
            && !t.is_above(s.trading.max).unwrap()
            && !l.is_above(s.lending.trigger).unwrap();
        if healthy {
            prop_assert_eq!(decide(&p, &s).unwrap(), Action::None);
        }
    }

    /// Nothing leaves the account: transfers keep its net value, and cutting
    /// positions or selling collateral loses at most the slippage allowed.
    #[test]
    fn money_stays_inside(p in portfolio(), s in settings()) {
        let action = decide(&p, &s).unwrap();
        let after = simulate(&p, action, &s).unwrap();
        let cost = net_value(&p) - net_value(&after);
        let slip = i128::from(s.max_slippage.get());
        match action {
            Action::ReduceTrading { fraction } => {
                // Closed notional × slippage, plus a micro-dollar per rounding.
                let closed = i128::from(p.trading.notional().micros()) * i128::from(fraction.get());
                prop_assert!(cost >= 0);
                prop_assert!(cost * 100_000_000 <= closed * slip + 200_000_000, "cost {cost}");
            }
            Action::ReduceLending { collateral } => {
                prop_assert!(cost >= 0);
                let sold = i128::from(collateral.micros());
                prop_assert!(cost * 10_000 <= sold * slip + 10_000, "cost {cost}");
            }
            _ => prop_assert_eq!(cost, 0),
        }
    }

    /// A worse market never makes the action softer, within the same kind of action:
    /// a loss on the trading venue, or a fall in the lending collateral's price.
    #[test]
    fn worse_never_means_softer(
        p in portfolio(), s in settings(), loss in 0i64..=MAX / 100, fall in 0u32..=5_000
    ) {
        let base = decide(&p, &s).unwrap();
        let trading_danger = |q: &Portfolio| q.trading.is_below(s.trading.min).unwrap();

        let poorer = Portfolio { trading: after_loss(&p.trading, loss), ..p };
        match (base, decide(&poorer, &s).unwrap()) {
            (Action::TopUpTrading { amount: a }, Action::TopUpTrading { amount: b }) => {
                prop_assert!(b >= a);
            }
            (Action::ReduceTrading { fraction: a }, Action::ReduceTrading { fraction: b })
                if trading_danger(&p) && trading_danger(&poorer) => prop_assert!(b >= a),
            _ => {}
        }

        let cheaper = Portfolio { lending: after_fall(&p.lending, fall), ..p };
        match (base, decide(&cheaper, &s).unwrap()) {
            (Action::RepayLending { amount: a }, Action::RepayLending { amount: b }) => {
                prop_assert!(b >= a);
            }
            (Action::ReduceTrading { fraction: a }, Action::ReduceTrading { fraction: b })
                if !trading_danger(&p) => prop_assert!(b >= a, "hedge cut {a:?} -> {b:?}"),
            (Action::ReduceLending { collateral: a }, Action::ReduceLending { collateral: b }) => {
                // Compare shares of the collateral sold: the cheaper one has less of it.
                let share = |sold: Usd, l: &LendingHealth| {
                    i128::from(sold.micros()) * i128::from(BPS_ONE)
                        / i128::from(l.collateral().micros()).max(1)
                };
                prop_assert!(share(b, &cheaper.lending) + 1 >= share(a, &p.lending));
            }
            _ => {}
        }
    }

    /// Any values, even absurd ones: an error is fine, a panic is not.
    #[test]
    fn never_panics(
        lending in proptest::array::uniform4(0..=i64::MAX),
        equity in any::<i64>(),
        trading in proptest::array::uniform4(0..=i64::MAX),
        s in settings(),
        amount in any::<i64>(),
        fraction in any::<u32>(),
    ) {
        let [collateral, debt, allowed, liquidation] = lending.map(usd);
        let [maintenance, initial, notional, withdrawable] = trading.map(usd);
        let p = Portfolio {
            lending: LendingHealth::new(collateral, debt, allowed, liquidation).unwrap(),
            trading: TradingHealth::new(usd(equity), maintenance, initial, notional, withdrawable)
                .unwrap(),
        };
        if let Ok(action) = decide(&p, &s) {
            let _ = simulate(&p, action, &s);
        }
        let amount = usd(amount);
        let fraction = Bps::new(fraction);
        for action in [
            Action::TopUpTrading { amount },
            Action::RepayLending { amount },
            Action::ReturnExcess { amount },
            Action::ReduceTrading { fraction },
            Action::ReduceLending { collateral: amount },
        ] {
            let _ = simulate(&p, action, &s);
        }
    }

    #[test]
    fn invalid_settings_are_rejected(
        p in portfolio(),
        bands in proptest::array::uniform7(any::<u32>()),
        return_threshold in any::<i64>(),
    ) {
        let [min, target, max, l_target, trigger, cap, slippage] = bands.map(Bps::new);
        let s = Settings {
            mode: Mode::Protect,
            trading: TradingBand { min, target, max },
            lending: LendingBand { target: l_target, trigger, borrow_cap_ltv: cap },
            return_threshold: usd(return_threshold),
            max_slippage: slippage,
            deleverage_order: DeleverageOrder::TradingFirst,
        };
        prop_assert_eq!(decide(&p, &s).is_ok(), s.validate().is_ok());
    }
}

/// Collateral minus debt plus trading equity.
fn net_value(p: &Portfolio) -> i128 {
    i128::from(p.lending.collateral().micros()) - i128::from(p.lending.debt().micros())
        + i128::from(p.trading.equity().micros())
}

/// The trading account after losing `loss` of equity; what it lets withdraw shrinks too.
fn after_loss(t: &TradingHealth, loss: i64) -> TradingHealth {
    let equity = t.equity().checked_sub(usd(loss)).unwrap();
    let room = equity.checked_sub(t.initial()).unwrap().positive_part();
    TradingHealth::new(
        equity,
        t.maintenance(),
        t.initial(),
        t.notional(),
        t.withdrawable().min(room),
    )
    .unwrap()
}

/// The lending position after its collateral's price falls by `fall` basis points.
fn after_fall(l: &LendingHealth, fall: u32) -> LendingHealth {
    let keep = BPS_ONE - fall;
    let scale = |v: Usd| usd(frac(v.micros(), keep));
    LendingHealth::new(
        scale(l.collateral()),
        l.debt(),
        scale(l.allowed_debt()),
        scale(l.liquidation_debt()),
    )
    .unwrap()
}
