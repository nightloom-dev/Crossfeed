//! Golden vectors for `@ballast/math` (ADR 0002): inputs and the native results of
//! `decide`, `simulate`, `Settings::validate` and `Settings::is_risk_increase_to`.
//!
//! The TypeScript package runs every vector through the WebAssembly build and must
//! match exactly. This test fails when `vectors/decisions.json` is stale. After an
//! intended change to the rule, `make vectors` rewrites the file and the diff is
//! reviewed like code.
//!
//! Format: one vector per line; money is a decimal string of micro-dollars (JSON
//! numbers lose precision above 2^53); fractions are basis points; names are those
//! of the TypeScript API.
#![allow(
    clippy::arithmetic_side_effects,
    clippy::unwrap_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::inconsistent_digit_grouping,
    missing_docs
)]

mod common;

use ballast_math::{
    Action, Bps, DeleverageOrder, LendingBand, LendingHealth, MathError, Mode, Portfolio, Settings,
    SettingsError, TradingBand, TradingHealth, Usd, decide, simulate,
};
use common::{BRANCHES, branch, portfolio, settings};
use proptest::prelude::any;
use proptest::strategy::{Strategy, ValueTree};
use proptest::test_runner::{Config, RngAlgorithm, TestRng, TestRunner};
use serde_json::{Value, json};

const FILE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/vectors/decisions.json");
const ABOUT: &str = "Golden vectors for @ballast/math, written by \
                     crates/ballast-math/tests/vectors.rs. Do not edit: run `make vectors`.";
/// Random decision cases per branch of the rule.
const PER_BRANCH: usize = 8;
/// Fixed, so the file changes only when the rule or the generators change.
const SEED: [u8; 32] = *b"ballast golden vectors, seed 001";

#[test]
fn golden_vectors_are_current() {
    let text = render();
    serde_json::from_str::<Value>(&text).unwrap();
    if std::env::var_os("BALLAST_UPDATE_VECTORS").is_some() {
        std::fs::write(FILE, &text).unwrap();
        return;
    }
    let committed = std::fs::read_to_string(FILE)
        .unwrap_or_default()
        .replace("\r\n", "\n");
    if committed != text {
        let line = committed
            .lines()
            .zip(text.lines())
            .position(|(old, new)| old != new)
            .unwrap_or_else(|| committed.lines().count().min(text.lines().count()));
        panic!(
            "crates/ballast-math/vectors/decisions.json is stale from line {}: \
             run `make vectors` and review the diff",
            line + 1
        );
    }
}

/// The file: a few named sections, one vector per line, so diffs show what changed.
fn render() -> String {
    let cases = decision_cases();
    let sections = [
        ("decide", cases.iter().map(decide_vector).collect()),
        ("simulate", simulate_vectors(&cases)),
        ("validate", validate_vectors()),
        ("riskIncrease", risk_vectors()),
    ];
    let body: Vec<String> = sections
        .iter()
        .map(|(name, vectors): &(&str, Vec<Value>)| {
            let lines: Vec<String> = vectors.iter().map(|v| format!("    {v}")).collect();
            format!("  \"{name}\": [\n{}\n  ]", lines.join(",\n"))
        })
        .collect();
    format!("{{\n  \"about\": \"{ABOUT}\",\n{}\n}}\n", body.join(",\n"))
}

// Cases ---------------------------------------------------------------------------

/// A named decision case. The portfolio is the nine values in ABI order, so a case
/// can hold one that `ballast_math` refuses to build, such as a negative debt.
struct Case {
    name: String,
    portfolio: [i64; 9],
    settings: Settings,
}

fn runner() -> TestRunner {
    TestRunner::new_with_rng(
        Config::default(),
        TestRng::from_seed(RngAlgorithm::ChaCha, &SEED),
    )
}

fn sample<S: Strategy>(runner: &mut TestRunner, strategy: &S) -> S::Value {
    strategy.new_tree(runner).unwrap().current()
}

