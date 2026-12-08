//! Readable scenarios of the decision rule, with exact expected actions, on example
//! settings: a Phoenix band of 130% / 150% / 200% of maintenance and a Kamino band of 70% /
//! 85% of the liquidation debt. Amounts are in cents for readability, written as
//! `dollars_cents`.
#![allow(clippy::unwrap_used, clippy::inconsistent_digit_grouping, missing_docs)]

use ballast_math::{
    Action, Bps, DeleverageOrder, LendingBand, LendingHealth, Mode, Portfolio, Settings,
    TradingBand, TradingHealth, Usd, decide, simulate,
};

/// Cents to micro-dollars.
fn c(cents: i64) -> Usd {
    Usd::from_micros(cents.checked_mul(10_000).unwrap())
}

fn settings() -> Settings {
    Settings {
        mode: Mode::Protect,
        trading: TradingBand {
            min: Bps::new(13_000),
            target: Bps::new(15_000),
            max: Bps::new(20_000),
        },
        lending: LendingBand {
            target: Bps::new(7_000),
            trigger: Bps::new(8_500),
            borrow_cap_ltv: Bps::new(5_000),
        },
        return_threshold: c(500_00),
        max_slippage: Bps::new(50),
        deleverage_order: DeleverageOrder::TradingFirst,
    }
}

fn lending(collateral: i64, debt: i64, allowed: i64, liquidation: i64) -> LendingHealth {
    LendingHealth::new(c(collateral), c(debt), c(allowed), c(liquidation)).unwrap()
}

fn trading(
    equity: i64,
    maintenance: i64,
    initial: i64,
    notional: i64,
    withdrawable: i64,
) -> TradingHealth {
    TradingHealth::new(
        c(equity),
        c(maintenance),
        c(initial),
        c(notional),
        c(withdrawable),
    )
    .unwrap()
}

fn no_positions() -> TradingHealth {
    trading(0, 0, 0, 0, 0)
}

/// Everything inside its band: Phoenix at 160%, Kamino at 50%. Nothing to do.
#[test]
fn healthy_portfolio_needs_nothing() {
    let p = Portfolio {
        lending: lending(10_000_00, 4_000_00, 6_700_00, 8_000_00),
        trading: trading(400_00, 250_00, 500_00, 5_000_00, 0),
    };
    assert_eq!(decide(&p, &settings()).unwrap(), Action::None);
}

/// S4. SOL +13%: the short has lost, Phoenix margin is at 124% (< 130%).
/// JLP collateral rose, so Kamino can lend: top up to the 150% target.
#[test]
fn s4_rally_tops_up_the_hedge() {
    let p = Portfolio {
        lending: lending(10_650_00, 1_000_00, 7_135_50, 8_520_00),
        trading: trading(350_00, 282_50, 565_00, 5_650_00, 0),
    };
    let action = decide(&p, &settings()).unwrap();
    // 150% × 282.50 = 423.75; 423.75 − 350.00 = 73.75
    assert_eq!(action, Action::TopUpTrading { amount: c(73_75) });
    let after = simulate(&p, action, &settings()).unwrap();
    assert!(!after.trading.is_below(Bps::new(15_000)));
}

/// S5 with leverage. SOL −25%: Kamino is at 95% of its liquidation debt (> 85%),
/// the short is in profit. Repay from free margin, limited by what Phoenix lets withdraw.
#[test]
fn s5_crash_repays_from_hedge_profit() {
    let p = Portfolio {
        lending: lending(26_250_00, 20_000_00, 17_587_50, 21_000_00),
        trading: trading(5_250_00, 562_50, 1_125_00, 11_250_00, 4_125_00),
    };
    let action = decide(&p, &settings()).unwrap();
    assert_eq!(
        action,
        Action::RepayLending {
            amount: c(4_125_00)
        }
    );
    let after = simulate(&p, action, &settings()).unwrap();
    assert!(!after.lending.is_above(Bps::new(8_500)));
}

/// S6. Too much margin idles on Phoenix: return it to repay debt.
#[test]
fn s6_returns_excess_margin() {
    let p = Portfolio {
        lending: lending(10_000_00, 2_000_00, 6_700_00, 8_000_00),
        trading: trading(3_000_00, 250_00, 500_00, 5_000_00, 2_500_00),
    };
    // Free above 150% is 2625, Phoenix allows 2500, debt is only 2000.
    let action = decide(&p, &settings()).unwrap();
    assert_eq!(
        action,
        Action::ReturnExcess {
            amount: c(2_000_00)
        }
    );
    let after = simulate(&p, action, &settings()).unwrap();
    assert_eq!(after.lending.debt(), Usd::ZERO);
    assert!(!after.trading.is_below(Bps::new(15_000)));
}

