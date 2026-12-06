//! Phoenix perpetuals on the fork: prices tests can move, a trader's margin as Phoenix
//! computes it, and trader accounts that trade and are liquidated ([`PhoenixTrader`]).
//!
//! Phoenix keeps each market's price state in the `PerpAssetMap`: the mark price it
//! values positions at and the parts it derives it from (each oracle's spot and perp
//! prices, the book's mid, best bid and ask, and last trade), each stamped with the slot
//! it was seen at, and the times the oracles last answered. Its risk checks refuse a
//! market whose parts are older than their thresholds (50 slots for the oracles on
//! mainnet), so this module moves a market's whole price state together, as Phoenix's
//! price keepers would. Offsets come from Phoenix's published account views
//! (`phoenix-rise-accounts`), and each market is matched to them byte for byte before it
//! is written.
//!
//! Orders match against a market's book and its market makers' splines, ladders of quotes
//! that lapse within seconds unless their makers update them. The fork keeps each ladder
//! with the market's price state: as old beside the mark price as it was, and moved with
//! the price (`splines`).

use std::{iter, mem::size_of, ops::Range};

use bytemuck::Pod;
use phoenix_rise_accounts::orderbook::{Orderbook, OrderbookEntryRef};
use phoenix_rise_accounts::perp_asset_map::{
    MarkPrice as Mark, PerpAssetMap, PerpAssetMetadataEntry, PriceComponent, TicksAtSlot,
};
use phoenix_rise_ix::hawkeye::{
    HawkeyeBboViewAccounts, HawkeyeTraderViewAccounts, ViewBboReturn, ViewMarginReturn,
    create_hawkeye_view_bbo_ix, create_hawkeye_view_margin_ix, decode_hawkeye_return,
};
use phoenix_rise_ix::types::Instruction;
use phoenix_rise_math::Ticks;
use solana_compute_budget_interface::ComputeBudgetInstruction;

use crate::{Account, Address, Fork, ForkError, SLOT_MILLIS, Scale};

mod exchange;
mod instructions;
mod queue;
mod splines;
mod trading;

pub use phoenix_rise_accounts::trader::TraderCapabilityFlags;
pub use phoenix_rise_ix::types::Side;
pub use trading::{PhoenixTrader, Withdrawal, WithdrawalLimits};

/// Phoenix Eternal, the exchange, in `fork/accounts.toml`.
const ETERNAL: &str = "phoenix_eternal";
/// Phoenix's `GlobalConfig`, the exchange's settings, in `fork/accounts.toml`.
const GLOBAL_CONFIG: &str = "phoenix.global_config";
/// The seed of a market's splines account, a program address of Phoenix's for the
/// market's order book.
const SPLINES_SEED: &[u8] = b"spline";

/// The `PerpAssetMap`: a 48-byte header, then 1024 slots of 1584 bytes, each a symbol
/// of 16 bytes and the market's metadata, which opens with its price state.
const HEADER_LEN: usize = 48;
const ENTRY_LEN: usize = 1584;
const SYMBOL_LEN: usize = 16;
const MAX_ASSETS: usize = 1024;
const MAP_LEN: usize = HEADER_LEN + ENTRY_LEN * MAX_ASSETS;
/// Where a market's price state sits in its slot, and its size.
const PRICE_AT: usize = SYMBOL_LEN;
const PRICE_LEN: usize = size_of::<PriceComponent>();

/// Hawkeye's views take more than the default compute budget, within a transaction's
/// maximum: the margin view walks every position of a trader, and the BBO view a market's
/// book and splines.
const VIEW_COMPUTE_UNITS: u32 = 1_400_000;

/// A perp market's mark price.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarkPrice {
    /// The market's symbol (`ETH`).
    pub symbol: String,
    /// The price in the market's ticks.
    pub ticks: u64,
    /// The slot it was set at.
    pub slot: u64,
    /// The slot of the oldest oracle price that is written (spot prices with ticks):
    /// Phoenix's freshness rules age from the oracles, which may lag the mark price by a
    /// few slots. `None` if no oracle has written a price.
    pub oracle_slot: Option<u64>,
}

