//! Model checking with Kani (ADR 0016).
//!
//! A harness proves its property for every input it takes, not for samples: Kani turns
//! the code into a formula, and a SAT solver shows that no input fails an assertion,
//! overflows an operation or reaches a panic. Most harnesses take every value of their
//! inputs' types. Where 128-bit multiplication and division make that intractable, a
//! harness takes small values and says why they are enough, and the harnesses of the
//! decision rule replace the reductions by their contracts. What no harness proves is
//! listed in the ADR.
//!
//! `make kani` runs them all; `make kani KANI_ARGS="--exact --harness proofs::<name>"` runs
//! one. The workspace's `[workspace.metadata.kani]` turns on the stubbing they need.
//! The time beside each is its verification time alone on a shared 4-CPU machine.

use core::sync::atomic::{AtomicU8, Ordering};

use crate::MathError;
use crate::decide::{Action, decide};
use crate::error::SettingsError;
use crate::health::{LendingHealth, Portfolio, TradingHealth};
use crate::settings::{DeleverageOrder, LendingBand, MAX_SLIPPAGE, Mode, Settings, TradingBand};
use crate::simulate::simulate;
use crate::units::{BPS_ONE, BPS_ONE_I, Bps, Divisor, Rounding, Usd, div_round, mul_bps};

// Inputs.

/// Any amount, of either sign.
fn any_usd() -> Usd {
    Usd::from_micros(kani::any())
}

/// Any amount a venue can hold or owe: zero or more.
fn any_held() -> Usd {
    Usd::from_micros(kani::any_where(|v: &i64| *v >= 0))
}

/// Any fraction, far above 100% too.
fn any_bps() -> Bps {
    Bps::new(kani::any())
}

/// Any share from 0 to 100%.
fn any_share() -> Bps {
    Bps::new(kani::any_where(|f: &u32| *f <= BPS_ONE))
}

/// Either rounding direction.
fn any_rounding() -> Rounding {
    if kani::any() {
        Rounding::Down
    } else {
        Rounding::Up
    }
}

/// Any settings, valid or not.
fn any_settings() -> Settings {
    Settings {
        mode: match kani::any::<u8>() % 3 {
            0 => Mode::Off,
            1 => Mode::WarnOnly,
            _ => Mode::Protect,
        },
        trading: TradingBand {
            min: any_bps(),
            target: any_bps(),
            max: any_bps(),
        },
        lending: LendingBand {
            target: any_bps(),
            trigger: any_bps(),
            borrow_cap_ltv: any_bps(),
        },
        return_threshold: any_usd(),
        max_slippage: any_bps(),
        deleverage_order: if kani::any() {
            DeleverageOrder::TradingFirst
        } else {
            DeleverageOrder::LendingFirst
        },
    }
}

/// A lending position from values the constructor must accept.
fn lending(collateral: Usd, debt: Usd, allowed: Usd, liquidation: Usd) -> LendingHealth {
    match LendingHealth::new(collateral, debt, allowed, liquidation) {
        Ok(l) => l,
        Err(_) => unreachable!("non-negative values are accepted"),
    }
}

/// A trading account from values the constructor must accept.
fn trading(
    equity: Usd,
    maintenance: Usd,
    initial: Usd,
    notional: Usd,
    withdrawable: Usd,
) -> TradingHealth {
    match TradingHealth::new(equity, maintenance, initial, notional, withdrawable) {
        Ok(t) => t,
        Err(_) => unreachable!("any equity and non-negative values are accepted"),
    }
}

/// Any lending position.
fn any_lending() -> LendingHealth {
    lending(any_held(), any_held(), any_held(), any_held())
}

/// Any trading account.
fn any_trading() -> TradingHealth {
    trading(any_usd(), any_held(), any_held(), any_held(), any_held())
}

/// Any portfolio.
fn any_portfolio() -> Portfolio {
    Portfolio {
        lending: any_lending(),
        trading: any_trading(),
    }
}

/// An amount of 16 bits: 0 to 65 535 micro-dollars.
fn small_held() -> Usd {
    Usd::from_micros(i64::from(kani::any::<u16>()))
}

/// An amount of 16 bits with a sign: −32 768 to 32 767 micro-dollars.
fn small_usd() -> Usd {
    Usd::from_micros(i64::from(kani::any::<i16>()))
}

