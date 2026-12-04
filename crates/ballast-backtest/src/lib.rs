//! Replays the autopilot's decision rule on minute price history, without the chain
//! (phase 1.7 of `ballast-plan.md`).
//!
//! The strategy is "JLP without SOL price" (`ballast.md`, section 3.4): JLP on Kamino,
//! a USDC loan, and shorts of JLP's SOL, ETH and BTC on Phoenix, with margin borrowed
//! from Kamino. Each run opens the strategy at the start of a stretch of history and
//! replays it minute by minute:
//!
//! - the venues liquidate whatever falls below their thresholds at the minute's worst
//!   prices ([`engine::run`]);
//! - with the autopilot, every few minutes the decision rule (`ballast_math::decide`)
//!   looks at both venues and its action is executed on simple models of them.
//!
//! The models are copies of the venues' published margin rules with mainnet
//! parameters ([`KaminoParams::JLP_MARKET`], [`PhoenixParams::MAINNET`]). They leave
//! out interest, funding, fees earned by JLP and the delay of Phoenix's withdrawal
//! queue. Money is integer micro-dollars and token amounts are integer billionths,
//! as in the decision rule.
//!
//! Prices come from Binance's 1-minute spot klines, fetched and checked by
//! `fetch_prices.py`; the `ballast-backtest` binary runs the study and prints a report.

mod account;
mod asset;
mod data;
pub mod engine;
mod error;
mod jlp;
mod kamino;
pub mod moves;
mod num;
mod phoenix;
mod prices;
pub mod report;
pub mod study;

pub use account::{Account, Executed, Marks, Opening, Venues};
pub use asset::{Asset, PerAsset};
pub use data::{History, Row, Source};
pub use error::Error;
pub use jlp::Jlp;
pub use kamino::{KaminoParams, Liquidation, Obligation, Sale};
pub use num::{NANO, Qty};
pub use phoenix::{Closed, PhoenixParams, Position, Trader};
pub use prices::{Bar, Prices, parse_price};