/// A perp market of Phoenix: see [`Phoenix::market`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PhoenixMarket {
    /// Its symbol (`ETH`).
    pub symbol: String,
    /// Phoenix's id for its asset, by which traders' positions are kept.
    pub asset_id: u32,
    /// Its order book.
    pub orderbook: Address,
    /// Its splines account, which orders match against along with the book.
    pub splines: Address,
    /// A base lot is 10^-`base_lot_decimals` of the asset.
    pub base_lot_decimals: i8,
    /// A tick in quote lots per base lot: a price of `ticks` is `ticks × tick_size` quote
    /// lots (millionths of a dollar) per base lot.
    pub tick_size: u64,
}

/// An order resting on a market's book: see [`Phoenix::resting_orders`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RestingOrder {
    /// The side it rests on: a bid buys, an ask sells.
    pub side: Side,
    /// Its price, in the market's ticks.
    pub ticks: u64,
    /// What is left of it, in base lots.
    pub lots: u64,
}

/// Phoenix on a [`Fork`]: see [`Fork::phoenix`].
pub struct Phoenix<'a> {
    fork: &'a mut Fork,
}

impl<'a> Phoenix<'a> {
    pub(crate) fn new(fork: &'a mut Fork) -> Self {
        Self { fork }
    }

    /// The mark price of every active perp market, in the map's order.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `PerpAssetMap` is not what Phoenix's views read.
    pub fn mark_prices(&self) -> Result<Vec<MarkPrice>, ForkError> {
        let (_, account) = self.asset_map()?;
        Ok(price_slots(&account.data)?
            .iter()
            .map(PriceSlot::mark_price)
            .collect())
    }

    /// The mark price of one market, by symbol (`ETH`).
    ///
    /// # Errors
    ///
    /// [`ForkError::UnknownName`] if no active market has this symbol, and
    /// [`ForkError::Layout`] if the `PerpAssetMap` is not what Phoenix's views read.
    pub fn mark_price(&self, symbol: &str) -> Result<MarkPrice, ForkError> {
        self.mark_prices()?
            .into_iter()
            .find(|price| price.symbol == symbol)
            .ok_or_else(|| ForkError::UnknownName(format!("Phoenix market {symbol}")))
    }

    /// The perp market `symbol`, as Phoenix's `PerpAssetMap` lists it, with the accounts
    /// that trading on it names.
    ///
    /// # Errors
    ///
    /// [`ForkError::UnknownName`] if no active market has this symbol,
    /// [`ForkError::Unsupported`] if the snapshot does not carry its book or splines, and
    /// [`ForkError::Layout`] if the `PerpAssetMap` is not what Phoenix's views read.
    pub fn market(&self, symbol: &str) -> Result<PhoenixMarket, ForkError> {
        let (_, account) = self.asset_map()?;
        let map = PerpAssetMap::try_from_account_bytes(&account.data)
            .map_err(|error| layout("phoenix.perp_asset_map", error))?;
        let entry = map
            .iter()
            .find_map(|entry| match entry {
                Ok(entry) if entry.symbol.as_str() != symbol => None,
                found => Some(found),
            })
            .ok_or_else(|| ForkError::UnknownName(format!("Phoenix market {symbol}")))?
            .map_err(|error| layout("phoenix.perp_asset_map", error))?;
        let params = entry.metadata.static_market_params();

        let program = self.fork.address(ETERNAL)?;
        let orderbook = Address::new_from_array(params.market_account);
        let splines = splines_of(&orderbook, &program);
        for (part, address) in [("order book", orderbook), ("splines", splines)] {
            let loaded = self
                .fork
                .account(&address)
                .is_some_and(|account| account.owner == program);
            if !loaded {
                return Err(ForkError::Unsupported(format!(
                    "the snapshot does not carry the {symbol} market's {part} ({address}): \
                     add it to fork/accounts.toml"
                )));
            }
        }
        Ok(PhoenixMarket {
            symbol: symbol.to_owned(),
            asset_id: params.asset_id(),
            orderbook,
            splines,
            base_lot_decimals: params.base_lot_decimals,
            tick_size: params.tick_size.as_inner(),
        })
    }

