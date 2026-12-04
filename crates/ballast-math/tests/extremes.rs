//! The rule at the ends of its types.
//!
//! Every error the crate can return is reached here on purpose, one test per way to
//! reach it, so the coverage gate (`make coverage`) can require every region to run.
//! Then every function runs at the corners of its inputs, where its exact arithmetic is
//! tightest: the products and sums it does without a check are linear in each input,
//! so they are largest at the corners, and a bound that did not hold would stop a test.
#![allow(
    clippy::unwrap_used,
    clippy::arithmetic_side_effects,
    reason = "tests: a failed unwrap or an overflow in a test is a failure to report"
)]

use ballast_math::{
    Action, BPS_ONE, Bps, DeleverageOrder, LendingBand, LendingHealth, MathError, Mode, Portfolio,
    Settings, TradingBand, TradingHealth, Usd, decide, simulate,
};

const MAX: i64 = i64::MAX;
const MIN: i64 = i64::MIN;

fn usd(micros: i64) -> Usd {
    Usd::from_micros(micros)
}

fn lending(collateral: i64, debt: i64, allowed: i64, liquidation: i64) -> LendingHealth {
    LendingHealth::new(usd(collateral), usd(debt), usd(allowed), usd(liquidation)).unwrap()
}

fn trading(
    equity: i64,
    maintenance: i64,
    initial: i64,
    notional: i64,
    withdrawable: i64,
) -> TradingHealth {
    TradingHealth::new(
        usd(equity),
        usd(maintenance),
        usd(initial),
        usd(notional),
        usd(withdrawable),
    )
    .unwrap()
}

/// Valid settings with the bands at the given basis points.
fn settings(trading: [u32; 3], lending: [u32; 3], order: DeleverageOrder) -> Settings {
    let [min, target, max] = trading.map(Bps::new);
    let [l_target, trigger, cap] = lending.map(Bps::new);
    let s = Settings {
        mode: Mode::Protect,
        trading: TradingBand { min, target, max },
        lending: LendingBand {
            target: l_target,
            trigger,
            borrow_cap_ltv: cap,
        },
        return_threshold: Usd::ZERO,
        max_slippage: Bps::new(1_000),
        deleverage_order: order,
    };
    s.validate().unwrap();
    s
}

fn backtested(order: DeleverageOrder) -> Settings {
    settings([60_000, 90_000, 150_000], [6_000, 7_500, 5_000], order)
}

// Errors of the health types ----------------------------------------------------------

#[test]
fn lending_health_refuses_each_negative_value() {
    for at in 0..4 {
        let mut values = [usd(1); 4];
        values[at] = usd(-1);
        let [collateral, debt, allowed, liquidation] = values;
        assert_eq!(
            LendingHealth::new(collateral, debt, allowed, liquidation),
            Err(MathError::NegativeValue),
            "value {at}"
        );
    }
}

#[test]
fn trading_health_refuses_each_negative_value_but_equity() {
    assert!(TradingHealth::new(usd(MIN), usd(1), usd(1), usd(1), usd(1)).is_ok());
    for at in 0..4 {
        let mut values = [usd(1); 4];
        values[at] = usd(-1);
        let [maintenance, initial, notional, withdrawable] = values;
        assert_eq!(
            TradingHealth::new(usd(1), maintenance, initial, notional, withdrawable),
            Err(MathError::NegativeValue),
            "value {at}"
        );
    }
}

#[test]
fn a_shortfall_too_large_for_usd_is_an_overflow() {
    let t = trading(0, MAX, 0, 0, 0);
    assert_eq!(t.shortfall_to(Bps::new(u32::MAX)), Err(MathError::Overflow));
    assert_eq!(t.shortfall_to(Bps::ONE), Ok(usd(MAX)));
}

/// Equity at the bottom of its type and an initial requirement to cover: even the best
/// share leaves the account short by more than a [`Usd`] holds.
#[test]
fn a_lack_too_large_for_usd_is_an_overflow() {
    let t = trading(MIN, 0, 1, MAX, 0);
    assert_eq!(
        t.max_free(Bps::new(15_000), Bps::new(1_000)),
        Err(MathError::Overflow)
    );
    // One micro-dollar less to cover, and the lack fits.
    let t = trading(MIN, 0, 0, MAX, 0);
    assert_eq!(
        t.max_free(Bps::new(15_000), Bps::new(1_000)),
        Ok((Bps::ZERO, usd(MIN)))
    );
}

