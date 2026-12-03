//! Generators shared by the property tests and the golden vectors: random but
//! realistic portfolios and settings, and the branch of the rule each case takes.
#![allow(
    dead_code,
    clippy::arithmetic_side_effects,
    clippy::unwrap_used,
    reason = "test generators; each test binary uses a different subset"
)]

use ballast_math::{
    Action, BPS_ONE, Bps, DeleverageOrder, LendingBand, LendingHealth, Mode, Portfolio, Settings,
    TradingBand, TradingHealth, Usd,
};
use proptest::prelude::*;

/// Up to $1B per value: far above any single account, well inside the math's range.
pub(crate) const MAX: i64 = 1_000_000_000 * 1_000_000;

pub(crate) fn usd(v: i64) -> Usd {
    Usd::from_micros(v)
}

pub(crate) fn frac(v: i64, bps: u32) -> i64 {
    i64::try_from(i128::from(v) * i128::from(bps) / i128::from(BPS_ONE)).unwrap()
}

pub(crate) fn settings() -> impl Strategy<Value = Settings> {
    (
        (10_001u32..=30_000, 1u32..=20_000, 1u32..=50_000),
        (1u32..=9_000, 1u32..=999, 1u32..=9_999),
        0i64..=10_000_000_000,
        0u32..=1_000,
        prop_oneof![Just(Mode::Off), Just(Mode::WarnOnly), Just(Mode::Protect)],
        prop_oneof![
            Just(DeleverageOrder::TradingFirst),
            Just(DeleverageOrder::LendingFirst)
        ],
    )
        .prop_filter_map(
            "lending trigger below 100%",
            |(t, l, ret, slip, mode, order)| {
                let trigger = l.0 + l.1;
                (trigger < BPS_ONE).then(|| Settings {
                    mode,
                    trading: TradingBand {
                        min: Bps::new(t.0),
                        target: Bps::new(t.0 + t.1),
                        max: Bps::new(t.0 + t.1 + t.2),
                    },
                    lending: LendingBand {
                        target: Bps::new(l.0),
                        trigger: Bps::new(trigger),
                        borrow_cap_ltv: Bps::new(l.2),
                    },
                    return_threshold: usd(ret),
                    max_slippage: Bps::new(slip),
                    deleverage_order: order,
                })
            },
        )
}

pub(crate) fn lending() -> impl Strategy<Value = LendingHealth> {
    (0..=MAX, 0u32..=9_500, 0u32..=10_000, 0u32..=20_000).prop_map(
        |(coll, lt, ltv_share, debt_share)| {
            let liq = frac(coll, lt);
            let allowed = frac(liq, ltv_share);
            let debt = frac(liq, debt_share);
            LendingHealth::new(usd(coll), usd(debt), usd(allowed), usd(liq)).unwrap()
        },
    )
}

pub(crate) fn trading() -> impl Strategy<Value = TradingHealth> {
    (
        0..=MAX / 10,
        10_000u32..=30_000,
        1u32..=50,
        -10_000i32..=60_000,
        0u32..=10_000,
    )
        .prop_map(|(maint, init_ratio, leverage, eq_ratio, w_share)| {
            let initial = frac(maint, init_ratio);
            let notional = maint * i64::from(leverage);
            let equity = i64::try_from(i128::from(maint) * i128::from(eq_ratio) / 10_000).unwrap();
            let withdrawable = frac((equity - initial).max(0), w_share);
            TradingHealth::new(
                usd(equity),
                usd(maint),
                usd(initial),
                usd(notional),
                usd(withdrawable),
            )
            .unwrap()
        })
}

pub(crate) fn portfolio() -> impl Strategy<Value = Portfolio> {
    (lending(), trading()).prop_map(|(lending, trading)| Portfolio { lending, trading })
}

/// Branches of the rule, for coverage. Cutting positions is split by the venue in
/// danger, since the two cases size the cut differently.
pub(crate) const BRANCHES: [&str; 7] = [
    "none",
    "top up trading",
    "repay lending",
    "return excess",
    "cut positions (trading in danger)",
    "cut hedge (lending in danger)",
    "sell collateral",
];

pub(crate) fn branch(p: &Portfolio, action: Action, s: &Settings) -> Option<usize> {
    Some(match action {
        Action::None => 0,
        Action::TopUpTrading { .. } => 1,
        Action::RepayLending { .. } => 2,
        Action::ReturnExcess { .. } => 3,
        Action::ReduceTrading { .. } if p.trading.is_below(s.trading.min).unwrap() => 4,
        Action::ReduceTrading { .. } => 5,
        Action::ReduceLending { .. } => 6,
        Action::NoRemedy => return None,
    })
}