/// Phoenix holds margin but no positions: all of it can go back to repay debt.
#[test]
fn margin_without_positions_returns() {
    let p = Portfolio {
        lending: lending(10_000_00, 2_000_00, 6_700_00, 8_000_00),
        trading: trading(1_000_00, 0, 0, 0, 1_000_00),
    };
    assert_eq!(
        decide(&p, &settings()).unwrap(),
        Action::ReturnExcess {
            amount: c(1_000_00)
        }
    );
}

/// Phoenix is far above its maximum but lets nothing be withdrawn yet: wait.
#[test]
fn nothing_withdrawable_stays() {
    let p = Portfolio {
        lending: lending(10_000_00, 2_000_00, 6_700_00, 8_000_00),
        trading: trading(1_000_00, 250_00, 500_00, 5_000_00, 0),
    };
    assert_eq!(decide(&p, &settings()).unwrap(), Action::None);
}

/// Small excess below the return threshold stays where it is.
#[test]
fn small_excess_stays() {
    let p = Portfolio {
        lending: lending(10_000_00, 2_000_00, 6_700_00, 8_000_00),
        trading: trading(1_000_00, 250_00, 500_00, 5_000_00, 400_00),
    };
    assert_eq!(decide(&p, &settings()).unwrap(), Action::None);
}

/// Both venues in danger: Kamino cannot lend, so close part of the hedge.
#[test]
fn both_in_danger_reduces_the_hedge() {
    let p = Portfolio {
        lending: lending(10_000_00, 7_000_00, 6_700_00, 8_000_00),
        trading: trading(300_00, 282_50, 565_00, 5_650_00, 0),
    };
    // f = (1.5·282.5 − 300) / (1.5·282.5 − 0.005·5650) = 123.75 / 395.5 → 3129 bps (rounded up)
    assert_eq!(
        decide(&p, &settings()).unwrap(),
        Action::ReduceTrading {
            fraction: Bps::new(3_129)
        }
    );
}

/// Kamino in danger with no hedge to draw from: sell collateral to repay.
#[test]
fn unhedged_lending_danger_sells_collateral() {
    let p = Portfolio {
        lending: lending(10_000_00, 7_200_00, 6_700_00, 8_000_00),
        trading: no_positions(),
    };
    let action = decide(&p, &settings()).unwrap();
    // C = (7200·1e4 − 7000·8000)·10000 / (9950·10000 − 7000·8000) = 3678.160919… → rounded up
    assert_eq!(
        action,
        Action::ReduceLending {
            collateral: Usd::from_micros(3_678_160_920)
        }
    );
    let after = simulate(&p, action, &settings()).unwrap();
    assert!(!after.lending.is_above(Bps::new(7_001)));
}

/// Kamino in danger, the hedge has margin locked in positions, and the owner prefers
/// to cut the hedge first: close just enough of it to repay Kamino to its target.
#[test]
fn lending_danger_cuts_hedge_first() {
    let p = Portfolio {
        lending: lending(10_000_00, 7_200_00, 6_700_00, 8_000_00),
        trading: trading(2_100_00, 1_000_00, 2_000_00, 20_000_00, 100_00),
    };
    // Kamino needs 7200 − 0.7·8000 = 1600 to reach its target; Phoenix lets withdraw 100.
    // Closing f frees margin while the rest still covers the initial requirement:
    // 2100 − f·20000·0.005 − (1 − f)·2000 >= 1600 -> f >= 15/19 -> 7895 bps.
    let action = decide(&p, &settings()).unwrap();
    assert_eq!(
        action,
        Action::ReduceTrading {
            fraction: Bps::new(7_895)
        }
    );
    // The next step repays Kamino to its target from the freed margin.
    let after = simulate(&p, action, &settings()).unwrap();
    assert_eq!(
        decide(&after, &settings()).unwrap(),
        Action::RepayLending {
            amount: c(1_600_00)
        }
    );

    let mut lending_first = settings();
    lending_first.deleverage_order = DeleverageOrder::LendingFirst;
    assert!(matches!(
        decide(&p, &lending_first).unwrap(),
        Action::ReduceLending { .. }
    ));
}