// Errors of the rule ------------------------------------------------------------------

/// The top-up the trading minimum needs is more than a [`Usd`] holds.
#[test]
fn decide_overflows_on_a_top_up_to_the_minimum() {
    let s = settings(
        [30_000, 40_000, 50_000],
        [6_000, 7_500, 5_000],
        DeleverageOrder::TradingFirst,
    );
    let p = Portfolio {
        lending: lending(MAX, 0, MAX, MAX),
        trading: trading(0, 1 << 62, 0, 1, 0),
    };
    assert_eq!(decide(&p, &s), Err(MathError::Overflow));
}

/// The minimum is within reach, but the top-up to the target is not a [`Usd`].
#[test]
fn decide_overflows_on_a_top_up_to_the_target() {
    let s = settings(
        [10_001, 50_000, 60_000],
        [9_998, 9_999, 9_999],
        DeleverageOrder::TradingFirst,
    );
    let p = Portfolio {
        lending: lending(MAX, 0, MAX, MAX),
        trading: trading(0, 1 << 61, 0, 1, 0),
    };
    assert_eq!(decide(&p, &s), Err(MathError::Overflow));
}

/// Cutting the hedge is considered, and even its best share leaves the trading venue
/// short by more than a [`Usd`] holds.
#[test]
fn decide_overflows_on_the_best_hedge_cut() {
    let p = Portfolio {
        lending: lending(0, 1, 0, 0),
        trading: trading(MIN, 0, 1, MAX, 0),
    };
    let s = backtested(DeleverageOrder::TradingFirst);
    assert_eq!(decide(&p, &s), Err(MathError::Overflow));
    // Without the hedge as an option, nothing can be sold either.
    let s = backtested(DeleverageOrder::LendingFirst);
    assert_eq!(decide(&p, &s), Ok(Action::NoRemedy));
}

/// Selling collateral to repay trillions of dollars: the product of the debt and the
/// collateral does not fit.
#[test]
fn decide_overflows_on_selling_collateral() {
    let p = Portfolio {
        lending: lending(1 << 62, 1 << 62, 0, 0),
        trading: trading(0, 0, 0, 0, 0),
    };
    let s = backtested(DeleverageOrder::LendingFirst);
    assert_eq!(decide(&p, &s), Err(MathError::Overflow));
    // The same position a million times smaller sells all its collateral: it cannot
    // reach the target without liquidation room.
    let p = Portfolio {
        lending: lending(1 << 42, 1 << 42, 0, 0),
        ..p
    };
    assert_eq!(
        decide(&p, &s),
        Ok(Action::ReduceLending {
            collateral: usd(1 << 42)
        })
    );
}

// Errors of the model -----------------------------------------------------------------

fn portfolio(lending: LendingHealth, trading: TradingHealth) -> Portfolio {
    Portfolio { lending, trading }
}

fn simulated(p: &Portfolio, action: Action) -> Result<Portfolio, MathError> {
    simulate(p, action, &backtested(DeleverageOrder::TradingFirst))
}

/// [`simulated`] with closing positions free of slippage.
fn simulated_free(p: &Portfolio, action: Action) -> Result<Portfolio, MathError> {
    let s = Settings {
        max_slippage: Bps::ZERO,
        ..backtested(DeleverageOrder::TradingFirst)
    };
    simulate(p, action, &s)
}

#[test]
fn a_top_up_fails_on_each_value_it_moves() {
    let top_up = |amount| Action::TopUpTrading {
        amount: usd(amount),
    };
    let cases = [
        // The debt overflows.
        (
            lending(0, 1, 0, 0),
            trading(0, 0, 0, 0, 0),
            top_up(MAX),
            MathError::Overflow,
        ),
        // Taking back more debt than there is.
        (
            lending(0, 1, 0, 0),
            trading(0, 0, 0, 0, 0),
            top_up(-2),
            MathError::NegativeValue,
        ),
        // The equity overflows.
        (
            lending(0, 0, 0, 0),
            trading(MAX, 0, 0, 0, 0),
            top_up(1),
            MathError::Overflow,
        ),
        // What the venue lets withdraw overflows.
        (
            lending(0, 0, 0, 0),
            trading(0, 0, 0, 0, MAX),
            top_up(1),
            MathError::Overflow,
        ),
        // Taking back more than the venue lets withdraw.
        (
            lending(0, 1, 0, 0),
            trading(0, 0, 0, 0, 0),
            top_up(-1),
            MathError::NegativeValue,
        ),
    ];
    for (l, t, action, error) in cases {
        assert_eq!(
            simulated(&portfolio(l, t), action),
            Err(error),
            "{action:?}"
        );
    }
}