/// `PER_BRANCH` random cases of every branch, then the edge cases.
fn decision_cases() -> Vec<Case> {
    let mut runner = runner();
    let strategy = (portfolio(), settings());
    let mut by_branch: [Vec<Case>; BRANCHES.len()] = Default::default();
    for _ in 0..100_000 {
        if by_branch.iter().all(|cases| cases.len() == PER_BRANCH) {
            break;
        }
        let (p, s) = sample(&mut runner, &strategy);
        let Some(index) = branch(&p, decide(&p, &s).unwrap(), &s) else {
            continue;
        };
        let cases = &mut by_branch[index];
        if cases.len() < PER_BRANCH {
            let name = format!("{} {}", BRANCHES[index], cases.len() + 1);
            cases.push(Case {
                name,
                portfolio: raw(&p),
                settings: s,
            });
        }
    }
    assert!(by_branch.iter().all(|cases| cases.len() == PER_BRANCH));
    by_branch
        .into_iter()
        .flatten()
        .chain(edge_cases())
        .collect()
}

/// Cents to micro-dollars.
fn c(cents: i64) -> i64 {
    cents * 10_000
}

/// The settings of the scenario tests.
fn base_settings() -> Settings {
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
        return_threshold: Usd::from_micros(c(500_00)),
        max_slippage: Bps::new(50),
        deleverage_order: DeleverageOrder::TradingFirst,
    }
}

