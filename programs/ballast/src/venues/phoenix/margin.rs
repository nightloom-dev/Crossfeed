//! A trader account's health, and a market's prices, read from Hawkeye's views.
//!
//! Hawkeye's `ViewMargin` returns the trader's whole margin, `ViewMarginForAsset` its
//! position in one asset, and `ViewBbo` a market's prices, as return data: a little-endian
//! `#[repr(C)]` record that opens with a magic number naming the view and a version. The
//! program reads version 1, the layout of `phoenix-rise-ix` 0.15.0, at offsets of its own, and
//! refuses anything else: return data another program set, another view's, another version's,
//! another length, a flag the view does not define, and the view of another asset than the one
//! asked for.
//!
//! Units: Hawkeye reports money in quote lots. A quote lot is the smallest unit of
//! Phoenix's collateral token, which Ember mints one for one for the smallest unit of
//! USDC: one micro-dollar, the unit of [`Usd`]. Every conversion goes through [`usd`],
//! which rounds in the stated direction; at today's scale of one micro-dollar per quote
//! lot it is exact, and the tests pin the scale.

use ballast_math::{Rounding, TradingHealth, Usd};
use bytemuck::{Pod, Zeroable};
use phoenix_rise_ix::sha2_const;
use phoenix_rise_ix::types::Side;
use pinocchio::program_error::ProgramError;

use super::address::HAWKEYE;
use super::error::PhoenixError;
use crate::env::Env;
use crate::error::BallastError;
use crate::state::pod::{PodI64, PodU16, PodU32, PodU64};

/// The version of Hawkeye's return data the program reads.
pub const RETURN_VERSION: u16 = 1;
/// The magic number of `ViewMargin`'s return data, its first eight bytes.
pub const MARGIN_MAGIC: u64 = sha2_const(b"return:phoenix_hawkeye_margin");
/// The magic number of `ViewMarginForAsset`'s return data, its first eight bytes.
pub const ASSET_MAGIC: u64 = sha2_const(b"return:phoenix_hawkeye_asset");
/// The length of `ViewMargin`'s return data, version 1.
pub const MARGIN_RETURN_LEN: usize = size_of::<MarginLayout>();
/// The length of `ViewMarginForAsset`'s return data, version 1.
pub const ASSET_RETURN_LEN: usize = size_of::<AssetLayout>();
/// The magic number of `ViewBbo`'s return data, its first eight bytes.
pub const BBO_MAGIC: u64 = sha2_const(b"return:phoenix_hawkeye_bbo");
/// The length of `ViewBbo`'s return data, version 1.
pub const BBO_RETURN_LEN: usize = size_of::<BboLayout>();

/// A quote lot in micro-dollars, as the fraction `numerator / denominator`.
const QUOTE_LOT_IN_MICROS: (i128, i128) = (1, 1);

/// A trader's margin as Hawkeye's `ViewMargin` reports it. Money is in quote lots.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Margin {
    /// Markets the trader has a position or resting orders in: Phoenix keeps a position
    /// entry for each, and a market with orders only counts (checked on the fork).
    pub position_count: u16,
    /// 0 effective collateral at or above the initial margin, 1 below it, 2 at or below
    /// zero, 3 no collateral and no positions.
    pub risk_state: u8,
    /// 0 safe, 1 at risk, 2 cancellable, 3 liquidatable, 4 backstop-liquidatable,
    /// 5 high risk.
    pub risk_tier: u8,
    /// Below maintenance margin: anyone may liquidate.
    pub is_liquidatable: bool,
    /// Deposits less withdrawals, plus realized profit, less losses, fees and funding.
    pub collateral: i64,
    /// What Phoenix compares with the margins: collateral, plus unrealized profit and loss
    /// with gains discounted, plus unsettled funding.
    pub effective_collateral: i64,
    /// Effective collateral above the initial margin.
    pub free_collateral: i64,
    /// What Phoenix lets the trader withdraw now.
    pub withdrawable: u64,
    /// The margin needed to open positions.
    pub initial: u64,
    /// The margin below which Phoenix liquidates.
    pub maintenance: u64,
    /// The margin below which Phoenix cancels the trader's orders.
    pub cancel: u64,
    /// The margin below which another trader may take the positions over.
    pub backstop: u64,
    /// The margin below which the account is high risk.
    pub high_risk: u64,
    /// Unrealized profit and loss at the mark price.
    pub unrealized_pnl: i64,
    /// Unrealized profit and loss with gains discounted.
    pub discounted_unrealized_pnl: i64,
    /// Funding owed (negative) or due (positive), not yet settled into collateral.
    pub unsettled_funding: i64,
}

/// A trader's position in one asset as Hawkeye's `ViewMarginForAsset` reports it. Money is
/// in quote lots.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AssetMargin {
    /// The asset.
    pub asset_id: u32,
    /// The trader has a position or resting orders in the asset.
    pub has_position_or_orders: bool,
    /// As [`Margin::risk_state`], for the asset.
    pub risk_state: u8,
    /// As [`Margin::risk_tier`], for the asset.
    pub risk_tier: u8,
    /// The position in base lots: positive long, negative short.
    pub base_lots: i64,
    /// The position's quote side in quote lots, of the opposite sign.
    pub virtual_quote_lots: i64,
    /// The asset's mark price in ticks.
    pub mark_price_ticks: u64,
    /// The position's entry price, in quote lots per base lot.
    pub entry_price: u64,
    /// The position at the mark price: base lots × mark price × tick size, signed as the
    /// position.
    pub position_value: i64,
    /// As [`Margin::unrealized_pnl`], for the asset.
    pub unrealized_pnl: i64,
    /// As [`Margin::discounted_unrealized_pnl`], for the asset.
    pub discounted_unrealized_pnl: i64,
    /// As [`Margin::unsettled_funding`], for the asset.
    pub unsettled_funding: i64,
    /// As [`Margin::initial`], for the asset.
    pub initial: u64,
    /// As [`Margin::maintenance`], for the asset.
    pub maintenance: u64,
    /// As [`Margin::cancel`], for the asset.
    pub cancel: u64,
    /// As [`Margin::backstop`], for the asset.
    pub backstop: u64,
    /// As [`Margin::high_risk`], for the asset.
    pub high_risk: u64,
}

