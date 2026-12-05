//! Phoenix perpetuals: the trading venue. Margin and positions live in one trader account
//! whose authority is the Ballast account's PDA.
//!
//! - [`address`]: Phoenix's programs and the exchange's shared accounts, as constants;
//! - [`asset_map`]: Phoenix's perp asset map, read for a market's oracle prices;
//! - [`config`]: what a Ballast account pins when its owner opens the venue;
//! - [`accounts`]: the checked accounts of each operation;
//! - [`cpi`]: the operations, as calls to Phoenix, Ember and Hawkeye;
//! - [`margin`]: the trader account's health, read from Hawkeye's views;
//! - [`ops`]: the trading role's operations, as steps of the calls above;
//! - [`protect`]: the trading venue as an autopilot instruction reads it for its decision;
//! - [`queue`]: Phoenix's withdraw queue, read for the trader's requests;
//! - [`reduce`]: the orders of an autopilot's reduction, limited by the index price;
//! - [`error`]: the adapter's error codes.

pub mod accounts;
pub mod address;
pub mod asset_map;
pub mod config;
pub mod cpi;
pub mod error;
pub mod margin;
pub mod ops;
pub mod protect;
pub mod queue;
pub mod reduce;

pub use config::{MAX_MARKETS, PhoenixConfig, PhoenixMarket};
pub use error::PhoenixError;