#[test]
fn a_repayment_fails_on_each_value_it_moves() {
    for repay in [
        |amount| Action::RepayLending {
            amount: usd(amount),
        },
        |amount| Action::ReturnExcess {
            amount: usd(amount),
        },
    ] {
        let cases = [
            // The debt overflows.
            (
                lending(0, 0, 0, 0),
                trading(0, 0, 0, 0, 0),
                repay(MIN),
                MathError::Overflow,
            ),
            // Repaying more than the debt.
            (
                lending(0, 0, 0, 0),
                trading(0, 0, 0, 0, 0),
                repay(1),
                MathError::NegativeValue,
            ),
            // The equity overflows.
            (
                lending(0, 1, 0, 0),
                trading(MIN, 0, 0, 0, 1),
                repay(1),
                MathError::Overflow,
            ),
            // What the venue lets withdraw overflows.
            (
                lending(0, 0, 0, 0),
                trading(0, 0, 0, 0, MAX),
                repay(-1),
                MathError::Overflow,
            ),
            // Withdrawing more than the venue lets.
            (
                lending(0, 1, 0, 0),
                trading(0, 0, 0, 0, 0),
                repay(1),
                MathError::NegativeValue,
            ),
        ];
        for (l, t, action, error) in cases {
            assert_eq!(
                simulated(&portfolio(l, t), action),
                Err(error),
                "{action:?}"
            );
        }
    }
}

#[test]
fn closing_positions_fails_on_each_value_it_changes() {
    let close = |bps| Action::ReduceTrading {
        fraction: Bps::new(bps),
    };
    let none = lending(0, 0, 0, 0);
    let p = |t| portfolio(none, t);
    // Closing everything costs a tenth of the notional, below the equity's type.
    let t = trading(MIN, 0, 0, MAX, 0);
    assert_eq!(simulated(&p(t), close(BPS_ONE)), Err(MathError::Overflow));
    // A fraction far above one whole scales each requirement below its type. Without
    // slippage, closing costs nothing, so the equity stays as it is.
    for t in [
        trading(0, 0, MAX, 0, 0),
        trading(0, MAX, 0, 0, 0),
        trading(0, 0, 0, MAX, 0),
    ] {
        assert_eq!(
            simulated_free(&p(t), close(u32::MAX)),
            Err(MathError::Overflow),
            "{t:?}"
        );
    }
    // A fraction above one whole leaves negative requirements.
    let t = trading(0, 1, 0, 0, 0);
    assert_eq!(
        simulated(&p(t), close(2 * BPS_ONE)),
        Err(MathError::NegativeValue)
    );
}

#[test]
fn selling_collateral_fails_on_each_value_it_changes() {
    let sell = |amount| Action::ReduceLending {
        collateral: usd(amount),
    };
    let flat = trading(0, 0, 0, 0, 0);
    let cases = [
        // Selling a negative amount past the collateral's type.
        (lending(1, 0, 0, 0), sell(MIN), MathError::Overflow),
        // Buying collateral with debt past the debt's type.
        (lending(1, MAX, 0, 0), sell(-(1 << 62)), MathError::Overflow),
        // A negative sale raises each limit by multiples of itself.
        (lending(1, 0, MAX, 0), sell(-2), MathError::Overflow),
        (lending(1, 0, 0, MAX), sell(-2), MathError::Overflow),
        // Selling more than there is.
        (lending(1, 0, 0, 0), sell(2), MathError::NegativeValue),
        // Selling from nothing.
        (lending(0, 0, 0, 0), sell(1), MathError::InvalidDivisor),
    ];
    for (l, action, error) in cases {
        assert_eq!(simulated(&portfolio(l, flat), action), Err(error), "{l:?}");
    }
}