    /// The orders resting on `symbol`'s book, as Phoenix's view reads them: its bids, then
    /// its asks, each side best first. The market makers' splines quote besides them.
    ///
    /// # Errors
    ///
    /// As [`Phoenix::market`], and [`ForkError::Layout`] if the book is not what Phoenix's
    /// views read.
    pub fn resting_orders(&self, symbol: &str) -> Result<Vec<RestingOrder>, ForkError> {
        let market = self.market(symbol)?;
        let name = format!("the {symbol} market's book");
        let account = self
            .fork
            .account(&market.orderbook)
            .ok_or_else(|| layout(&name, "the account does not exist"))?;
        let book = Orderbook::try_from_account_bytes(&account.data)
            .map_err(|error| layout(&name, error))?;
        let resting = |side: Side| {
            move |order: OrderbookEntryRef<'_>| RestingOrder {
                side,
                ticks: order.price_in_ticks().as_inner(),
                lots: order.num_base_lots_remaining().as_inner(),
            }
        };
        Ok(book
            .bid_orders()
            .map(resting(Side::Bid))
            .chain(book.ask_orders().map(resting(Side::Ask)))
            .collect())
    }

    /// Moves every market's price by `scale`: its mark price and each part of it, which
    /// [`Phoenix::restamp`] first brings to the current slot, and the mid price of each of
    /// its market makers' splines, as each market maker centres its ladder of quotes on the
    /// moved price. The book's resting orders stay where they are: a move past them leaves
    /// the book crossed with the moved quotes until [`Phoenix::uncross`] matches them, as
    /// takers and Phoenix's uncross crank do on mainnet.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `PerpAssetMap` or a market's splines are not what
    /// Phoenix's views read, and [`ForkError::OutOfRange`] if a price leaves what Phoenix
    /// represents. Either way, nothing changes.
    pub fn scale_mark_prices(&mut self, scale: Scale) -> Result<(), ForkError> {
        self.update(|_| true, Some(scale))
    }

    /// Moves one market's price by `scale`, as [`Phoenix::scale_mark_prices`] moves
    /// every market's.
    ///
    /// # Errors
    ///
    /// [`ForkError::UnknownName`] if no active market has this symbol, and otherwise as
    /// [`Phoenix::scale_mark_prices`].
    pub fn scale_mark_price(&mut self, symbol: &str, scale: Scale) -> Result<(), ForkError> {
        self.mark_price(symbol)?;
        self.update(|market| market == symbol, Some(scale))
    }

    /// Brings every market's price state to the current slot, keeping its prices and how
    /// much older than its mark price each part is: Phoenix's price keepers kept
    /// publishing the same prices. Each of its market makers' splines stays as much older
    /// than the mark price as it was: a ladder of quotes that was live keeps quoting, as its
    /// market maker kept updating it, and one that had lapsed stays lapsed.
    ///
    /// # Errors
    ///
    /// [`ForkError::Layout`] if the `PerpAssetMap` or a market's splines are not what
    /// Phoenix's views read; then nothing changes.
    pub fn restamp(&mut self) -> Result<(), ForkError> {
        self.update(|_| true, None)
    }

    /// A trader's margin as Phoenix computes it: Hawkeye's `ViewMargin`, simulated.
    ///
    /// # Errors
    ///
    /// [`ForkError::Transaction`] if the view fails, and [`ForkError::Layout`] if what it
    /// returns is not a margin view.
    pub fn margin(&self, trader: Address) -> Result<ViewMarginReturn, ForkError> {
        self.view(self.margin_ix(trader)?, "view_margin")
    }

    /// Hawkeye's `ViewMargin` of `trader`, as an instruction to send: it sets the trader's
    /// margin as its return data.
    ///
    /// # Errors
    ///
    /// [`ForkError::UnknownName`] if the snapshot lacks one of Phoenix's accounts.
    pub fn margin_view(&self, trader: Address) -> Result<crate::Instruction, ForkError> {
        Ok(self.margin_ix(trader)?.into())
    }

    fn margin_ix(&self, trader: Address) -> Result<Instruction, ForkError> {
        Ok(create_hawkeye_view_margin_ix(HawkeyeTraderViewAccounts {
            phoenix_program_id: self.fork.address(ETERNAL)?,
            global_config: self.fork.address(GLOBAL_CONFIG)?,
            global_trader_index: vec![self.fork.address("phoenix.global_trader_index")?],
            active_trader_buffer: vec![self.fork.address("phoenix.active_trader_buffer")?],
            perp_asset_map: self.fork.address("phoenix.perp_asset_map")?,
            trader,
        }))
    }

    /// A market's best bid and ask, mark price and index price as Phoenix reports them:
    /// Hawkeye's `ViewBbo`, simulated. It costs about 300,000 compute units.
    ///
    /// # Errors
    ///
    /// [`ForkError::Transaction`] if the view fails, and [`ForkError::Layout`] if what it
    /// returns is not a BBO view.
    pub fn bbo(&self, market: &PhoenixMarket) -> Result<ViewBboReturn, ForkError> {
        let view = create_hawkeye_view_bbo_ix(HawkeyeBboViewAccounts {
            phoenix_program_id: self.fork.address(ETERNAL)?,
            global_config: self.fork.address(GLOBAL_CONFIG)?,
            global_trader_index: vec![self.fork.address("phoenix.global_trader_index")?],
            active_trader_buffer: vec![self.fork.address("phoenix.active_trader_buffer")?],
            perp_asset_map: self.fork.address("phoenix.perp_asset_map")?,
            orderbook: market.orderbook,
            spline_collection: market.splines,
        });
        self.view(view, "view_bbo")
    }

    /// Simulates one of Hawkeye's views, and decodes what it returns as a `kind`.
    fn view<T: Pod>(&self, view: Instruction, kind: &'static str) -> Result<T, ForkError> {
        if view.program_id != self.fork.address("phoenix_hawkeye")? {
            return Err(layout(
                "phoenix_hawkeye",
                "the view targets another program id",
            ));
        }
        let budget = ComputeBudgetInstruction::set_compute_unit_limit(VIEW_COMPUTE_UNITS);
        let receipt = self.fork.simulate(&[budget, view.into()])?;
        let (program, data) = receipt
            .return_data
            .ok_or_else(|| layout("phoenix_hawkeye", "the view returned nothing"))?;
        if program != self.fork.address("phoenix_hawkeye")? {
            return Err(layout(
                "phoenix_hawkeye",
                "another program set the return data",
            ));
        }
        decode_hawkeye_return(&data, kind).map_err(|error| layout("phoenix_hawkeye", error))
    }

    fn asset_map(&self) -> Result<(Address, Account), ForkError> {
        let address = self.fork.address("phoenix.perp_asset_map")?;
        let account = self
            .fork
            .account(&address)
            .ok_or_else(|| layout("phoenix.perp_asset_map", "the account does not exist"))?;
        if account.owner != self.fork.address(ETERNAL)? {
            return Err(layout("phoenix.perp_asset_map", "not owned by Phoenix"));
        }
        Ok((address, account))
    }

    /// Phoenix's accounts that most of its instructions name.
    fn exchange(&self) -> Result<instructions::Exchange, ForkError> {
        Ok(instructions::Exchange {
            program: self.fork.address(ETERNAL)?,
            global_config: self.fork.address(GLOBAL_CONFIG)?,
            perp_asset_map: self.fork.address("phoenix.perp_asset_map")?,
            global_trader_index: self.fork.address("phoenix.global_trader_index")?,
            active_trader_buffer: self.fork.address("phoenix.active_trader_buffer")?,
        })
    }

    /// Restamps every market `select` picks and moves its prices by `scale`, its market
    /// makers' splines with them where the snapshot carries them, then writes each account
    /// once, so that an error leaves them as they were.
    fn update(
        &mut self,
        select: impl Fn(&str) -> bool,
        scale: Option<Scale>,
    ) -> Result<(), ForkError> {
        let slot = self.fork.clock().slot;
        let program = self.fork.address(ETERNAL)?;
        let (address, mut account) = self.asset_map()?;
        let mut quotes = Vec::new();
        for mut market in price_slots(&account.data)? {
            if !select(&market.symbol) {
                continue;
            }
            let age = restamp(&mut market.price, slot).map_err(|reason| {
                layout(
                    "phoenix.perp_asset_map",
                    format!("{}: {reason}", market.symbol),
                )
            })?;
            if let Some(scale) = scale {
                rescale(&mut market.price.mark_price, scale, &market.symbol)?;
            }
            write_price(&mut account.data, market.start, &market.price)?;
            let splines = splines_of(&market.orderbook, &program);
            if let Some(mut ladders) = self
                .fork
                .account(&splines)
                .filter(|ladders| ladders.owner == program)
            {
                splines::requote(&mut ladders.data, age, scale, &market.symbol)?;
                quotes.push((splines, ladders));
            }
        }
        self.fork.set_account(address, account)?;
        for (address, ladders) in quotes {
            self.fork.set_account(address, ladders)?;
        }
        Ok(())
    }
}