/// A fraction of 16 bits, up to 655.35%: every lending ratio and slippage that valid
/// settings allow, and trading bands up to 655%.
fn small_bps() -> Bps {
    Bps::new(u32::from(kani::any::<u16>()))
}

/// `v` as an amount if it is one, else `Overflow`: the reference for exact results.
fn exact(v: i128) -> Result<Usd, MathError> {
    if i128::from(i64::MIN) <= v && v <= i128::from(i64::MAX) {
        // In the range of i64, checked above.
        Ok(Usd::from_micros(v as i64))
    } else {
        Err(MathError::Overflow)
    }
}

// Units.

/// `Usd::checked_add` and `checked_sub` return the exact sum and difference whenever it
/// is an amount, and `Overflow` exactly when it is not.
///
/// Every pair of amounts. Proven in 0.5 s.
#[kani::proof]
fn sums_are_exact() {
    let (a, b): (i64, i64) = (kani::any(), kani::any());
    let (x, y) = (Usd::from_micros(a), Usd::from_micros(b));
    assert_eq!(x.checked_add(y), exact(i128::from(a) + i128::from(b)));
    assert_eq!(x.checked_sub(y), exact(i128::from(a) - i128::from(b)));
}

/// The conversions keep every value that fits and do what their comments say with the
/// rest: `Usd::from_wide` refuses it, `Usd::saturating_from_wide` takes the nearest
/// amount, `Bps::share` accepts exactly 0 to 100%, `Divisor::new` exactly the positive
/// values. The sign helpers agree with the sign.
///
/// Every `i128` and every amount. Proven in 0.7 s.
#[kani::proof]
fn conversions_are_exact() {
    let v: i128 = kani::any();
    assert_eq!(Usd::from_wide(v), exact(v));
    let nearest = Usd::saturating_from_wide(v).micros();
    match exact(v) {
        Ok(x) => assert_eq!(nearest, x.micros()),
        Err(_) => assert_eq!(nearest, if v > 0 { i64::MAX } else { i64::MIN }),
    }
    match Bps::share(v) {
        Some(share) => assert!(0 <= v && v <= BPS_ONE_I && share.wide() == v),
        None => assert!(v < 0 || v > BPS_ONE_I),
    }
    assert_eq!(Divisor::new(v).is_some(), v > 0);

    let a: i64 = kani::any();
    let x = Usd::from_micros(a);
    assert!(x.micros() == a && x.wide() == i128::from(a));
    assert!(x.is_negative() == (a < 0) && x.is_positive() == (a > 0));
    assert_eq!(x.positive_part().micros(), a.max(0));
    match x.ensure_non_negative() {
        Ok(y) => assert!(a >= 0 && y == x),
        Err(e) => assert!(a < 0 && e == MathError::NegativeValue),
    }
}

/// `Usd::times`, an amount times a fraction, stays below 2^95 in magnitude: the bound
/// the comments on the crate's unchecked arithmetic build on.
///
/// Every amount and every `u32` fraction. Proven in 0.1 s.
#[kani::proof]
fn products_fit_in_95_bits() {
    let product = any_usd().times(any_bps());
    assert!(product.unsigned_abs() < 1 << 95);
}

/// `div_round` never panics: rounding up never overflows, as its comment argues.
///
/// Every `i128` dividend, every positive divisor, both roundings. Proven in 0.7 s.
#[kani::proof]
fn division_never_panics() {
    let (n, d): (i128, i128) = (kani::any(), kani::any());
    kani::assume(d > 0);
    let Some(divisor) = Divisor::new(d) else {
        unreachable!("a positive divisor is accepted")
    };
    let _ = div_round(n, divisor, any_rounding());
}

/// `div_round` lies between zero and the dividend, whichever the rounding: what the
/// callers' bounds on a quotient start from.
///
/// Every `i128` dividend, every positive divisor, both roundings. Proven in 74 s.
#[kani::proof]
fn division_stays_within_the_dividend() {
    let (n, d): (i128, i128) = (kani::any(), kani::any());
    let Some(divisor) = Divisor::new(d) else {
        return;
    };
    let q = div_round(n, divisor, any_rounding());
    if n >= 0 {
        assert!(0 <= q && q <= n);
    } else {
        assert!(n <= q && q <= 0);
    }
}