impl AssetMargin {
    /// The side of an order that reduces the position: sell a long, buy back a short.
    /// `None` without a position.
    #[must_use]
    pub const fn reducing_side(&self) -> Option<Side> {
        match self.base_lots {
            0 => None,
            lots if lots > 0 => Some(Side::Ask),
            _ => Some(Side::Bid),
        }
    }
}

/// A market's prices as Hawkeye's `ViewBbo` reports them, in the market's ticks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Prices {
    /// The book's best bid, if it has one.
    pub best_bid: Option<u64>,
    /// The book's best ask, if it has one.
    pub best_ask: Option<u64>,
    /// The mark price: the median of the oracle's price, the book's and an external
    /// perpetual's, which trades can move.
    pub mark_price: u64,
    /// The index price: the asset's oracle price, which only Phoenix's oracle authority
    /// updates; zero if it has none.
    pub index_price: u64,
    /// The slot the mark price was last updated in.
    pub mark_price_slot: u64,
    /// The slot the index price was last updated in.
    pub index_price_slot: u64,
}

/// `ViewMargin`'s return data, version 1: Phoenix's `ViewMarginReturn`, 112 bytes.
///
/// A field without a doc here means what [`Margin`]'s field of its name does.
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
#[repr(C)]
struct MarginLayout {
    /// [`MARGIN_MAGIC`]: the data is `ViewMargin`'s.
    magic: PodU64,
    /// The layout's version: [`RETURN_VERSION`].
    version: PodU16,
    position_count: PodU16,
    risk_state: u8,
    risk_tier: u8,
    /// 1 below maintenance margin, where anyone may liquidate; 0 otherwise.
    is_liquidatable: u8,
    /// Unused.
    padding: u8,
    collateral: PodI64,
    effective_collateral: PodI64,
    free_collateral: PodI64,
    withdrawable: PodU64,
    initial: PodU64,
    maintenance: PodU64,
    cancel: PodU64,
    backstop: PodU64,
    high_risk: PodU64,
    unrealized_pnl: PodI64,
    discounted_unrealized_pnl: PodI64,
    unsettled_funding: PodI64,
}

/// `ViewMarginForAsset`'s return data, version 1: Phoenix's `ViewAssetReturn`, 128 bytes.
///
/// A field without a doc here means what [`AssetMargin`]'s field of its name does.
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
#[repr(C)]
struct AssetLayout {
    /// [`ASSET_MAGIC`]: the data is `ViewMarginForAsset`'s.
    magic: PodU64,
    asset_id: PodU32,
    /// The layout's version: [`RETURN_VERSION`].
    version: PodU16,
    /// 1 if the trader has a position or resting orders in the asset; 0 otherwise.
    has_position_or_orders: u8,
    /// Unused.
    padding: u8,
    risk_state: u8,
    risk_tier: u8,
    /// Unused.
    padding1: [u8; 6],
    base_lots: PodI64,
    virtual_quote_lots: PodI64,
    mark_price_ticks: PodU64,
    entry_price: PodU64,
    position_value: PodI64,
    unrealized_pnl: PodI64,
    discounted_unrealized_pnl: PodI64,
    unsettled_funding: PodI64,
    initial: PodU64,
    maintenance: PodU64,
    cancel: PodU64,
    backstop: PodU64,
    high_risk: PodU64,
}

/// `ViewBbo`'s return data, version 1: Phoenix's `ViewBboReturn`, 64 bytes.
///
/// A field without a doc here means what [`Prices`]' field of its name does.
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
#[repr(C)]
struct BboLayout {
    /// [`BBO_MAGIC`]: the data is `ViewBbo`'s.
    magic: PodU64,
    /// The layout's version: [`RETURN_VERSION`].
    version: PodU16,
    /// Bit 0 set if the book has a bid, bit 1 if it has an ask; the other bits clear.
    flags: u8,
    /// Unused.
    padding: [u8; 5],
    /// The book's best bid in ticks, if bit 0 of the flags is set.
    best_bid: PodU64,
    /// The book's best ask in ticks, if bit 1 of the flags is set.
    best_ask: PodU64,
    mark_price: PodU64,
    index_price: PodU64,
    mark_price_slot: PodU64,
    index_price_slot: PodU64,
}

/// `ViewBbo`'s flags: the book has a bid, the book has an ask.
const HAS_BID: u8 = 1 << 0;
const HAS_ASK: u8 = 1 << 1;

/// Where the version sits in each view: after the magic, and after the asset id for the
/// view of an asset.
const MARGIN_VERSION_AT: usize = 8;
const ASSET_VERSION_AT: usize = 12;
const BBO_VERSION_AT: usize = 8;

/// Decodes `ViewMargin`'s return data.
///
/// # Errors
/// - [`PhoenixError::UnexpectedReturnData`]: too short to name its view, another view's
///   magic, the wrong length for version 1, or a flag other than 0 or 1;
/// - [`PhoenixError::UnsupportedReturnVersion`]: a version other than [`RETURN_VERSION`].
pub fn decode_margin(data: &[u8]) -> Result<Margin, PhoenixError> {
    check_header(data, MARGIN_MAGIC, MARGIN_VERSION_AT)?;
    let raw: &MarginLayout =
        bytemuck::try_from_bytes(data).map_err(|_| PhoenixError::UnexpectedReturnData)?;
    Ok(Margin {
        position_count: raw.position_count.get(),
        risk_state: raw.risk_state,
        risk_tier: raw.risk_tier,
        is_liquidatable: flag(raw.is_liquidatable)?,
        collateral: raw.collateral.get(),
        effective_collateral: raw.effective_collateral.get(),
        free_collateral: raw.free_collateral.get(),
        withdrawable: raw.withdrawable.get(),
        initial: raw.initial.get(),
        maintenance: raw.maintenance.get(),
        cancel: raw.cancel.get(),
        backstop: raw.backstop.get(),
        high_risk: raw.high_risk.get(),
        unrealized_pnl: raw.unrealized_pnl.get(),
        discounted_unrealized_pnl: raw.discounted_unrealized_pnl.get(),
        unsettled_funding: raw.unsettled_funding.get(),
    })
}

