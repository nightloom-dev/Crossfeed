//! The Ballast decision rule ([`ballast_math`]) as a WebAssembly module, so the
//! TypeScript clients decide exactly as the program does (ADR 0002).
//!
//! # ABI
//!
//! The module imports nothing, allocates nothing and never grows its memory. It
//! exports its memory, one block of 40 signed 64-bit slots, and functions without
//! parameters: the host writes inputs into slots, calls a function, and reads the
//! outputs. [`ballast_slots`] returns the block's address in memory.
//!
//! | Slots  | Record                | Read by                  | Written by       |
//! |--------|-----------------------|--------------------------|------------------|
//! | 0..9   | portfolio             | decide, simulate         |                  |
//! | 9..19  | settings              | all four                 |                  |
//! | 19..21 | action                | simulate                 | decide           |
//! | 21..30 | portfolio after       |                          | simulate         |
//! | 30..40 | next settings         | is risk increase         |                  |
//!
//! Money is micro-dollars, fractions are basis points, choices are small codes.
//!
//! - **Portfolio**: lending collateral, debt, allowed debt, liquidation debt; trading
//!   equity, maintenance, initial, notional, withdrawable.
//! - **Settings**: mode (0 off, 1 warn only, 2 protect); trading min, target, max;
//!   lending target, trigger, borrow cap LTV; return threshold (money); maximum
//!   slippage; deleverage order (0 trading first, 1 lending first).
//! - **Action**: kind and value. 0 none, 1 top up trading (amount), 2 repay lending
//!   (amount), 3 return excess (amount), 4 reduce trading (fraction), 5 reduce
//!   lending (collateral to sell), 6 no remedy. Kinds without a value have 0.
//!
//! Every function returns a status: zero or more on success, negative on error.
//! Outputs are written only on success.
//!
//! | Status     | Meaning                                                          |
//! |------------|------------------------------------------------------------------|
//! | -1         | overflow                                                         |
//! | -2         | division by a non-positive value                                 |
//! | -3         | a value that must not be negative is negative                    |
//! | -10..=-14  | invalid settings: trading band, lending band, borrow cap, slippage, return threshold |
//! | -20        | a slot holds a value its field cannot take (an unknown code, basis points outside `u32`) |
//!
//! Inputs are read in the order the table lists them (portfolio, action, settings),
//! so a call with several bad inputs reports the first.
#![cfg_attr(target_arch = "wasm32", no_std)]

mod codec;
mod io;

use codec::Error;
use io::SLOTS;

/// The version of the ABI above. It changes with any change to the slots, codes or exports.
pub const ABI_VERSION: i32 = 1;

/// Runs a call and turns its result into a status.
fn status(call: impl FnOnce() -> Result<i32, Error>) -> i32 {
    call().unwrap_or_else(Error::code)
}

/// The version of this ABI ([`ABI_VERSION`]); the host refuses a module it does not know.
#[unsafe(no_mangle)]
#[expect(unsafe_code, reason = "an export needs a fixed symbol name")]
#[must_use]
pub extern "C" fn ballast_abi_version() -> i32 {
    ABI_VERSION
}

/// The address of slot 0 in the module's memory.
#[unsafe(no_mangle)]
#[expect(unsafe_code, reason = "an export needs a fixed symbol name")]
#[must_use]
pub extern "C" fn ballast_slots() -> usize {
    core::ptr::from_ref(&SLOTS).addr()
}

/// Decides the next action: reads the portfolio and settings, writes the action.
/// Returns 0 or an error.
#[unsafe(no_mangle)]
#[expect(unsafe_code, reason = "an export needs a fixed symbol name")]
#[must_use]
pub extern "C" fn ballast_decide() -> i32 {
    status(|| {
        let portfolio = codec::portfolio(SLOTS.portfolio.read())?;
        let settings = codec::settings(SLOTS.settings.read())?;
        let action = ballast_math::decide(&portfolio, &settings)?;
        SLOTS.action.write(codec::action_slots(action));
        Ok(0)
    })
}

/// The expected effect of an action: reads the portfolio, action and settings,
/// writes the portfolio after. Returns 0 or an error.
#[unsafe(no_mangle)]
#[expect(unsafe_code, reason = "an export needs a fixed symbol name")]
#[must_use]
pub extern "C" fn ballast_simulate() -> i32 {
    status(|| {
        let portfolio = codec::portfolio(SLOTS.portfolio.read())?;
        let action = codec::action(SLOTS.action.read())?;
        let settings = codec::settings(SLOTS.settings.read())?;
        let after = ballast_math::simulate(&portfolio, action, &settings)?;
        SLOTS.portfolio_after.write(codec::portfolio_slots(&after));
        Ok(0)
    })
}

/// Checks the settings for consistency. Returns 0 or the first inconsistency.
#[unsafe(no_mangle)]
#[expect(unsafe_code, reason = "an export needs a fixed symbol name")]
#[must_use]
pub extern "C" fn ballast_validate() -> i32 {
    status(|| {
        codec::settings(SLOTS.settings.read())?.validate()?;
        Ok(0)
    })
}

/// Whether moving from the settings to the next settings increases risk, so the
/// change waits for the timelock. Returns 1 if it does, 0 if not, or an error.
#[unsafe(no_mangle)]
#[expect(unsafe_code, reason = "an export needs a fixed symbol name")]
#[must_use]
pub extern "C" fn ballast_is_risk_increase() -> i32 {
    status(|| {
        let current = codec::settings(SLOTS.settings.read())?;
        let next = codec::settings(SLOTS.next_settings.read())?;
        Ok(i32::from(current.is_risk_increase_to(&next)))
    })
}