/// `div_round` returns exactly the rounded quotient: `q·d ≤ n < (q + 1)·d` rounding
/// down, `(q − 1)·d < n ≤ q·d` rounding up.
///
/// Dividends of 8 bits with a sign and divisors from 1 to 16. They reach every sign,
/// every remainder against its divisor and both directions, and `div_round` has no
/// branch on magnitude. The bound is the solver's: relating a quotient to its dividend
/// grows exponentially with the width of the operands (with the divisor 10 000, a 32-bit
/// dividend took 12 s and a 64-bit one over a minute; with any 8-bit divisor, a 16-bit
/// dividend over four minutes). At full width the result rests on `i128::div_euclid` and
/// `rem_euclid`, which the standard library defines exactly. Proven in 3.8 s.
#[kani::proof]
fn division_is_exactly_rounded() {
    let n = i128::from(kani::any::<i8>());
    let d = i128::from(kani::any_where(|d: &u8| *d <= 16));
    let Some(divisor) = Divisor::new(d) else {
        return;
    };
    let rounding = any_rounding();
    let q = div_round(n, divisor, rounding);
    match rounding {
        Rounding::Down => assert!(q * d <= n && n < q * d + d),
        Rounding::Up => assert!(q * d - d < n && n <= q * d),
    }
}

/// `mul_bps` returns exactly the rounded product: `r·10 000 ≤ value × fraction <
/// (r + 1)·10 000` rounding down, and the mirror rounding up.
///
/// Amounts of 8 bits with a sign and fractions of 16 bits: products up to 2^23 in
/// magnitude, which reach every remainder modulo 10 000 with either sign. Bounded for
/// the reason given at [`division_is_exactly_rounded`] (amounts of 16 bits took over
/// four minutes); whether the product fits, the next two harnesses check for every input.
/// Proven in 11 s.
#[kani::proof]
fn mul_bps_is_exactly_rounded() {
    let (value, bps) = (kani::any::<i8>(), kani::any::<u16>());
    let rounding = any_rounding();
    let product = i128::from(value) * i128::from(bps);
    let Ok(r) = mul_bps(
        Usd::from_micros(value.into()),
        Bps::new(bps.into()),
        rounding,
    ) else {
        unreachable!("a small product is an amount")
    };
    let r = r.wide() * BPS_ONE_I;
    match rounding {
        Rounding::Down => assert!(r <= product && product < r + BPS_ONE_I),
        Rounding::Up => assert!(r - BPS_ONE_I < product && product <= r),
    }
}

/// `mul_bps` rounding down fails exactly when the rounded product is not an amount: it
/// returns an error if and only if `value × fraction / 10 000`, rounded down, is outside
/// the range of `Usd`. It never panics.
///
/// Every amount and every `u32` fraction. Each rounding has its own harness: with the
/// rounding left to the solver, the same check took 130 s, and 548 s with one more
/// assertion that always holds. Proven in 14 s.
#[kani::proof]
fn mul_bps_rounding_down_fails_exactly_out_of_range() {
    mul_bps_fails_exactly_out_of_range(Rounding::Down);
}

/// The same as [`mul_bps_rounding_down_fails_exactly_out_of_range`], rounding up.
///
/// Every amount and every `u32` fraction. Proven in 17 s.
#[kani::proof]
fn mul_bps_rounding_up_fails_exactly_out_of_range() {
    mul_bps_fails_exactly_out_of_range(Rounding::Up);
}

/// Asserts that `mul_bps` returns an error exactly when `value × fraction / 10 000`,
/// rounded as asked, is outside the range of `Usd`, for any amount and `u32` fraction.
fn mul_bps_fails_exactly_out_of_range(rounding: Rounding) {
    let (value, bps): (i64, u32) = (kani::any(), kani::any());
    let product = i128::from(value) * i128::from(bps);
    let (min, max) = (
        i128::from(i64::MIN) * BPS_ONE_I,
        i128::from(i64::MAX) * BPS_ONE_I,
    );
    // The products whose rounded quotient lies in [i64::MIN, i64::MAX].
    let fits = match rounding {
        Rounding::Down => min <= product && product <= max + (BPS_ONE_I - 1),
        Rounding::Up => min - (BPS_ONE_I - 1) <= product && product <= max,
    };
    let result = mul_bps(Usd::from_micros(value), Bps::new(bps), rounding);
    assert_eq!(result.is_ok(), fits);
}