/// Decodes `ViewMarginForAsset`'s return data for `asset_id`.
///
/// # Errors
/// As [`decode_margin`], and [`PhoenixError::WrongAsset`] if the view is of another asset.
pub fn decode_asset(data: &[u8], asset_id: u32) -> Result<AssetMargin, PhoenixError> {
    check_header(data, ASSET_MAGIC, ASSET_VERSION_AT)?;
    let raw: &AssetLayout =
        bytemuck::try_from_bytes(data).map_err(|_| PhoenixError::UnexpectedReturnData)?;
    if raw.asset_id.get() != asset_id {
        return Err(PhoenixError::WrongAsset);
    }
    Ok(AssetMargin {
        asset_id,
        has_position_or_orders: flag(raw.has_position_or_orders)?,
        risk_state: raw.risk_state,
        risk_tier: raw.risk_tier,
        base_lots: raw.base_lots.get(),
        virtual_quote_lots: raw.virtual_quote_lots.get(),
        mark_price_ticks: raw.mark_price_ticks.get(),
        entry_price: raw.entry_price.get(),
        position_value: raw.position_value.get(),
        unrealized_pnl: raw.unrealized_pnl.get(),
        discounted_unrealized_pnl: raw.discounted_unrealized_pnl.get(),
        unsettled_funding: raw.unsettled_funding.get(),
        initial: raw.initial.get(),
        maintenance: raw.maintenance.get(),
        cancel: raw.cancel.get(),
        backstop: raw.backstop.get(),
        high_risk: raw.high_risk.get(),
    })
}

/// Decodes `ViewBbo`'s return data.
///
/// # Errors
/// As [`decode_margin`]; a flag other than the book's bid and ask is refused.
pub fn decode_prices(data: &[u8]) -> Result<Prices, PhoenixError> {
    check_header(data, BBO_MAGIC, BBO_VERSION_AT)?;
    let raw: &BboLayout =
        bytemuck::try_from_bytes(data).map_err(|_| PhoenixError::UnexpectedReturnData)?;
    if raw.flags & !(HAS_BID | HAS_ASK) != 0 {
        return Err(PhoenixError::UnexpectedReturnData);
    }
    Ok(Prices {
        best_bid: (raw.flags & HAS_BID != 0).then(|| raw.best_bid.get()),
        best_ask: (raw.flags & HAS_ASK != 0).then(|| raw.best_ask.get()),
        mark_price: raw.mark_price.get(),
        index_price: raw.index_price.get(),
        mark_price_slot: raw.mark_price_slot.get(),
        index_price_slot: raw.index_price_slot.get(),
    })
}

/// Checks the magic, then the version, before the length: a later version may be longer,
/// and is then refused as a version, not as malformed data.
fn check_header(data: &[u8], magic: u64, version_at: usize) -> Result<(), PhoenixError> {
    let read_magic = data
        .first_chunk::<8>()
        .map(|bytes| u64::from_le_bytes(*bytes))
        .ok_or(PhoenixError::UnexpectedReturnData)?;
    if read_magic != magic {
        return Err(PhoenixError::UnexpectedReturnData);
    }
    let version = data
        .get(version_at..)
        .and_then(<[u8]>::first_chunk::<2>)
        .map(|bytes| u16::from_le_bytes(*bytes))
        .ok_or(PhoenixError::UnexpectedReturnData)?;
    if version != RETURN_VERSION {
        return Err(PhoenixError::UnsupportedReturnVersion);
    }
    Ok(())
}

fn flag(byte: u8) -> Result<bool, PhoenixError> {
    match byte {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(PhoenixError::UnexpectedReturnData),
    }
}

/// The trader's margin, from the return data `ViewMargin` just set.
///
/// # Errors
/// [`PhoenixError::MissingReturnData`] if there is none or Hawkeye did not set it, or an
/// error of [`decode_margin`].
pub fn read_margin(env: &impl Env) -> Result<Margin, PhoenixError> {
    hawkeye_return_data(env, decode_margin)
}

/// The trader's position in `asset_id`, from the return data `ViewMarginForAsset` just set.
///
/// # Errors
/// As [`read_margin`], and an error of [`decode_asset`].
pub fn read_asset(env: &impl Env, asset_id: u32) -> Result<AssetMargin, PhoenixError> {
    hawkeye_return_data(env, |data| decode_asset(data, asset_id))
}

/// A market's prices, from the return data `ViewBbo` just set.
///
/// # Errors
/// As [`read_margin`], and an error of [`decode_prices`].
pub fn read_prices(env: &impl Env) -> Result<Prices, PhoenixError> {
    hawkeye_return_data(env, decode_prices)
}

/// `decode` of the transaction's return data, checked to be Hawkeye's. It is the latest
/// return data of the transaction, so it is read right after the view, before any other
/// call.
fn hawkeye_return_data<T>(
    env: &impl Env,
    decode: impl FnOnce(&[u8]) -> Result<T, PhoenixError>,
) -> Result<T, PhoenixError> {
    env.with_return_data(|program, data| {
        if program != &HAWKEYE {
            return Err(PhoenixError::MissingReturnData);
        }
        decode(data)
    })
    .unwrap_or(Err(PhoenixError::MissingReturnData))
}

