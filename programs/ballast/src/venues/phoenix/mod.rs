//! Phoenix perpetuals: the trading venue. Margin and positions live in one trader account
//! whose authority is the Ballast account's PDA.
//!
//! - [`address`]: Phoenix's programs and the exchange's shared accounts, as constants;
//! - [`config`]: what a Ballast account pins when its owner opens the venue;
//! - [`accounts`]: the checked accounts of each operation;
//! - [`cpi`]: the operations, as calls to Phoenix, Ember and Hawkeye;
//! - [`margin`]: the trader account's health, read from Hawkeye's views;
//! - [`error`]: the adapter's error codes.

pub mod accounts;
pub mod address;
pub mod config;
pub mod cpi;
pub mod error;
pub mod margin;

pub use config::{MAX_MARKETS, PhoenixConfig, PhoenixMarket};
pub use error::PhoenixError;
