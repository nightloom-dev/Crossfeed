//! Risk math and the autopilot decision rule for Ballast.
//!
//! Everything here is pure and deterministic: no I/O, no chain types, no floats.
//! The on-chain program executes these functions; the SDK, keeper and UI reuse
//! them (or a port verified against shared test vectors), so a forecast in the
//! UI matches what the program will do.
//!
//! Money is integer micro-dollars ([`Usd`]); fractions are basis points ([`Bps`]).
//! Arithmetic that an input can overflow is checked and returns [`MathError::Overflow`];
//! arithmetic that no input can overflow is exact and says why. Every division states
//! its rounding direction. A function that cannot fail does not return a `Result`.
#![no_std]

mod decide;
mod error;
mod health;
#[cfg(kani)]
mod proofs;
mod settings;
mod simulate;
mod units;

pub use decide::{Action, decide};
pub use error::{MathError, SettingsError};
pub use health::{LendingHealth, Portfolio, TradingHealth};
pub use settings::{DeleverageOrder, LendingBand, MAX_SLIPPAGE, Mode, Settings, TradingBand};
pub use simulate::simulate;
pub use units::{BPS_ONE, Bps, Rounding, Usd, mul_bps};