// Corners -----------------------------------------------------------------------------

/// Amounts at the ends of their types, and one that is neither.
const AMOUNTS: [i64; 3] = [0, 1_000_000, MAX];
const EQUITIES: [i64; 4] = [MIN, -1, 1_000_000, MAX];
const RATIOS: [u32; 5] = [0, 1, 9_999, BPS_ONE, u32::MAX];

fn lending_corners() -> impl Iterator<Item = LendingHealth> {
    AMOUNTS.into_iter().flat_map(|collateral| {
        AMOUNTS.into_iter().flat_map(move |debt| {
            AMOUNTS.into_iter().flat_map(move |allowed| {
                AMOUNTS
                    .into_iter()
                    .map(move |liquidation| lending(collateral, debt, allowed, liquidation))
            })
        })
    })
}

fn trading_corners() -> impl Iterator<Item = TradingHealth> {
    EQUITIES.into_iter().flat_map(|equity| {
        AMOUNTS.into_iter().flat_map(move |maintenance| {
            AMOUNTS.into_iter().flat_map(move |initial| {
                AMOUNTS.into_iter().flat_map(move |notional| {
                    AMOUNTS.into_iter().map(move |withdrawable| {
                        trading(equity, maintenance, initial, notional, withdrawable)
                    })
                })
            })
        })
    })
}

#[test]
fn lending_health_is_exact_at_the_corners() {
    for l in lending_corners() {
        for ratio in RATIOS.map(Bps::new) {
            let _ = l.is_above(ratio);
            let excess = l.excess_debt_over(ratio);
            assert!(
                !excess.is_negative() && excess <= l.debt(),
                "{l:?} {ratio:?}"
            );
            for cap in RATIOS.map(Bps::new) {
                let room = l.borrow_capacity(cap, ratio);
                assert!(!room.is_negative() && room <= l.allowed_debt(), "{l:?}");
            }
        }
    }
}

#[test]
fn trading_health_is_exact_at_the_corners() {
    for t in trading_corners() {
        for ratio in RATIOS.map(Bps::new) {
            let _ = (t.is_below(ratio), t.is_above(ratio));
            if let Ok(short) = t.shortfall_to(ratio) {
                assert!(!short.is_negative(), "{t:?}");
            }
            let free = t.free_above(ratio);
            assert!(!free.is_negative() && free <= t.withdrawable(), "{t:?}");
            for slippage in RATIOS.map(Bps::new) {
                let shares = [
                    t.reduction_to_ratio(ratio, slippage),
                    t.reduction_to_free(ratio, usd(MIN), slippage),
                    t.reduction_to_free(ratio, usd(MAX), slippage),
                ];
                for share in shares.into_iter().flatten() {
                    assert!(share <= Bps::ONE, "{t:?}");
                }
                if let Ok((share, _)) = t.max_free(ratio, slippage) {
                    assert!(share <= Bps::ONE, "{t:?}");
                }
            }
        }
    }
}

#[test]
fn the_rule_and_its_model_are_exact_at_the_corners() {
    let extreme = [
        settings(
            [10_001, 10_002, u32::MAX],
            [1, 2, 1],
            DeleverageOrder::TradingFirst,
        ),
        settings(
            [u32::MAX - 2, u32::MAX - 1, u32::MAX],
            [9_998, 9_999, 9_999],
            DeleverageOrder::LendingFirst,
        ),
    ];
    let actions = |amount: i64, share: u32| {
        [
            Action::TopUpTrading {
                amount: usd(amount),
            },
            Action::RepayLending {
                amount: usd(amount),
            },
            Action::ReduceTrading {
                fraction: Bps::new(share),
            },
            Action::ReduceLending {
                collateral: usd(amount),
            },
        ]
    };
    let lendings: Vec<_> = lending_corners().collect();
    for t in trading_corners() {
        for &l in &lendings {
            let p = portfolio(l, t);
            for s in &extreme {
                if let Ok(action) = decide(&p, s) {
                    let _ = simulate(&p, action, s);
                }
                for action in [MIN, MAX]
                    .into_iter()
                    .zip([0, u32::MAX])
                    .flat_map(|(amount, share)| actions(amount, share))
                {
                    let _ = simulate(&p, action, s);
                }
            }
        }
    }
}