/// The hedge is too small to repay Kamino to its target, but closing all of it frees
/// enough to clear the trigger: close it all rather than sell collateral.
#[test]
fn small_hedge_is_closed_in_full() {
    let p = Portfolio {
        lending: lending(10_000_00, 7_200_00, 6_700_00, 8_000_00),
        trading: trading(600_00, 250_00, 500_00, 5_000_00, 0),
    };
    // Kamino needs 400 to clear 85% and 1600 to reach 70%. Closing everything costs 25;
    // Phoenix keeps the 100 above the initial requirement locked, and the model assumes
    // it stays locked: 600 − 25 − 100 = 475 frees, enough for the trigger only.
    let action = decide(&p, &settings()).unwrap();
    assert_eq!(action, Action::ReduceTrading { fraction: Bps::ONE });
    let after = simulate(&p, action, &settings()).unwrap();
    assert_eq!(
        decide(&after, &settings()).unwrap(),
        Action::RepayLending { amount: c(475_00) }
    );
}

/// With a high slippage limit, closing costs more than it releases in initial margin,
/// so the freed margin peaks before everything is closed: close the share at the peak.
#[test]
fn closing_everything_is_not_always_best() {
    let p = Portfolio {
        lending: lending(10_000_00, 7_220_00, 6_700_00, 8_000_00),
        trading: trading(1_850_00, 1_000_00, 1_000_00, 20_000_00, 800_00),
    };
    let mut s = settings();
    s.max_slippage = Bps::new(700);
    // Kamino needs 420 to clear 85% and 1620 to reach 70%. Free margin after closing
    // f (50 stays locked): at the 150% ratio 350 + 100·f, under the initial
    // requirement 800 − 400·f. The smaller of the two peaks at f = 90% with 440;
    // closing everything would free only 400.
    let action = decide(&p, &s).unwrap();
    assert_eq!(
        action,
        Action::ReduceTrading {
            fraction: Bps::new(9_000)
        }
    );
    let after = simulate(&p, action, &s).unwrap();
    assert_eq!(
        decide(&after, &s).unwrap(),
        Action::RepayLending { amount: c(440_00) }
    );
}

/// Closing never frees margin here (each dollar of initial margin released costs two
/// in slippage, and Phoenix keeps the profit locked), so the hedge cannot repay
/// Kamino: sell collateral even though the owner prefers cutting the hedge.
#[test]
fn hedge_that_cannot_help_falls_back_to_collateral() {
    let p = Portfolio {
        lending: lending(10_000_00, 7_200_00, 6_700_00, 8_000_00),
        trading: trading(3_000_00, 100_00, 100_00, 10_000_00, 300_00),
    };
    let mut s = settings();
    s.max_slippage = Bps::new(200);
    assert!(matches!(
        decide(&p, &s).unwrap(),
        Action::ReduceLending { .. }
    ));
}

/// Phoenix reports a requirement but there are no positions to close (for example,
/// resting orders hold margin) and Kamino cannot lend: nothing to do but alert.
#[test]
fn requirement_without_positions_has_no_remedy() {
    let p = Portfolio {
        lending: lending(10_000_00, 7_000_00, 6_700_00, 8_000_00),
        trading: trading(100_00, 100_00, 100_00, 0, 0),
    };
    assert_eq!(decide(&p, &settings()).unwrap(), Action::NoRemedy);
}

/// A stablecoin-like market with a 96% liquidation threshold: at a 10% slippage limit,
/// selling collateral loses more than it frees, so it cannot help.
#[test]
fn selling_that_cannot_help_has_no_remedy() {
    let p = Portfolio {
        lending: lending(10_000_00, 9_500_00, 9_000_00, 9_600_00),
        trading: no_positions(),
    };
    let mut s = settings();
    s.lending.target = Bps::new(9_500);
    s.lending.trigger = Bps::new(9_800);
    s.max_slippage = Bps::new(1_000);
    // Loaded 98.96% > 98%. Selling C repays 0.9·C and lowers the limit by 0.96·C·0.95.
    assert_eq!(decide(&p, &s).unwrap(), Action::NoRemedy);
}

/// Debt with no collateral at all: nothing helps, the owner must be alerted.
#[test]
fn bad_debt_has_no_remedy() {
    let p = Portfolio {
        lending: lending(0, 100_00, 0, 0),
        trading: no_positions(),
    };
    assert_eq!(decide(&p, &settings()).unwrap(), Action::NoRemedy);
}

/// Invalid settings are rejected, not acted upon.
#[test]
fn invalid_settings_are_an_error() {
    let mut s = settings();
    s.trading.target = s.trading.min;
    let p = Portfolio {
        lending: lending(0, 0, 0, 0),
        trading: no_positions(),
    };
    assert!(decide(&p, &s).is_err());
}