/// The slot of an active perp market in the `PerpAssetMap`: its symbol, where it starts,
/// its price state, and its order book.
struct PriceSlot {
    symbol: String,
    start: usize,
    price: PriceComponent,
    orderbook: Address,
}

impl PriceSlot {
    fn mark_price(&self) -> MarkPrice {
        let mark = self.price.mark_price.price;
        MarkPrice {
            symbol: self.symbol.clone(),
            ticks: mark.ticks.as_inner(),
            slot: mark.slot,
            oracle_slot: self
                .price
                .mark_price
                .spot_price_component
                .last_exchange_spot_price
                .iter()
                .filter(|price| price.ticks.as_inner() != 0)
                .map(|price| price.slot)
                .min(),
        }
    }
}

/// The active perp markets, as Phoenix's own view of the account decodes them, each
/// matched byte for byte to the slot that holds it, so that writes land where the
/// program reads.
fn price_slots(data: &[u8]) -> Result<Vec<PriceSlot>, ForkError> {
    if data.len() != MAP_LEN {
        return Err(layout(
            "phoenix.perp_asset_map",
            format!("{} bytes, not {MAP_LEN}", data.len()),
        ));
    }
    let map = PerpAssetMap::try_from_account_bytes(data)
        .map_err(|error| layout("phoenix.perp_asset_map", error))?;
    let slots = usize::try_from(map.slots_used())
        .map_err(|error| layout("phoenix.perp_asset_map", error))?;
    // The view yields entries in slot order, skipping tombstoned and spot slots.
    let mut next = 0;
    map.iter()
        .map(|entry| {
            let entry = entry.map_err(|error| layout("phoenix.perp_asset_map", error))?;
            let (slot, start) = find_slot(data, &entry, next, slots)?;
            next = slot.saturating_add(1);
            price_slot(data, start, &entry)
        })
        .collect()
}