// Venue health.

/// The constructors accept exactly what a venue can report: `LendingHealth::new` four
/// amounts of zero or more, `TradingHealth::new` any equity and four such amounts.
/// Anything else is `NegativeValue`, and the getters return what went in.
///
/// Every amount in every place. Proven in 0.4 s.
#[kani::proof]
fn health_refuses_exactly_negative_values() {
    let [a, b, c, d] = [any_usd(), any_usd(), any_usd(), any_usd()];
    let held = !(a.is_negative() || b.is_negative() || c.is_negative() || d.is_negative());
    match LendingHealth::new(a, b, c, d) {
        Ok(l) => {
            assert!(held);
            assert!(l.collateral() == a && l.debt() == b);
            assert!(l.allowed_debt() == c && l.liquidation_debt() == d);
        }
        Err(e) => assert!(!held && e == MathError::NegativeValue),
    }
    let equity = any_usd();
    match TradingHealth::new(equity, a, b, c, d) {
        Ok(t) => {
            assert!(held);
            assert!(t.equity() == equity && t.maintenance() == a && t.initial() == b);
            assert!(t.notional() == c && t.withdrawable() == d);
        }
        Err(e) => assert!(!held && e == MathError::NegativeValue),
    }
}

/// The lending venue's measures never panic and stay within the position:
/// `excess_debt_over` is between zero and the debt, `borrow_capacity` between zero and
/// the allowed debt.
///
/// Every lending position and every pair of fractions. Proven in 7.9 s.
#[kani::proof]
fn lending_measures_stay_within_the_position() {
    let l = any_lending();
    let (ratio, cap) = (any_bps(), any_bps());
    let _ = (l.is_above(ratio), l.is_above_cap(cap));
    let excess = l.excess_debt_over(ratio);
    assert!(!excess.is_negative() && excess <= l.debt());
    let room = l.borrow_capacity(cap, ratio);
    assert!(!room.is_negative() && room <= l.allowed_debt());
}

/// The trading venue's measures never panic and stay within the account:
/// `after_withdrawal` takes exactly the amount from the equity and from what can be
/// withdrawn, floored at zero, and fails only on a negative amount or an equity left
/// below the range of `Usd`; `shortfall_to` is zero or more, or `Overflow`;
/// `free_above` is between zero and what the venue lets withdraw; `locked` is zero or
/// more.
///
/// Every trading account, every fraction and every amount. Proven in 5.2 s.
#[kani::proof]
fn trading_measures_stay_within_the_account() {
    let t = any_trading();
    let ratio = any_bps();
    let _ = (t.is_below(ratio), t.is_above(ratio));
    let amount = any_usd();
    match t.after_withdrawal(amount) {
        Ok(after) => {
            let left = t.equity().wide() - amount.wide();
            let can = (t.withdrawable().wide() - amount.wide()).max(0);
            assert!(!amount.is_negative());
            assert!(after.equity().wide() == left && after.withdrawable().wide() == can);
            assert!(after.maintenance() == t.maintenance() && after.initial() == t.initial());
            assert!(after.notional() == t.notional());
        }
        Err(MathError::NegativeValue) => assert!(amount.is_negative()),
        Err(e) => {
            assert!(e == MathError::Overflow && !amount.is_negative());
            assert!(t.equity().wide() - amount.wide() < i128::from(i64::MIN));
        }
    }
    match t.shortfall_to(ratio) {
        Ok(short) => assert!(!short.is_negative()),
        Err(e) => assert_eq!(e, MathError::Overflow),
    }
    let free = t.free_above(ratio);
    assert!(!free.is_negative() && free <= t.withdrawable());
    assert!(!t.locked().is_negative());
}

/// `reduction_to_ratio` never panics and answers a share from 0 to 100%, or none: the
/// contract the harnesses of `decide` assume of it.
///
/// Every trading account, every ratio and every slippage. Proven in 16 s.
#[kani::proof]
fn reduction_to_ratio_is_a_share() {
    let t = any_trading();
    if let Some(fraction) = t.reduction_to_ratio(any_bps(), any_bps()) {
        assert!(fraction <= Bps::ONE);
    }
}