/// Settings each of which fails validation in its own way.
fn invalid_settings() -> [(&'static str, Settings); 5] {
    let base = base_settings();
    let (t, l) = (base.trading, base.lending);
    let trading = |trading| Settings { trading, ..base };
    let lending = |lending| Settings { lending, ..base };
    [
        (
            "trading target at the minimum",
            trading(TradingBand { target: t.min, ..t }),
        ),
        (
            "lending trigger at 100%",
            lending(LendingBand {
                trigger: Bps::ONE,
                ..l
            }),
        ),
        (
            "no borrow cap",
            lending(LendingBand {
                borrow_cap_ltv: Bps::ZERO,
                ..l
            }),
        ),
        (
            "slippage above the ceiling",
            Settings {
                max_slippage: Bps::new(1_001),
                ..base
            },
        ),
        (
            "negative return threshold",
            Settings {
                return_threshold: Usd::from_micros(-1),
                ..base
            },
        ),
    ]
}

/// The scenario where everything is inside its band: the base for edge cases.
fn healthy() -> [i64; 9] {
    [
        10_000_00, 4_000_00, 6_700_00, 8_000_00, 400_00, 250_00, 500_00, 5_000_00, 0,
    ]
    .map(c)
}

fn edge_cases() -> Vec<Case> {
    let case = |name: &str, portfolio: [i64; 9], settings: Settings| Case {
        name: name.to_owned(),
        portfolio,
        settings,
    };
    let base = base_settings();
    let mut cases = vec![
        case("healthy", healthy(), base),
        case(
            "bad debt has no remedy",
            [0, c(100_00), 0, 0, 0, 0, 0, 0, 0],
            base,
        ),
        case("negative debt", [0, -1, 0, 0, 0, 0, 0, 0, 0], base),
        case("negative maintenance", [0, 0, 0, 0, 0, -1, 0, 0, 0], base),
        case(
            "negative equity is an input like any other",
            [0, 0, 0, 0, c(-50_00), c(250_00), c(500_00), c(5_000_00), 0],
            base,
        ),
        case(
            "requirement too large to represent",
            [0, 0, 0, 0, 0, i64::MAX, 0, 0, 0],
            base,
        ),
        case("largest values", [i64::MAX; 9], base),
    ];
    cases.extend(invalid_settings().map(|(name, settings)| case(name, healthy(), settings)));
    cases
}

// Vectors -------------------------------------------------------------------------

fn decide_vector(case: &Case) -> Value {
    let result = build(case.portfolio).and_then(|p| decide(&p, &case.settings));
    json!({
        "case": case.name,
        "portfolio": portfolio_json(case.portfolio),
        "settings": settings_json(&case.settings),
        "result": result_json(result, action_json),
    })
}

fn simulate_vector(name: &str, portfolio: [i64; 9], action: Action, s: &Settings) -> Value {
    let result = build(portfolio).and_then(|p| simulate(&p, action, s));
    json!({
        "case": name,
        "portfolio": portfolio_json(portfolio),
        "action": action_json(action),
        "settings": settings_json(s),
        "result": result_json(result, |after| portfolio_json(raw(&after))),
    })
}

/// The decided action of every case, then every kind of action on a few
/// portfolios, including actions the rule would never choose.
fn simulate_vectors(cases: &[Case]) -> Vec<Value> {
    let decided = cases.iter().filter_map(|case| {
        let action = build(case.portfolio)
            .and_then(|p| decide(&p, &case.settings))
            .ok()?;
        Some(simulate_vector(
            &case.name,
            case.portfolio,
            action,
            &case.settings,
        ))
    });
    let base = base_settings();
    let any_kind = cases.iter().step_by(PER_BRANCH).take(3).flat_map(|case| {
        every_kind(case.portfolio).map(|(kind, action)| {
            let name = format!("{}: {kind}", case.name);
            simulate_vector(&name, case.portfolio, action, &base)
        })
    });
    let invalid = invalid_actions()
        .map(|(name, portfolio, action)| simulate_vector(name, portfolio, action, &base));
    decided.chain(any_kind).chain(invalid).collect()
}

/// One action of each kind, sized to the portfolio.
fn every_kind(portfolio: [i64; 9]) -> [(&'static str, Action); 7] {
    let [collateral, debt, ..] = portfolio.map(Usd::from_micros);
    let tenth = Usd::from_micros(collateral.micros() / 10);
    let half = Usd::from_micros(debt.micros() / 2);
    [
        ("none", Action::None),
        (
            "top up $1",
            Action::TopUpTrading {
                amount: Usd::from_micros(c(1_00)),
            },
        ),
        ("repay half the debt", Action::RepayLending { amount: half }),
        ("return all the debt", Action::ReturnExcess { amount: debt }),
        (
            "close a quarter",
            Action::ReduceTrading {
                fraction: Bps::new(2_500),
            },
        ),
        ("sell a tenth", Action::ReduceLending { collateral: tenth }),
        ("no remedy", Action::NoRemedy),
    ]
}

/// Actions that cannot be applied, and a portfolio that cannot be built.
fn invalid_actions() -> [(&'static str, [i64; 9], Action); 7] {
    let usd = Usd::from_micros;
    let cut = |bps| Action::ReduceTrading {
        fraction: Bps::new(bps),
    };
    [
        (
            "repay more than the debt",
            healthy(),
            Action::RepayLending {
                amount: usd(c(4_000_01)),
            },
        ),
        ("close more than everything", healthy(), cut(10_001)),
        ("close the largest fraction", healthy(), cut(u32::MAX)),
        (
            "negative top up",
            healthy(),
            Action::TopUpTrading { amount: usd(-1) },
        ),
        (
            "top up past the largest value",
            healthy(),
            Action::TopUpTrading {
                amount: usd(i64::MAX),
            },
        ),
        (
            "sell from no collateral",
            [0; 9],
            Action::ReduceLending { collateral: usd(0) },
        ),
        ("negative debt", [0, -1, 0, 0, 0, 0, 0, 0, 0], Action::None),
    ]
}

fn validate_vectors() -> Vec<Value> {
    let mut runner = runner();
    let vector = |name: &str, s: Settings| {
        json!({
            "case": name,
            "settings": settings_json(&s),
            "result": s.validate().err().map(settings_error_name),
        })
    };
    let mut vectors = vec![vector("scenario settings", base_settings())];
    vectors.extend(invalid_settings().map(|(name, s)| vector(name, s)));
    for n in 1..=4 {
        let s = sample(&mut runner, &settings());
        vectors.push(vector(&format!("random valid {n}"), s));
    }
    let values = (proptest::array::uniform7(any::<u32>()), any::<i64>());
    for n in 1..=6 {
        let ([min, target, max, lending_target, trigger, cap, slippage], threshold) =
            sample(&mut runner, &values);
        let s = Settings {
            mode: Mode::WarnOnly,
            trading: TradingBand {
                min: Bps::new(min),
                target: Bps::new(target),
                max: Bps::new(max),
            },
            lending: LendingBand {
                target: Bps::new(lending_target),
                trigger: Bps::new(trigger),
                borrow_cap_ltv: Bps::new(cap),
            },
            return_threshold: Usd::from_micros(threshold),
            max_slippage: Bps::new(slippage),
            deleverage_order: DeleverageOrder::LendingFirst,
        };
        vectors.push(vector(&format!("random values {n}"), s));
    }
    vectors
}

/// Every setting moved each way from the base, then reverse and combined moves.
fn risk_vectors() -> Vec<Value> {
    let base = base_settings();
    let bps = Bps::new;
    let trading = |min, target, max| Settings {
        trading: TradingBand {
            min: bps(min),
            target: bps(target),
            max: bps(max),
        },
        ..base
    };
    let lending = |target, trigger, borrow_cap_ltv| Settings {
        lending: LendingBand {
            target: bps(target),
            trigger: bps(trigger),
            borrow_cap_ltv: bps(borrow_cap_ltv),
        },
        ..base
    };
    let other = |mode, cents, slippage, deleverage_order| Settings {
        mode,
        return_threshold: Usd::from_micros(c(cents)),
        max_slippage: bps(slippage),
        deleverage_order,
        ..base
    };
    let (protect, warn_only, off) = (Mode::Protect, Mode::WarnOnly, Mode::Off);
    let (trading_first, lending_first) =
        (DeleverageOrder::TradingFirst, DeleverageOrder::LendingFirst);
    let safer = Settings {
        lending: lending(6_000, 8_000, 5_000).lending,
        ..trading(14_000, 16_000, 20_000)
    };
    let nudged = Settings {
        lending: lending(7_000, 8_499, 5_000).lending,
        ..trading(13_000, 15_000, 20_001)
    };
    let warned = other(warn_only, 500_00, 50, trading_first);
    let reordered = other(protect, 500_00, 50, lending_first);
    [
        ("unchanged", base, base),
        ("mode down to warn only", base, warned),
        ("mode off", base, other(off, 500_00, 50, trading_first)),
        ("trading min down", base, trading(12_000, 15_000, 20_000)),
        ("trading min up", base, trading(14_000, 15_000, 20_000)),
        ("trading target down", base, trading(13_000, 14_000, 20_000)),
        ("trading target up", base, trading(13_000, 16_000, 20_000)),
        ("trading max down", base, trading(13_000, 15_000, 19_000)),
        ("trading max up", base, trading(13_000, 15_000, 25_000)),
        ("lending target up", base, lending(7_500, 8_500, 5_000)),
        ("lending target down", base, lending(6_000, 8_500, 5_000)),
        ("lending trigger up", base, lending(7_000, 9_000, 5_000)),
        ("lending trigger down", base, lending(7_000, 8_000, 5_000)),
        ("borrow cap up", base, lending(7_000, 8_500, 6_000)),
        ("borrow cap down", base, lending(7_000, 8_500, 4_000)),
        (
            "return threshold down",
            base,
            other(protect, 100_00, 50, trading_first),
        ),
        (
            "return threshold up",
            base,
            other(protect, 1_000_00, 50, trading_first),
        ),
        (
            "slippage up",
            base,
            other(protect, 500_00, 100, trading_first),
        ),
        (
            "slippage down",
            base,
            other(protect, 500_00, 10, trading_first),
        ),
        ("lending first", base, reordered),
        ("safer in every respect", base, safer),
        ("mode up to protect", warned, base),
        ("trading first", reordered, base),
        ("one basis point safer", base, nudged),
    ]
    .iter()
    .map(|(name, current, next)| {
        json!({
            "case": name,
            "current": settings_json(current),
            "next": settings_json(next),
            "result": current.is_risk_increase_to(next),
        })
    })
    .collect()
}

// Encoding ------------------------------------------------------------------------

fn raw(p: &Portfolio) -> [i64; 9] {
    let (l, t) = (&p.lending, &p.trading);
    [
        l.collateral(),
        l.debt(),
        l.allowed_debt(),
        l.liquidation_debt(),
        t.equity(),
        t.maintenance(),
        t.initial(),
        t.notional(),
        t.withdrawable(),
    ]
    .map(Usd::micros)
}

fn build(raw: [i64; 9]) -> Result<Portfolio, MathError> {
    let [
        collateral,
        debt,
        allowed,
        liquidation,
        equity,
        maintenance,
        initial,
        notional,
        withdrawable,
    ] = raw.map(Usd::from_micros);
    Ok(Portfolio {
        lending: LendingHealth::new(collateral, debt, allowed, liquidation)?,
        trading: TradingHealth::new(equity, maintenance, initial, notional, withdrawable)?,
    })
}

fn money(micros: i64) -> Value {
    Value::String(micros.to_string())
}

fn portfolio_json(raw: [i64; 9]) -> Value {
    let [
        collateral,
        debt,
        allowed,
        liquidation,
        equity,
        maintenance,
        initial,
        notional,
        withdrawable,
    ] = raw.map(money);
    json!({
        "lending": {
            "collateral": collateral,
            "debt": debt,
            "allowedDebt": allowed,
            "liquidationDebt": liquidation,
        },
        "trading": {
            "equity": equity,
            "maintenance": maintenance,
            "initial": initial,
            "notional": notional,
            "withdrawable": withdrawable,
        },
    })
}

fn settings_json(s: &Settings) -> Value {
    json!({
        "mode": match s.mode {
            Mode::Off => "off",
            Mode::WarnOnly => "warnOnly",
            Mode::Protect => "protect",
        },
        "trading": {
            "min": s.trading.min.get(),
            "target": s.trading.target.get(),
            "max": s.trading.max.get(),
        },
        "lending": {
            "target": s.lending.target.get(),
            "trigger": s.lending.trigger.get(),
            "borrowCapLtv": s.lending.borrow_cap_ltv.get(),
        },
        "returnThreshold": money(s.return_threshold.micros()),
        "maxSlippage": s.max_slippage.get(),
        "deleverageOrder": match s.deleverage_order {
            DeleverageOrder::TradingFirst => "tradingFirst",
            DeleverageOrder::LendingFirst => "lendingFirst",
        },
    })
}

fn action_json(action: Action) -> Value {
    match action {
        Action::None => json!({ "kind": "none" }),
        Action::TopUpTrading { amount } => {
            json!({ "kind": "topUpTrading", "amount": money(amount.micros()) })
        }
        Action::RepayLending { amount } => {
            json!({ "kind": "repayLending", "amount": money(amount.micros()) })
        }
        Action::ReturnExcess { amount } => {
            json!({ "kind": "returnExcess", "amount": money(amount.micros()) })
        }
        Action::ReduceTrading { fraction } => {
            json!({ "kind": "reduceTrading", "fraction": fraction.get() })
        }
        Action::ReduceLending { collateral } => {
            json!({ "kind": "reduceLending", "collateral": money(collateral.micros()) })
        }
        Action::NoRemedy => json!({ "kind": "noRemedy" }),
    }
}

fn settings_error_name(error: SettingsError) -> &'static str {
    match error {
        SettingsError::TradingBand => "tradingBand",
        SettingsError::LendingBand => "lendingBand",
        SettingsError::BorrowCap => "borrowCap",
        SettingsError::Slippage => "slippage",
        SettingsError::ReturnThreshold => "returnThreshold",
    }
}

fn result_json<T>(result: Result<T, MathError>, ok: impl FnOnce(T) -> Value) -> Value {
    let error = match result {
        Ok(value) => return json!({ "ok": ok(value) }),
        Err(MathError::Overflow) => json!({ "code": "overflow" }),
        Err(MathError::InvalidDivisor) => json!({ "code": "invalidDivisor" }),
        Err(MathError::NegativeValue) => json!({ "code": "negativeValue" }),
        Err(MathError::InvalidSettings(e)) => {
            json!({ "code": "invalidSettings", "settingsError": settings_error_name(e) })
        }
    };
    json!({ "error": error })
}