/// The first slot from `from` that holds `entry` byte for byte, and where it starts.
/// (An entry's `map_index` is a stable id, not its slot.)
fn find_slot(
    data: &[u8],
    entry: &PerpAssetMetadataEntry,
    from: usize,
    slots: usize,
) -> Result<(usize, usize), ForkError> {
    let symbol = entry.symbol.as_bytes();
    let metadata = entry.metadata.as_bytes();
    (from..slots)
        .find_map(|slot| {
            let start = slot.checked_mul(ENTRY_LEN)?.checked_add(HEADER_LEN)?;
            let raw_symbol = data.get(start..start.checked_add(SYMBOL_LEN)?)?;
            let raw_metadata =
                data.get(start.checked_add(SYMBOL_LEN)?..start.checked_add(ENTRY_LEN)?)?;
            let symbol_matches = raw_symbol.get(..symbol.len()) == Some(symbol)
                && raw_symbol.get(symbol.len()).is_none_or(|byte| *byte == 0);
            (symbol_matches && raw_metadata == metadata).then_some((slot, start))
        })
        .ok_or_else(|| {
            layout(
                "phoenix.perp_asset_map",
                format!("no slot holds {} as decoded", entry.symbol.as_str()),
            )
        })
}

/// The market in the slot at `start`, its price state read where this module writes it
/// and checked against the view's.
fn price_slot(
    data: &[u8],
    start: usize,
    entry: &PerpAssetMetadataEntry,
) -> Result<PriceSlot, ForkError> {
    let symbol = entry.symbol.as_str();
    let bytes = price_range(start)
        .and_then(|range| data.get(range))
        .ok_or_else(|| layout("phoenix.perp_asset_map", "a price state is out of bounds"))?;
    if bytes != bytemuck::bytes_of(entry.metadata.oracle_price()) {
        return Err(layout(
            "phoenix.perp_asset_map",
            format!("the price state of {symbol} is not at the expected offset"),
        ));
    }
    let price = bytemuck::try_pod_read_unaligned(bytes)
        .map_err(|error| layout("phoenix.perp_asset_map", error))?;
    Ok(PriceSlot {
        symbol: symbol.to_owned(),
        start,
        price,
        orderbook: Address::new_from_array(entry.metadata.static_market_params().market_account),
    })
}

fn price_range(start: usize) -> Option<Range<usize>> {
    let from = start.checked_add(PRICE_AT)?;
    Some(from..from.checked_add(PRICE_LEN)?)
}