/// `reduction_to_free` never panics and answers a share from 0 to 100%, or none: the
/// contract the harnesses of `decide` assume of it.
///
/// Every trading account, every ratio, every amount to free and every slippage. Proven in 94 s.
#[kani::proof]
fn reduction_to_free_is_a_share() {
    let t = any_trading();
    if let Some(fraction) = t.reduction_to_free(any_bps(), any_usd(), any_bps()) {
        assert!(fraction <= Bps::ONE);
    }
}

// What follows rests on exact rounding, so its inputs are small, for the reason given at
// `division_is_exactly_rounded`: 16-bit amounts and fractions reach every branch, sign
// and remainder; larger values add only overflow, which the harnesses above rule out.

/// `excess_debt_over` is the least repayment that brings the position to the ratio:
/// after repaying it the debt is not above the ratio, and had one micro-dollar less been
/// repaid, it would be.
///
/// Amounts and fractions of 16 bits. Proven in 26 s.
#[kani::proof]
fn excess_debt_is_the_least_repayment() {
    let l = lending(small_held(), small_held(), small_held(), small_held());
    let ratio = small_bps();
    let excess = l.excess_debt_over(ratio).micros();
    let with_debt = |debt: i64| {
        lending(
            l.collateral(),
            Usd::from_micros(debt),
            l.allowed_debt(),
            l.liquidation_debt(),
        )
    };
    let left = l.debt().micros() - excess;
    assert!(!with_debt(left).is_above(ratio));
    if excess > 0 {
        assert!(with_debt(left + 1).is_above(ratio));
    }
}

/// `borrow_capacity` is the most that can be borrowed: borrowing all of it keeps the debt
/// within the allowed debt, the cap and the trigger, and one micro-dollar more breaks one
/// of them.
///
/// Amounts and fractions of 16 bits. Proven in 148 s.
#[kani::proof]
fn borrow_capacity_is_the_most_room() {
    let l = lending(small_held(), small_held(), small_held(), small_held());
    let (cap, trigger) = (small_bps(), small_bps());
    let room = l.borrow_capacity(cap, trigger).micros();
    let with_debt = |debt: i64| {
        lending(
            l.collateral(),
            Usd::from_micros(debt),
            l.allowed_debt(),
            l.liquidation_debt(),
        )
    };
    let after = l.debt().micros() + room;
    if room > 0 {
        let borrowed = with_debt(after);
        assert!(borrowed.debt() <= l.allowed_debt());
        assert!(!borrowed.is_above_cap(cap) && !borrowed.is_above(trigger));
    }
    let more = with_debt(after + 1);
    assert!(more.debt() > l.allowed_debt() || more.is_above_cap(cap) || more.is_above(trigger));
}

/// `shortfall_to` is the least deposit that lifts the account to the ratio: after
/// depositing it the account is not below the ratio, and with requirements open one
/// micro-dollar less leaves it below. (Without requirements no account is below any
/// ratio, so there is no least deposit; `decide` asks for a shortfall only below the
/// minimum, where requirements are open.)
///
/// Amounts and fractions of 16 bits. Proven in 102 s.
#[kani::proof]
fn shortfall_is_the_least_deposit() {
    let t = trading(
        small_usd(),
        small_held(),
        small_held(),
        small_held(),
        small_held(),
    );
    let ratio = small_bps();
    let Ok(short) = t.shortfall_to(ratio) else {
        unreachable!("a small shortfall is an amount")
    };
    let with_equity = |equity: i64| {
        trading(
            Usd::from_micros(equity),
            t.maintenance(),
            t.initial(),
            t.notional(),
            t.withdrawable(),
        )
    };
    let reached = t.equity().micros() + short.micros();
    assert!(!with_equity(reached).is_below(ratio));
    if short.is_positive() && t.maintenance().is_positive() {
        assert!(with_equity(reached - 1).is_below(ratio));
    }
}

/// `free_above` is the most that can leave without dropping below the ratio: an account
/// not below the ratio is still not below after withdrawing it, and with requirements
/// open one micro-dollar more, where the venue would let it, drops the account below.
///
/// Amounts and fractions of 16 bits. Proven in 76 s.
#[kani::proof]
fn free_above_is_the_most_withdrawal() {
    let t = trading(
        small_usd(),
        small_held(),
        small_held(),
        small_held(),
        small_held(),
    );
    let ratio = small_bps();
    let free = t.free_above(ratio);
    let Ok(after) = t.after_withdrawal(free) else {
        unreachable!("what is free can leave")
    };
    if !t.is_below(ratio) {
        assert!(!after.is_below(ratio));
    }
    if free < t.withdrawable() && t.maintenance().is_positive() {
        let one_more = Usd::from_micros(free.micros() + 1);
        let Ok(more) = t.after_withdrawal(one_more) else {
            unreachable!("a small amount can leave")
        };
        assert!(more.is_below(ratio));
    }
}