/// The trader's health in the form the decision rule takes, from its margin and its
/// positions in the pinned markets.
///
/// - equity: the effective collateral, rounded down. Phoenix liquidates when it falls below
///   the maintenance margin, so the trading ratio is the one Phoenix acts on;
/// - maintenance and initial margin: rounded up;
/// - notional: the sum of the positions' values at the mark price, each taken positive,
///   rounded up;
/// - withdrawable: rounded down.
///
/// The margins and equity are the whole account's. The notional counts the positions of
/// `assets`, the views of the markets the configuration pins, each asset once. They must
/// cover every market the account has a position or orders in: as many of them must report
/// one as the margin's [`Margin::position_count`]. Only the Ballast account signs the
/// account's orders, and it orders only in pinned markets, so this holds unless Phoenix put
/// a position elsewhere; the health then refuses to leave it out. With no position and no
/// order, no view is needed.
///
/// # Errors
/// - [`PhoenixError::UnpinnedPosition`] if the views do not cover the account's positions
///   and orders;
/// - [`PhoenixError::ValueOutOfRange`] if a value does not fit [`Usd`].
pub fn trading_health<'a>(
    margin: &Margin,
    assets: impl IntoIterator<Item = &'a AssetMargin>,
) -> Result<TradingHealth, ProgramError> {
    let (held, notional) = assets
        .into_iter()
        .try_fold((0_u16, 0_i128), |(held, notional), asset| {
            let held = if asset.has_position_or_orders {
                held.checked_add(1)?
            } else {
                held
            };
            let notional = notional.checked_add(i128::from(asset.position_value.unsigned_abs()))?;
            Some((held, notional))
        })
        .ok_or(PhoenixError::ValueOutOfRange)?;
    if held != margin.position_count {
        return Err(PhoenixError::UnpinnedPosition.into());
    }
    TradingHealth::new(
        usd(i128::from(margin.effective_collateral), Rounding::Down)?,
        usd(i128::from(margin.maintenance), Rounding::Up)?,
        usd(i128::from(margin.initial), Rounding::Up)?,
        usd(notional, Rounding::Up)?,
        usd(i128::from(margin.withdrawable), Rounding::Down)?,
    )
    .map_err(|error| BallastError::from(error).into())
}

/// `quote_lots` in dollars, rounded as asked.
///
/// # Errors
/// [`PhoenixError::ValueOutOfRange`] if the amount does not fit [`Usd`].
pub fn usd(quote_lots: i128, rounding: Rounding) -> Result<Usd, PhoenixError> {
    let (numerator, denominator) = QUOTE_LOT_IN_MICROS;
    let micros =
        scale(quote_lots, numerator, denominator, rounding).ok_or(PhoenixError::ValueOutOfRange)?;
    i64::try_from(micros)
        .map(Usd::from_micros)
        .map_err(|_| PhoenixError::ValueOutOfRange)
}

