//! Replays the autopilot's decision rule on minute price history, without the chain
//! (phases 1.7 and 9 of `ballast-plan.md`).
//!
//! An account holds collateral on Kamino with a USDC loan, and positions on Phoenix
//! with margin borrowed from Kamino: the shorts of the collateral's crypto for "JLP
//! without SOL price" (`ballast.md`, section 3.4), or any positions for a trading
//! account ([`strategies`]). Each run opens an account at the start of a stretch of
//! history and replays it minute by minute:
//!
//! - the venues liquidate whatever falls below their thresholds at the minute's worst
//!   prices, or at its close ([`Marks`], [`engine::run`]);
//! - with the autopilot, every few minutes the decision rule (`ballast_math::decide`)
//!   looks at both venues and its action is executed on simple models of them.
//!
//! The models are copies of the venues' published margin rules with mainnet
//! parameters ([`KaminoParams::JLP_MARKET`], [`PhoenixParams::MAINNET`]). They leave
//! out interest, funding, fees earned by JLP and the delay of Phoenix's withdrawal
//! queue: the yield backtest counts the first three beside a run, from its hourly
//! snapshots, and never feeds them back into it ([`income`]). Money is integer
//! micro-dollars, token amounts integer billionths and rates integer billionths a year,
//! as in the decision rule.
//!
//! Prices come from Binance's 1-minute spot klines, fetched and checked by
//! `fetch_prices.py`; Kamino's daily rates and prices and Binance's funding from
//! `fetch_rates.py` ([`rates`]). The `ballast-backtest` binary runs the study of the
//! rule ([`study`]), the strategies through the crashes and rallies of 2021–2026
//! ([`crashes`], [`episodes`]) and the strategies held through 2024–2026 for what they
//! earn ([`yields`]), and prints their reports.

mod account;
mod asset;
mod basket;
pub mod crashes;
mod data;
pub mod engine;
pub mod episodes;
mod error;
pub mod income;
mod kamino;
pub mod moves;
mod num;
mod parallel;
mod phoenix;
mod prices;
pub mod rates;
pub mod report;
pub mod strategies;
pub mod study;
pub mod yields;

pub use account::{Account, Book, Executed, Marks, Opening, Venues};
pub use asset::{Asset, PerAsset};
pub use basket::Basket;
pub use data::{History, Row, Source};
pub use error::Error;
pub use kamino::{KaminoParams, Liquidation, Obligation, Sale};
pub use num::{NANO, Qty};
pub use phoenix::{Closed, PhoenixParams, Position, Trader};
pub use prices::{Bar, Prices, parse_price};