// Settings.

/// `Settings::validate` accepts exactly the settings whose bands are ordered and in
/// range: 100% < trading minimum < target < maximum; 0 < lending target < trigger < 100%;
/// 0 < borrow cap < 100%; slippage at most `MAX_SLIPPAGE`; a return threshold of zero or
/// more. Otherwise it names the first rule broken, in that order.
///
/// Every settings value. Proven in 0.4 s.
#[kani::proof]
fn validate_accepts_exactly_ordered_bands() {
    let s = any_settings();
    let (t, l) = (s.trading, s.lending);
    let expected = if !(BPS_ONE < t.min.get()
        && t.min.get() < t.target.get()
        && t.target.get() < t.max.get())
    {
        Err(SettingsError::TradingBand)
    } else if !(0 < l.target.get() && l.target.get() < l.trigger.get() && l.trigger.get() < BPS_ONE)
    {
        Err(SettingsError::LendingBand)
    } else if !(0 < l.borrow_cap_ltv.get() && l.borrow_cap_ltv.get() < BPS_ONE) {
        Err(SettingsError::BorrowCap)
    } else if s.max_slippage.get() > MAX_SLIPPAGE.get() {
        Err(SettingsError::Slippage)
    } else if s.return_threshold.micros() < 0 {
        Err(SettingsError::ReturnThreshold)
    } else {
        Ok(())
    };
    assert_eq!(s.validate(), expected);
}

/// The timelock cannot be walked around: keeping settings is not a risk increase, and two
/// changes that each add no risk add none together, so no chain of changes that apply at
/// once reaches settings that would have waited for the timelock.
///
/// Every three settings values. Proven in 0.9 s.
#[kani::proof]
fn changes_without_risk_compose() {
    let (a, b, c) = (any_settings(), any_settings(), any_settings());
    assert!(!a.is_risk_increase_to(&a));
    if !a.is_risk_increase_to(&b) && !b.is_risk_increase_to(&c) {
        assert!(!a.is_risk_increase_to(&c));
    }
}

// The rule and its model.

/// `simulate` never panics: any action, even one `decide` would never choose, applied to
/// any portfolio under any settings, gives a portfolio or an error.
///
/// Every portfolio, every action with any amount or fraction, every settings value. Proven in 88 s.
#[kani::proof]
fn simulate_never_panics() {
    let action = match kani::any::<u8>() % 7 {
        0 => Action::None,
        1 => Action::TopUpTrading { amount: any_usd() },
        2 => Action::RepayLending { amount: any_usd() },
        3 => Action::ReturnExcess { amount: any_usd() },
        4 => Action::ReduceTrading {
            fraction: any_bps(),
        },
        5 => Action::ReduceLending {
            collateral: any_usd(),
        },
        _ => Action::NoRemedy,
    };
    let _ = simulate(&any_portfolio(), action, &any_settings());
}

// `decide` as a whole does not finish within minutes. Its harnesses replace the three
// reductions it calls by their contracts: each stub answers anything its function may
// answer, for any input. A proof through the stubs holds for the real functions as long
// as they keep the contracts: the harnesses above prove that the first two do; that
// `max_free` never panics is assumed (ADR 0016).

/// The contract of `reduction_to_ratio`, proven by [`reduction_to_ratio_is_a_share`].
#[allow(dead_code, reason = "Kani calls it in place of the real function")]
fn reduction_to_ratio_contract(_: &TradingHealth, _: Bps, _: Bps) -> Option<Bps> {
    if kani::any() { Some(any_share()) } else { None }
}

/// The contract of `reduction_to_free`, proven by [`reduction_to_free_is_a_share`].
#[allow(dead_code, reason = "Kani calls it in place of the real function")]
fn reduction_to_free_contract(_: &TradingHealth, _: Bps, _: Usd, _: Bps) -> Option<Bps> {
    if kani::any() { Some(any_share()) } else { None }
}