fn write_price(data: &mut [u8], start: usize, price: &PriceComponent) -> Result<(), ForkError> {
    price_range(start)
        .and_then(|range| data.get_mut(range))
        .ok_or_else(|| layout("phoenix.perp_asset_map", "a price state is out of bounds"))?
        .copy_from_slice(bytemuck::bytes_of(price));
    Ok(())
}

/// Moves every stamp of `price` forward by the age of its mark price at `slot`: the mark
/// price is then set at `slot`, and each part is as much older than it as it was. The
/// oracles' answer times, in milliseconds, move at mainnet's pace. Unset stamps (zero)
/// stay unset. Returns the age, the slots each stamp moved.
fn restamp(price: &mut PriceComponent, slot: u64) -> Result<u64, String> {
    let set_at = price.mark_price.price.slot;
    let slots = slot.checked_sub(set_at).ok_or_else(|| {
        format!("its mark price is set at slot {set_at}, after the clock's {slot}")
    })?;
    let millis = slots
        .checked_mul(SLOT_MILLIS)
        .ok_or_else(|| format!("{slots} slots do not fit in milliseconds"))?;
    let later = |stamp: &mut u64, by: u64| {
        if *stamp != 0 {
            *stamp = stamp
                .checked_add(by)
                .ok_or_else(|| format!("a stamp at {stamp} cannot move {by} later"))?;
        }
        Ok::<_, String>(())
    };

    later(&mut price.price_sequence_number.last_update_slot, slots)?;
    let mark = &mut price.mark_price;
    later(&mut mark.spot_price_component.slot, slots)?;
    for stamp in &mut mark.mark_price_last_validated_slot {
        later(stamp, slots)?;
    }
    for stamp in &mut mark.oracle_last_updated_timestamps {
        later(stamp, millis)?;
    }
    for part in parts(mark) {
        later(&mut part.slot, slots)?;
    }
    Ok(slots)
}

/// The splines account of the market whose order book is `orderbook`: a program address of
/// Phoenix's for the book.
fn splines_of(orderbook: &Address, program: &Address) -> Address {
    Address::find_program_address(&[SPLINES_SEED, orderbook.as_ref()], program).0
}

/// Moves every price of a market's price state by `scale`.
fn rescale(mark: &mut Mark, scale: Scale, symbol: &str) -> Result<(), ForkError> {
    for part in parts(mark) {
        let ticks = scale.apply(part.ticks.as_inner())?;
        part.ticks = Ticks::new_checked(ticks).map_err(|_| {
            ForkError::OutOfRange(format!(
                "{symbol} at {ticks} ticks: Phoenix prices fit in 32 bits"
            ))
        })?;
    }
    Ok(())
}

/// Every price of a market's price state: the mark price, each oracle's spot and perp
/// prices, and the book's mid, best bid and ask, and last trade.
fn parts(mark: &mut Mark) -> impl Iterator<Item = &mut TicksAtSlot> {
    let book = &mut mark.book_price_component;
    iter::once(&mut mark.price)
        .chain(&mut mark.spot_price_component.last_exchange_spot_price)
        .chain(&mut mark.perp_price_component.last_exchange_perp_price)
        .chain([
            &mut book.clamped_book_mid_price,
            &mut book.last_best_bid,
            &mut book.last_best_ask,
            &mut book.last_trade_price,
        ])
}

fn layout(account: &str, reason: impl std::fmt::Display) -> ForkError {
    ForkError::Layout {
        account: account.to_owned(),
        reason: reason.to_string(),
    }
}