/// Nothing in this crate or `ballast_math` panics: arithmetic that an input can
/// overflow is checked, and the rest is bounded by the types of its operands. Should
/// that ever fail, the module traps instead of carrying the panic machinery.
#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[cfg(test)]
#[allow(
    clippy::inconsistent_digit_grouping,
    reason = "amounts in cents are written as dollars_cents"
)]
mod tests {
    use std::sync::{Mutex, MutexGuard, PoisonError};

    use super::*;
    use crate::codec::{MODES, ORDERS};
    use ballast_math::Settings;

    /// The slots are one global block: tests that use them take turns.
    fn exclusive() -> MutexGuard<'static, ()> {
        static LOCK: Mutex<()> = Mutex::new(());
        LOCK.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Cents to micro-dollars.
    fn c(cents: i64) -> i64 {
        cents.checked_mul(10_000).unwrap()
    }

    /// The settings of the scenario tests in `ballast-math`.
    const SETTINGS: [i64; 10] = [
        2, 13_000, 15_000, 20_000, 7_000, 8_500, 5_000, 50_000_000, 50, 0,
    ];

    fn encode(s: &Settings) -> [i64; 10] {
        let code = |found: Option<usize>| i64::try_from(found.unwrap()).unwrap();
        [
            code(MODES.iter().position(|m| *m == s.mode)),
            s.trading.min.get().into(),
            s.trading.target.get().into(),
            s.trading.max.get().into(),
            s.lending.target.get().into(),
            s.lending.trigger.get().into(),
            s.lending.borrow_cap_ltv.get().into(),
            s.return_threshold.micros(),
            s.max_slippage.get().into(),
            code(ORDERS.iter().position(|o| *o == s.deleverage_order)),
        ]
    }

    /// Scenario S4 of `ballast-math`: the hedge lost, top it up by $73.75.
    fn rally() -> [i64; 9] {
        [
            10_650_00, 1_000_00, 7_135_50, 8_520_00, 350_00, 282_50, 565_00, 5_650_00, 0,
        ]
        .map(c)
    }

    #[test]
    fn decide_then_simulate() {
        let _turn = exclusive();
        SLOTS.portfolio.write(rally());
        SLOTS.settings.write(SETTINGS);
        assert_eq!(ballast_decide(), 0);
        assert_eq!(SLOTS.action.read(), [1, c(73_75)]);

        assert_eq!(ballast_simulate(), 0);
        let [_, debt, .., equity, _, _, _, withdrawable] = SLOTS.portfolio_after.read();
        assert_eq!(
            (debt, equity, withdrawable),
            (c(1_073_75), c(423_75), c(73_75))
        );
    }

    #[test]
    fn the_module_decides_as_the_crate_does() {
        let _turn = exclusive();
        let portfolio = codec::portfolio(rally()).unwrap();
        let settings = codec::settings(SETTINGS).unwrap();
        SLOTS.portfolio.write(rally());
        SLOTS.settings.write(encode(&settings));
        assert_eq!(ballast_decide(), 0);
        let expected = ballast_math::decide(&portfolio, &settings).unwrap();
        assert_eq!(codec::action(SLOTS.action.read()), Ok(expected));
    }

    #[test]
    fn errors_are_negative_and_leave_outputs_alone() {
        let _turn = exclusive();
        SLOTS.portfolio.write(rally());
        SLOTS.action.write([6, 0]);

        let mut settings = SETTINGS;
        settings[2] = settings[1]; // trading target equal to the minimum
        SLOTS.settings.write(settings);
        assert_eq!(ballast_validate(), -10);
        assert_eq!(ballast_decide(), -10);
        assert_eq!(SLOTS.action.read(), [6, 0]);

        settings[0] = 7; // no such mode
        SLOTS.settings.write(settings);
        assert_eq!(ballast_validate(), -20);

        let mut portfolio = rally();
        portfolio[1] = -1; // negative debt, reported before the settings
        SLOTS.portfolio.write(portfolio);
        assert_eq!(ballast_decide(), -3);

        SLOTS.portfolio.write(rally());
        SLOTS.settings.write(SETTINGS);
        SLOTS.action.write([2, c(1_000_01)]); // repay more than the debt
        assert_eq!(ballast_simulate(), -3);
        SLOTS.action.write([9, 0]);
        assert_eq!(ballast_simulate(), -20);
    }

    #[test]
    fn validate_accepts_consistent_settings() {
        let _turn = exclusive();
        SLOTS.settings.write(SETTINGS);
        assert_eq!(ballast_validate(), 0);
    }

    #[test]
    fn risk_increase_is_zero_or_one() {
        let _turn = exclusive();
        SLOTS.settings.write(SETTINGS);
        SLOTS.next_settings.write(SETTINGS);
        assert_eq!(ballast_is_risk_increase(), 0);

        let mut next = SETTINGS;
        next[5] = 9_000; // a higher lending trigger lets debt grow further
        SLOTS.next_settings.write(next);
        assert_eq!(ballast_is_risk_increase(), 1);

        next[9] = 2; // no such order
        SLOTS.next_settings.write(next);
        assert_eq!(ballast_is_risk_increase(), -20);
    }

    #[test]
    fn exports_describe_the_block() {
        assert_eq!(ballast_abi_version(), ABI_VERSION);
        assert_eq!(ballast_slots(), core::ptr::from_ref(&SLOTS).addr());
    }
}