/// The contract of `max_free`: a share from 0 to 100% and any amount, or `Overflow`.
/// The share's range shows in its code (it starts at zero and takes only values
/// `Bps::share` accepts); that it never panics is not proven.
#[allow(dead_code, reason = "Kani calls it in place of the real function")]
fn max_free_contract(_: &TradingHealth, _: Bps, _: Bps) -> Result<(Bps, Usd), MathError> {
    if kani::any() {
        Ok((any_share(), any_usd()))
    } else {
        Err(MathError::Overflow)
    }
}

// Each harness below checks one group of facts. Facts that take a minute or two apart can
// take several times as long together: the bounds of the three transfers, in one harness,
// took over six minutes.

/// `decide` never panics, and fails only as documented: `InvalidSettings` with the error
/// `validate` names when the settings are invalid, otherwise only `Overflow`.
///
/// Every portfolio and every settings value; the reductions by their contracts. Proven in 67 s.
#[kani::proof]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_fails_only_as_documented() {
    let s = any_settings();
    match (s.validate(), decide(&any_portfolio(), &s)) {
        (Err(e), result) => assert!(result == Err(MathError::InvalidSettings(e))),
        (Ok(()), Err(e)) => assert_eq!(e, MathError::Overflow),
        (Ok(()), Ok(_)) => {}
    }
}

/// `decide` never tops up a negative amount.
///
/// Every portfolio and every settings value; the reductions by their contracts. Proven in 64 s.
#[kani::proof]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_top_ups_are_zero_or_more() {
    if let Ok(Action::TopUpTrading { amount }) = decide(&any_portfolio(), &any_settings()) {
        assert!(!amount.is_negative());
    }
}

/// `decide`'s top-ups borrow nothing beyond the lending venue's allowed debt, or beyond
/// the debt if that is already higher.
///
/// Every portfolio and every settings value; the reductions by their contracts. Proven in 82 s.
#[kani::proof]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_top_ups_stay_within_the_allowed_debt() {
    let p = any_portfolio();
    if let Ok(Action::TopUpTrading { amount }) = decide(&p, &any_settings()) {
        let l = &p.lending;
        assert!(l.debt().wide() + amount.wide() <= l.allowed_debt().wide().max(l.debt().wide()));
    }
}

/// `decide`'s repayments are between zero and both the debt and what the trading venue
/// lets withdraw.
///
/// Every portfolio and every settings value; the reductions by their contracts. Proven in 62 s.
#[kani::proof]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_repayments_stay_within_the_portfolio() {
    let p = any_portfolio();
    if let Ok(Action::RepayLending { amount }) = decide(&p, &any_settings()) {
        assert!(!amount.is_negative());
        assert!(amount <= p.lending.debt() && amount <= p.trading.withdrawable());
    }
}

/// `decide`'s returns of excess are positive, at least the threshold, and no more than is
/// owed or than the trading venue lets withdraw.
///
/// Every portfolio and every settings value; the reductions by their contracts. Proven in 45 s.
#[kani::proof]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_returns_stay_within_the_portfolio() {
    let p = any_portfolio();
    let s = any_settings();
    if let Ok(Action::ReturnExcess { amount }) = decide(&p, &s) {
        assert!(amount.is_positive() && amount >= s.return_threshold);
        assert!(amount <= p.trading.withdrawable() && amount <= p.lending.debt());
    }
}

/// `decide`'s reductions stay within the portfolio: it closes a positive share of at most
/// 100% of positions that exist, and sells no more collateral than there is.
///
/// Every portfolio and every settings value; the reductions by their contracts. Proven in 81 s.
#[kani::proof]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_reductions_stay_within_the_portfolio() {
    let p = any_portfolio();
    match decide(&p, &any_settings()) {
        Ok(Action::ReduceTrading { fraction }) => {
            assert!(Bps::ZERO < fraction && fraction <= Bps::ONE);
            assert!(p.trading.notional().is_positive());
        }
        Ok(Action::ReduceLending { collateral }) => assert!(collateral <= p.lending.collateral()),
        _ => {}
    }
}

/// `decide` never sells nothing: a sale of collateral is positive.
///
/// Every portfolio and every settings value; the reductions by their contracts. Proven in 150 s.
#[kani::proof]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_sells_a_positive_amount() {
    if let Ok(Action::ReduceLending { collateral }) = decide(&any_portfolio(), &any_settings()) {
        assert!(collateral.is_positive());
    }
}