/// Writes `value` at `at` in the data of `account`, little-endian, as Phoenix keeps its
/// `u64`s.
fn write_u64(data: &mut [u8], at: usize, value: u64, account: &str) -> Result<(), ForkError> {
    at.checked_add(size_of::<u64>())
        .and_then(|end| data.get_mut(at..end))
        .ok_or_else(|| layout(account, format!("no u64 at byte {at}")))?
        .copy_from_slice(&value.to_le_bytes());
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::mem::offset_of;

    use bytemuck::Zeroable as _;

    use super::*;

    #[test]
    fn the_price_state_opens_each_market_after_its_symbol() {
        // The probe of 2026-12-03 found the mark price's slot here by hand; the views agree.
        let mark_slot_at = PRICE_AT
            + offset_of!(PriceComponent, mark_price)
            + offset_of!(Mark, price)
            + offset_of!(TicksAtSlot, slot);
        assert_eq!(mark_slot_at, 32);
        assert_eq!(PRICE_LEN, 888);
        assert_eq!(MAP_LEN, 1_622_064);
    }

    fn at(slot: u64, ticks: u64) -> TicksAtSlot {
        TicksAtSlot {
            slot,
            ticks: Ticks::new(ticks),
        }
    }

    /// A price state as mainnet keeps one: the mark price set at slot 1000, its parts a
    /// few slots older, one oracle that never answered.
    fn price() -> PriceComponent {
        let mut price = PriceComponent::zeroed();
        price.price_sequence_number.last_update_slot = 1_000;
        let mark = &mut price.mark_price;
        mark.price = at(1_000, 6_895);
        mark.spot_price_component.slot = 1_000;
        mark.spot_price_component.last_exchange_spot_price[0] = at(996, 6_898);
        mark.spot_price_component.last_exchange_spot_price[1] = at(1_000, 6_900);
        mark.perp_price_component.last_exchange_perp_price[0] = at(990, 6_896);
        mark.book_price_component.clamped_book_mid_price = at(1_000, 6_894);
        mark.book_price_component.last_best_bid = at(999, 6_894);
        mark.book_price_component.last_best_ask = at(999, 6_895);
        mark.book_price_component.last_trade_price = at(936, 6_891);
        mark.mark_price_last_validated_slot = [1_000, 900, 0, 10];
        mark.oracle_last_updated_timestamps = [1_796_333_310_908, 1_796_333_311_591, 0, 0, 0];
        price
    }

    fn slots(price: &mut PriceComponent) -> Vec<u64> {
        parts(&mut price.mark_price).map(|part| part.slot).collect()
    }

    fn ticks(price: &mut PriceComponent) -> Vec<u64> {
        parts(&mut price.mark_price)
            .map(|part| part.ticks.as_inner())
            .collect()
    }

    #[test]
    fn a_restamp_moves_every_stamp_by_the_age_of_the_mark_price() {
        let mut restamped = price();
        restamp(&mut restamped, 1_150).unwrap();

        let mut before = price();
        let moved = |slot: u64| if slot == 0 { 0 } else { slot + 150 };
        assert_eq!(
            slots(&mut restamped),
            slots(&mut before)
                .into_iter()
                .map(moved)
                .collect::<Vec<_>>()
        );
        assert_eq!(restamped.price_sequence_number.last_update_slot, 1_150);
        let mark = &restamped.mark_price;
        assert_eq!(mark.spot_price_component.slot, 1_150);
        assert_eq!(mark.mark_price_last_validated_slot, [1_150, 1_050, 0, 160]);
        // 150 slots of 400 ms.
        assert_eq!(
            mark.oracle_last_updated_timestamps,
            [1_796_333_370_908, 1_796_333_371_591, 0, 0, 0]
        );
        assert_eq!(ticks(&mut restamped), ticks(&mut before));
    }

    #[test]
    fn a_fresh_price_state_is_left_as_it_is() {
        let mut restamped = price();
        restamp(&mut restamped, 1_000).unwrap();
        assert_eq!(restamped, price());
    }

    #[test]
    fn a_mark_price_set_after_the_clock_is_refused() {
        let error = restamp(&mut price(), 999).unwrap_err();
        assert!(error.contains("after the clock"), "{error}");
    }

    #[test]
    fn a_rescale_moves_every_price_and_no_stamp() {
        let mut rescaled = price();
        rescale(&mut rescaled.mark_price, Scale::percent(125), "SOL").unwrap();

        let mut before = price();
        assert_eq!(
            ticks(&mut rescaled),
            ticks(&mut before)
                .into_iter()
                .map(|ticks| ticks * 125 / 100)
                .collect::<Vec<_>>()
        );
        assert_eq!(slots(&mut rescaled), slots(&mut before));
    }

    #[test]
    fn a_price_beyond_32_bits_is_refused() {
        let mut price = price();
        price.mark_price.price = at(1_000, u64::from(u32::MAX));
        let error = rescale(&mut price.mark_price, Scale::percent(101), "SOL").unwrap_err();
        assert!(
            matches!(&error, ForkError::OutOfRange(reason) if reason.starts_with("SOL at")),
            "{error}"
        );
    }
}