/// `value × numerator / denominator`, rounded as asked. `None` on overflow or for a
/// denominator that is not positive.
fn scale(value: i128, numerator: i128, denominator: i128, rounding: Rounding) -> Option<i128> {
    if denominator <= 0 {
        return None;
    }
    let product = value.checked_mul(numerator)?;
    match rounding {
        // For a positive divisor, Euclidean division is floor division.
        Rounding::Down => product.checked_div_euclid(denominator),
        Rounding::Up => product
            .checked_neg()?
            .checked_div_euclid(denominator)?
            .checked_neg(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use core::mem::offset_of;

    use phoenix_rise_ix::hawkeye::{
        HAWKEYE_RETURN_VERSION, HawkeyeReturnData, ViewAssetReturn, ViewBboReturn,
        ViewMarginReturn, decode_hawkeye_return_data,
    };

    use super::*;

    /// A trader with a short and a long, as the fork showed one: built with Phoenix's own
    /// type, so the bytes are Phoenix's layout.
    pub(crate) fn margin_return() -> ViewMarginReturn {
        ViewMarginReturn {
            magic: MARGIN_MAGIC,
            version: HAWKEYE_RETURN_VERSION,
            position_count: 2,
            risk_state: 0,
            risk_tier: 0,
            is_liquidatable: 0,
            _padding: 0,
            collateral_quote_lots: 998_600_931,
            effective_collateral_quote_lots: 998_174_031,
            free_collateral_quote_lots: 838_297_603,
            withdrawable_collateral_quote_lots: 838_297_603,
            initial_margin_quote_lots: 159_876_428,
            maintenance_margin_quote_lots: 79_938_214,
            cancel_margin_quote_lots: 113_911_107,
            backstop_margin_quote_lots: 31_975_285,
            high_risk_margin_quote_lots: 15_987_642,
            unrealized_pnl_quote_lots: -426_900,
            discounted_unrealized_pnl_quote_lots: -426_900,
            unsettled_funding_quote_lots: 0,
        }
    }

    /// The short of [`margin_return`]: ETH, asset 2.
    pub(crate) fn asset_return() -> ViewAssetReturn {
        ViewAssetReturn {
            magic: ASSET_MAGIC,
            asset_id: 2,
            version: HAWKEYE_RETURN_VERSION,
            has_position_or_orders: 1,
            _padding: 0,
            risk_state: 0,
            risk_tier: 0,
            _padding1: [0; 6],
            base_lots: -1_827,
            virtual_quote_lots: 2_998_107_000,
            mark_price_ticks: 16_410,
            entry_price_quote_lots_per_base_lot: 1_641_000,
            position_value_quote_lots: -2_998_107_000,
            unrealized_pnl_quote_lots: 0,
            discounted_unrealized_pnl_quote_lots: 0,
            unsettled_funding_quote_lots: 0,
            initial_margin_quote_lots: 119_924_280,
            maintenance_margin_quote_lots: 59_962_140,
            cancel_margin_quote_lots: 83_946_996,
            backstop_margin_quote_lots: 23_984_856,
            high_risk_margin_quote_lots: 11_992_428,
        }
    }

    /// A market's prices with a book on both sides, as Hawkeye would return them: built with
    /// Phoenix's own type, so the bytes are Phoenix's layout.
    pub(crate) fn bbo_return() -> ViewBboReturn {
        ViewBboReturn {
            magic: BBO_MAGIC,
            version: HAWKEYE_RETURN_VERSION,
            flags: 0b11,
            _padding: [0; 5],
            best_bid_ticks: 16_409,
            best_ask_ticks: 16_411,
            mark_price_ticks: 16_410,
            index_price_ticks: 16_405,
            mark_price_last_updated_slot: 466_314_628,
            index_price_last_updated_slot: 466_314_627,
        }
    }

    /// What this module reads from `view`, field by field.
    pub(crate) fn expected_prices(view: &ViewBboReturn) -> Prices {
        Prices {
            best_bid: view.best_bid_ticks(),
            best_ask: view.best_ask_ticks(),
            mark_price: view.mark_price_ticks,
            index_price: view.index_price_ticks,
            mark_price_slot: view.mark_price_last_updated_slot,
            index_price_slot: view.index_price_last_updated_slot,
        }
    }

    /// What this module reads from `view`, field by field.
    pub(crate) fn expected_margin(view: &ViewMarginReturn) -> Margin {
        Margin {
            position_count: view.position_count,
            risk_state: view.risk_state,
            risk_tier: view.risk_tier,
            is_liquidatable: view.is_liquidatable == 1,
            collateral: view.collateral_quote_lots,
            effective_collateral: view.effective_collateral_quote_lots,
            free_collateral: view.free_collateral_quote_lots,
            withdrawable: view.withdrawable_collateral_quote_lots,
            initial: view.initial_margin_quote_lots,
            maintenance: view.maintenance_margin_quote_lots,
            cancel: view.cancel_margin_quote_lots,
            backstop: view.backstop_margin_quote_lots,
            high_risk: view.high_risk_margin_quote_lots,
            unrealized_pnl: view.unrealized_pnl_quote_lots,
            discounted_unrealized_pnl: view.discounted_unrealized_pnl_quote_lots,
            unsettled_funding: view.unsettled_funding_quote_lots,
        }
    }

    /// What this module reads from `view`, field by field.
    pub(crate) fn expected_asset(view: &ViewAssetReturn) -> AssetMargin {
        AssetMargin {
            asset_id: view.asset_id,
            has_position_or_orders: view.has_position_or_orders == 1,
            risk_state: view.risk_state,
            risk_tier: view.risk_tier,
            base_lots: view.base_lots,
            virtual_quote_lots: view.virtual_quote_lots,
            mark_price_ticks: view.mark_price_ticks,
            entry_price: view.entry_price_quote_lots_per_base_lot,
            position_value: view.position_value_quote_lots,
            unrealized_pnl: view.unrealized_pnl_quote_lots,
            discounted_unrealized_pnl: view.discounted_unrealized_pnl_quote_lots,
            unsettled_funding: view.unsettled_funding_quote_lots,
            initial: view.initial_margin_quote_lots,
            maintenance: view.maintenance_margin_quote_lots,
            cancel: view.cancel_margin_quote_lots,
            backstop: view.backstop_margin_quote_lots,
            high_risk: view.high_risk_margin_quote_lots,
        }
    }

    fn bytes<T: Pod>(view: &T) -> Vec<u8> {
        bytemuck::bytes_of(view).to_vec()
    }

    /// Asserts that each field of our layout sits where Phoenix's field of that name does.
    macro_rules! same_offsets {
        ($ours:ty, $phoenixs:ty, $($field:ident => $theirs:ident),+ $(,)?) => {
            $(
                assert_eq!(
                    offset_of!($ours, $field),
                    offset_of!($phoenixs, $theirs),
                    stringify!($field)
                );
            )+
        };
    }

    #[test]
    fn the_margin_layout_is_phoenixs() {
        assert_eq!(size_of::<MarginLayout>(), size_of::<ViewMarginReturn>());
        assert_eq!(size_of::<MarginLayout>(), 112);
        assert_eq!(align_of::<MarginLayout>(), 1);
        assert_eq!(MARGIN_VERSION_AT, offset_of!(ViewMarginReturn, version));
        same_offsets!(MarginLayout, ViewMarginReturn,
            magic => magic,
            version => version,
            position_count => position_count,
            risk_state => risk_state,
            risk_tier => risk_tier,
            is_liquidatable => is_liquidatable,
            collateral => collateral_quote_lots,
            effective_collateral => effective_collateral_quote_lots,
            free_collateral => free_collateral_quote_lots,
            withdrawable => withdrawable_collateral_quote_lots,
            initial => initial_margin_quote_lots,
            maintenance => maintenance_margin_quote_lots,
            cancel => cancel_margin_quote_lots,
            backstop => backstop_margin_quote_lots,
            high_risk => high_risk_margin_quote_lots,
            unrealized_pnl => unrealized_pnl_quote_lots,
            discounted_unrealized_pnl => discounted_unrealized_pnl_quote_lots,
            unsettled_funding => unsettled_funding_quote_lots,
        );
    }

    #[test]
    fn the_asset_layout_is_phoenixs() {
        assert_eq!(size_of::<AssetLayout>(), size_of::<ViewAssetReturn>());
        assert_eq!(size_of::<AssetLayout>(), 128);
        assert_eq!(align_of::<AssetLayout>(), 1);
        assert_eq!(ASSET_VERSION_AT, offset_of!(ViewAssetReturn, version));
        same_offsets!(AssetLayout, ViewAssetReturn,
            magic => magic,
            asset_id => asset_id,
            version => version,
            has_position_or_orders => has_position_or_orders,
            risk_state => risk_state,
            risk_tier => risk_tier,
            base_lots => base_lots,
            virtual_quote_lots => virtual_quote_lots,
            mark_price_ticks => mark_price_ticks,
            entry_price => entry_price_quote_lots_per_base_lot,
            position_value => position_value_quote_lots,
            unrealized_pnl => unrealized_pnl_quote_lots,
            discounted_unrealized_pnl => discounted_unrealized_pnl_quote_lots,
            unsettled_funding => unsettled_funding_quote_lots,
            initial => initial_margin_quote_lots,
            maintenance => maintenance_margin_quote_lots,
            cancel => cancel_margin_quote_lots,
            backstop => backstop_margin_quote_lots,
            high_risk => high_risk_margin_quote_lots,
        );
    }

    #[test]
    fn the_prices_layout_is_phoenixs() {
        assert_eq!(size_of::<BboLayout>(), size_of::<ViewBboReturn>());
        assert_eq!(size_of::<BboLayout>(), 64);
        assert_eq!(BBO_RETURN_LEN, 64);
        assert_eq!(align_of::<BboLayout>(), 1);
        assert_eq!(BBO_VERSION_AT, offset_of!(ViewBboReturn, version));
        same_offsets!(BboLayout, ViewBboReturn,
            magic => magic,
            version => version,
            flags => flags,
            padding => _padding,
            best_bid => best_bid_ticks,
            best_ask => best_ask_ticks,
            mark_price => mark_price_ticks,
            index_price => index_price_ticks,
            mark_price_slot => mark_price_last_updated_slot,
            index_price_slot => index_price_last_updated_slot,
        );
    }

    #[test]
    fn the_magics_and_version_are_phoenixs() {
        // Phoenix's decoder recognizes each view by its magic.
        let margin = decode_hawkeye_return_data(&bytes(&margin_return())).unwrap();
        assert!(matches!(margin, HawkeyeReturnData::Margin(_)));
        let asset = decode_hawkeye_return_data(&bytes(&asset_return())).unwrap();
        assert!(matches!(asset, HawkeyeReturnData::Asset(_)));
        let bbo = decode_hawkeye_return_data(&bytes(&bbo_return())).unwrap();
        assert_eq!(bbo, HawkeyeReturnData::Bbo(bbo_return()));
        assert_eq!(RETURN_VERSION, HAWKEYE_RETURN_VERSION);
        // The magics Hawkeye returned on the mainnet snapshot.
        assert_eq!(MARGIN_MAGIC, 10_763_422_365_346_899_263);
        assert_eq!(ASSET_MAGIC, 15_805_664_333_550_984_633);
    }

    #[test]
    fn a_prices_view_decodes_field_by_field() {
        let view = bbo_return();
        let decoded = decode_prices(&bytes(&view)).unwrap();
        assert_eq!(decoded, expected_prices(&view));
        assert_eq!(decoded.best_bid, Some(16_409));
        assert_eq!(decoded.best_ask, Some(16_411));
        assert_eq!(decoded.index_price, 16_405);
        assert_eq!(decoded.index_price_slot, 466_314_627);

        // A book with one side, or none: the other side's ticks mean nothing.
        for flags in [0b00, 0b01, 0b10] {
            let view = ViewBboReturn {
                flags,
                best_bid_ticks: u64::MAX,
                best_ask_ticks: u64::MAX,
                ..bbo_return()
            };
            let decoded = decode_prices(&bytes(&view)).unwrap();
            assert_eq!(decoded, expected_prices(&view), "{flags:#b}");
            assert_eq!(decoded.best_bid.is_some(), flags & 1 != 0);
            assert_eq!(decoded.best_ask.is_some(), flags & 2 != 0);
        }

        // Extremes, and an asset without an index price.
        let extreme = ViewBboReturn {
            mark_price_ticks: u64::MAX,
            index_price_ticks: 0,
            mark_price_last_updated_slot: u64::MAX,
            index_price_last_updated_slot: 0,
            ..bbo_return()
        };
        assert_eq!(
            decode_prices(&bytes(&extreme)),
            Ok(expected_prices(&extreme))
        );
    }

    #[test]
    fn a_prices_view_with_an_unknown_flag_is_refused() {
        for flags in [0b100, 0b111, 0x80, u8::MAX] {
            let view = ViewBboReturn {
                flags,
                ..bbo_return()
            };
            assert_eq!(
                decode_prices(&bytes(&view)),
                Err(PhoenixError::UnexpectedReturnData),
                "{flags:#b}"
            );
        }
    }

    #[test]
    fn a_prices_view_of_another_version_or_length_is_refused() {
        for version in [0, 2, u16::MAX] {
            let view = ViewBboReturn {
                version,
                ..bbo_return()
            };
            assert_eq!(
                decode_prices(&bytes(&view)),
                Err(PhoenixError::UnsupportedReturnVersion),
                "{version}"
            );
        }
        let data = bytes(&bbo_return());
        for len in [0, 7, 8, 9, 10, 63] {
            assert_eq!(
                decode_prices(&data[..len]),
                Err(PhoenixError::UnexpectedReturnData),
                "{len}"
            );
        }
        let mut long = data.clone();
        long.push(0);
        assert_eq!(
            decode_prices(&long),
            Err(PhoenixError::UnexpectedReturnData)
        );
        // Another view's data.
        assert_eq!(
            decode_prices(&bytes(&margin_return())),
            Err(PhoenixError::UnexpectedReturnData)
        );
        assert_eq!(
            decode_margin(&data),
            Err(PhoenixError::UnexpectedReturnData)
        );
    }

    #[test]
    fn a_margin_view_decodes_field_by_field() {
        let view = margin_return();
        assert_eq!(decode_margin(&bytes(&view)), Ok(expected_margin(&view)));

        // Extremes of every field, and a liquidatable trader.
        let extreme = ViewMarginReturn {
            position_count: u16::MAX,
            risk_state: u8::MAX,
            risk_tier: 5,
            is_liquidatable: 1,
            collateral_quote_lots: i64::MIN,
            effective_collateral_quote_lots: i64::MIN,
            free_collateral_quote_lots: i64::MAX,
            withdrawable_collateral_quote_lots: u64::MAX,
            initial_margin_quote_lots: u64::MAX,
            maintenance_margin_quote_lots: u64::MAX - 1,
            cancel_margin_quote_lots: 1,
            backstop_margin_quote_lots: 2,
            high_risk_margin_quote_lots: 3,
            unrealized_pnl_quote_lots: i64::MIN,
            discounted_unrealized_pnl_quote_lots: i64::MAX,
            unsettled_funding_quote_lots: -1,
            ..view
        };
        let decoded = decode_margin(&bytes(&extreme)).unwrap();
        assert_eq!(decoded, expected_margin(&extreme));
        assert!(decoded.is_liquidatable);
    }

    #[test]
    fn an_asset_view_decodes_field_by_field() {
        let view = asset_return();
        let decoded = decode_asset(&bytes(&view), 2).unwrap();
        assert_eq!(decoded, expected_asset(&view));
        assert_eq!(decoded.reducing_side(), Some(Side::Bid));

        let long = ViewAssetReturn {
            asset_id: u32::MAX,
            base_lots: i64::MAX,
            position_value_quote_lots: i64::MAX,
            mark_price_ticks: u64::MAX,
            ..view
        };
        let decoded = decode_asset(&bytes(&long), u32::MAX).unwrap();
        assert_eq!(decoded, expected_asset(&long));
        assert_eq!(decoded.reducing_side(), Some(Side::Ask));

        let flat = ViewAssetReturn {
            has_position_or_orders: 0,
            base_lots: 0,
            position_value_quote_lots: 0,
            ..view
        };
        let decoded = decode_asset(&bytes(&flat), 2).unwrap();
        assert!(!decoded.has_position_or_orders);
        assert_eq!(decoded.reducing_side(), None);
    }

    #[test]
    fn an_asset_view_of_another_asset_is_refused() {
        assert_eq!(
            decode_asset(&bytes(&asset_return()), 0),
            Err(PhoenixError::WrongAsset)
        );
    }

    #[test]
    fn another_view_is_refused() {
        // Each view's data under the other's decoder, and data no view sets.
        assert_eq!(
            decode_margin(&bytes(&asset_return())),
            Err(PhoenixError::UnexpectedReturnData)
        );
        assert_eq!(
            decode_asset(&bytes(&margin_return()), 2),
            Err(PhoenixError::UnexpectedReturnData)
        );
        let unknown = ViewMarginReturn {
            magic: MARGIN_MAGIC ^ 1,
            ..margin_return()
        };
        assert_eq!(
            decode_margin(&bytes(&unknown)),
            Err(PhoenixError::UnexpectedReturnData)
        );
    }

    #[test]
    fn another_version_is_refused() {
        for version in [0, 2, u16::MAX] {
            let margin = ViewMarginReturn {
                version,
                ..margin_return()
            };
            assert_eq!(
                decode_margin(&bytes(&margin)),
                Err(PhoenixError::UnsupportedReturnVersion),
                "{version}"
            );
            let asset = ViewAssetReturn {
                version,
                ..asset_return()
            };
            assert_eq!(
                decode_asset(&bytes(&asset), 2),
                Err(PhoenixError::UnsupportedReturnVersion),
                "{version}"
            );
        }
        // A later version may be longer: it is still refused as a version.
        let mut longer = bytes(&ViewMarginReturn {
            version: 2,
            ..margin_return()
        });
        longer.extend_from_slice(&[0; 16]);
        assert_eq!(
            decode_margin(&longer),
            Err(PhoenixError::UnsupportedReturnVersion)
        );
    }

    #[test]
    fn short_or_long_data_is_refused() {
        let margin = bytes(&margin_return());
        let asset = bytes(&asset_return());
        for len in [0, 1, 7, 8, 9, 10, 111] {
            assert_eq!(
                decode_margin(&margin[..len]),
                Err(PhoenixError::UnexpectedReturnData),
                "{len}"
            );
        }
        for len in [0, 8, 12, 13, 14, 127] {
            assert_eq!(
                decode_asset(&asset[..len], 2),
                Err(PhoenixError::UnexpectedReturnData),
                "{len}"
            );
        }
        let mut long = margin.clone();
        long.push(0);
        assert_eq!(
            decode_margin(&long),
            Err(PhoenixError::UnexpectedReturnData)
        );
        let mut long = asset.clone();
        long.extend_from_slice(&[0; 8]);
        assert_eq!(
            decode_asset(&long, 2),
            Err(PhoenixError::UnexpectedReturnData)
        );
    }

    #[test]
    fn a_flag_other_than_zero_or_one_is_refused() {
        let margin = ViewMarginReturn {
            is_liquidatable: 2,
            ..margin_return()
        };
        assert_eq!(
            decode_margin(&bytes(&margin)),
            Err(PhoenixError::UnexpectedReturnData)
        );
        let asset = ViewAssetReturn {
            has_position_or_orders: 0xFF,
            ..asset_return()
        };
        assert_eq!(
            decode_asset(&bytes(&asset), 2),
            Err(PhoenixError::UnexpectedReturnData)
        );
    }

    #[test]
    fn off_chain_there_is_no_return_data() {
        // Pinocchio's host build has no return data: the readers refuse to guess.
        let env = crate::env::Syscalls;
        assert_eq!(read_margin(&env), Err(PhoenixError::MissingReturnData));
        assert_eq!(read_asset(&env, 2), Err(PhoenixError::MissingReturnData));
        assert_eq!(read_prices(&env), Err(PhoenixError::MissingReturnData));
    }

    fn sol_long() -> AssetMargin {
        AssetMargin {
            asset_id: 0,
            base_lots: 1_423,
            position_value: 998_803_700,
            ..expected_asset(&asset_return())
        }
    }

    #[test]
    fn health_takes_phoenixs_figures_one_micro_dollar_per_quote_lot() {
        let margin = expected_margin(&margin_return());
        let eth_short = expected_asset(&asset_return());
        let health = trading_health(&margin, &[eth_short, sol_long()]).unwrap();
        assert_eq!(health.equity(), Usd::from_micros(998_174_031));
        assert_eq!(health.maintenance(), Usd::from_micros(79_938_214));
        assert_eq!(health.initial(), Usd::from_micros(159_876_428));
        // A short's value is negative; its notional is not.
        assert_eq!(
            health.notional(),
            Usd::from_micros(2_998_107_000 + 998_803_700)
        );
        assert_eq!(health.withdrawable(), Usd::from_micros(838_297_603));
    }

    /// A view of a market where the trader has nothing.
    fn flat() -> AssetMargin {
        AssetMargin {
            has_position_or_orders: false,
            base_lots: 0,
            virtual_quote_lots: 0,
            position_value: 0,
            ..sol_long()
        }
    }

    #[test]
    fn health_without_positions_has_no_notional() {
        let margin = Margin {
            position_count: 0,
            initial: 0,
            maintenance: 0,
            ..expected_margin(&margin_return())
        };
        let health = trading_health(&margin, &[]).unwrap();
        assert_eq!(health.notional(), Usd::ZERO);
        assert_eq!(health.maintenance(), Usd::ZERO);
        // Flat assets add nothing.
        assert_eq!(trading_health(&margin, &[flat()]).unwrap(), health);
    }

    #[test]
    fn the_views_must_cover_every_position_and_order() {
        let margin = expected_margin(&margin_return());
        let eth_short = expected_asset(&asset_return());
        // Two markets held, one seen: the other is a market the configuration does not pin.
        for assets in [&[eth_short][..], &[eth_short, flat()], &[]] {
            assert_eq!(
                trading_health(&margin, assets),
                Err(PhoenixError::UnpinnedPosition.into()),
                "{assets:?}"
            );
        }
        assert!(trading_health(&margin, &[flat(), eth_short, sol_long()]).is_ok());
        // Views that see more than the margin counts are refused too.
        let one = Margin {
            position_count: 1,
            ..margin
        };
        assert_eq!(
            trading_health(&one, &[eth_short, sol_long()]),
            Err(PhoenixError::UnpinnedPosition.into())
        );
        // A market with resting orders and no position counts, as Phoenix counts it, and
        // adds margin but no notional.
        let orders_only = AssetMargin {
            has_position_or_orders: true,
            ..flat()
        };
        let health = trading_health(&one, &[orders_only]).unwrap();
        assert_eq!(health.notional(), Usd::ZERO);
        assert_eq!(health.initial(), Usd::from_micros(159_876_428));
    }

    #[test]
    fn negative_equity_is_kept() {
        let margin = Margin {
            position_count: 1,
            effective_collateral: -5,
            withdrawable: 0,
            ..expected_margin(&margin_return())
        };
        let health = trading_health(&margin, &[sol_long()]).unwrap();
        assert_eq!(health.equity(), Usd::from_micros(-5));
        let margin = Margin {
            effective_collateral: i64::MIN,
            ..margin
        };
        let health = trading_health(&margin, &[sol_long()]).unwrap();
        assert_eq!(health.equity(), Usd::from_micros(i64::MIN));
    }

    #[test]
    fn values_beyond_the_money_type_are_refused() {
        let base = Margin {
            position_count: 0,
            ..expected_margin(&margin_return())
        };
        let too_large = u64::try_from(i64::MAX).unwrap() + 1;
        for margin in [
            Margin {
                withdrawable: too_large,
                ..base
            },
            Margin {
                initial: u64::MAX,
                ..base
            },
            Margin {
                maintenance: too_large,
                ..base
            },
        ] {
            assert_eq!(
                trading_health(&margin, &[]),
                Err(PhoenixError::ValueOutOfRange.into()),
                "{margin:?}"
            );
        }
        // The largest values that fit are kept.
        let fits = Margin {
            withdrawable: too_large - 1,
            initial: too_large - 1,
            maintenance: too_large - 1,
            ..base
        };
        let health = trading_health(&fits, &[]).unwrap();
        assert_eq!(health.maintenance(), Usd::from_micros(i64::MAX));
        // Two positions that each fit but together do not.
        let huge = AssetMargin {
            position_value: i64::MIN,
            ..sol_long()
        };
        let one = Margin {
            position_count: 1,
            ..base
        };
        assert_eq!(
            trading_health(&one, &[huge]),
            Err(PhoenixError::ValueOutOfRange.into())
        );
        let half = AssetMargin {
            position_value: i64::MAX / 2 + 1,
            ..sol_long()
        };
        let two = Margin {
            position_count: 2,
            ..base
        };
        assert_eq!(
            trading_health(
                &two,
                &[
                    half,
                    AssetMargin {
                        asset_id: 1,
                        ..half
                    }
                ]
            ),
            Err(PhoenixError::ValueOutOfRange.into())
        );
        let health = trading_health(&one, &[half]).unwrap();
        assert_eq!(health.notional(), Usd::from_micros(i64::MAX / 2 + 1));
    }

    #[test]
    fn a_quote_lot_is_one_micro_dollar() {
        // Phoenix's collateral token has USDC's six decimals, one for one (Ember), and a
        // quote lot is its smallest unit: the fork test checks a deposit of n base units
        // adds n quote lots.
        assert_eq!(QUOTE_LOT_IN_MICROS, (1, 1));
        for rounding in [Rounding::Down, Rounding::Up] {
            assert_eq!(usd(1, rounding), Ok(Usd::from_micros(1)));
            assert_eq!(usd(-1, rounding), Ok(Usd::from_micros(-1)));
            assert_eq!(
                usd(i128::from(i64::MIN), rounding),
                Ok(Usd::from_micros(i64::MIN))
            );
            assert_eq!(
                usd(i128::from(i64::MAX) + 1, rounding),
                Err(PhoenixError::ValueOutOfRange)
            );
        }
    }

    #[test]
    fn scaling_rounds_in_the_direction_asked() {
        // At a scale other than one: two quote lots per micro-dollar.
        assert_eq!(scale(7, 1, 2, Rounding::Down), Some(3));
        assert_eq!(scale(7, 1, 2, Rounding::Up), Some(4));
        assert_eq!(scale(-7, 1, 2, Rounding::Down), Some(-4));
        assert_eq!(scale(-7, 1, 2, Rounding::Up), Some(-3));
        assert_eq!(scale(8, 1, 2, Rounding::Up), Some(4));
        assert_eq!(scale(8, 1, 2, Rounding::Down), Some(4));
        // Three micro-dollars per ten quote lots.
        assert_eq!(scale(11, 3, 10, Rounding::Down), Some(3));
        assert_eq!(scale(11, 3, 10, Rounding::Up), Some(4));
        // Overflow and bad divisors.
        assert_eq!(scale(i128::MAX, 2, 1, Rounding::Down), None);
        assert_eq!(scale(i128::MIN, 1, 1, Rounding::Up), None);
        assert_eq!(scale(1, 1, 0, Rounding::Down), None);
        assert_eq!(scale(1, 1, -1, Rounding::Down), None);
    }
}