// `decide` asks three questions: is the trading venue below its minimum, the lending venue
// above its trigger, the trading venue above its maximum. To check what it does with the
// answers, the next harness lets each question answer anything and records the answer.
// The real questions answer something, so the proof holds for them; asking them again in
// the harness instead would make the solver match two copies of the same 128-bit
// products, which took over five minutes even on 16-bit values.

/// An answer a question has not given.
const NOT_ASKED: u8 = 2;
/// Whether the trading venue was below its minimum: 1 yes, 0 no, or [`NOT_ASKED`].
static TRADING_BELOW: AtomicU8 = AtomicU8::new(NOT_ASKED);
/// Whether the lending venue was above its trigger.
static LENDING_ABOVE: AtomicU8 = AtomicU8::new(NOT_ASKED);
/// Whether the trading venue was above its maximum.
static TRADING_ABOVE: AtomicU8 = AtomicU8::new(NOT_ASKED);

/// Any answer, recorded.
fn answer(record: &AtomicU8) -> bool {
    let answer: bool = kani::any();
    record.store(u8::from(answer), Ordering::Relaxed);
    answer
}

/// `TradingHealth::is_below`, answering anything.
#[allow(dead_code, reason = "Kani calls it in place of the real function")]
fn trading_is_below_answer(_: &TradingHealth, _: Bps) -> bool {
    answer(&TRADING_BELOW)
}

/// `LendingHealth::is_above`, answering anything.
#[allow(dead_code, reason = "Kani calls it in place of the real function")]
fn lending_is_above_answer(_: &LendingHealth, _: Bps) -> bool {
    answer(&LENDING_ABOVE)
}

/// `TradingHealth::is_above`, answering anything.
#[allow(dead_code, reason = "Kani calls it in place of the real function")]
fn trading_is_above_answer(_: &TradingHealth, _: Bps) -> bool {
    answer(&TRADING_ABOVE)
}

/// `decide` acts only on danger, and the action fits it: nothing when neither venue is
/// in danger and the trading venue is not above its maximum; a top-up only when the
/// trading venue is below its minimum; a repayment or a sale of collateral only when the
/// lending venue alone is in danger; a return of excess only when neither is and the
/// trading venue is above its maximum; closing positions only for the trading venue, or
/// for the lending venue when the owner put the hedge first; no remedy only in danger.
///
/// Every portfolio and every settings value; the three questions answer anything, the
/// reductions by their contracts. Proven in 63 s.
#[kani::proof]
#[kani::stub(TradingHealth::is_below, trading_is_below_answer)]
#[kani::stub(LendingHealth::is_above, lending_is_above_answer)]
#[kani::stub(TradingHealth::is_above, trading_is_above_answer)]
#[kani::stub(TradingHealth::reduction_to_ratio, reduction_to_ratio_contract)]
#[kani::stub(TradingHealth::reduction_to_free, reduction_to_free_contract)]
#[kani::stub(TradingHealth::max_free, max_free_contract)]
fn decide_acts_only_on_danger() {
    let s = any_settings();
    let Ok(action) = decide(&any_portfolio(), &s) else {
        return;
    };
    let below = TRADING_BELOW.load(Ordering::Relaxed);
    let lending_above = LENDING_ABOVE.load(Ordering::Relaxed);
    let above = TRADING_ABOVE.load(Ordering::Relaxed);
    let hedge_first = s.deleverage_order == DeleverageOrder::TradingFirst;
    match action {
        Action::None => assert!(below == 0 && lending_above == 0),
        Action::TopUpTrading { .. } => assert!(below == 1),
        Action::RepayLending { .. } | Action::ReduceLending { .. } => {
            assert!(below == 0 && lending_above == 1);
        }
        Action::ReturnExcess { .. } => assert!(below == 0 && lending_above == 0 && above == 1),
        Action::ReduceTrading { .. } => {
            assert!(below == 1 || (below == 0 && lending_above == 1 && hedge_first));
        }
        Action::NoRemedy => assert!(below == 1 || lending_above == 1),
    }
    if below == 0 && lending_above == 0 && above == 0 {
        assert_eq!(action, Action::None);
    }
}
