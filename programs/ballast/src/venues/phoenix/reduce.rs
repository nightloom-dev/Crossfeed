//! The orders of a reduction (ADR 0009): `reduce_trading` closes the fraction the rule gives of
//! every position, with one reduce-only order on each pinned market that holds one.
//!
//! An order's limit is Phoenix's index price worsened by the settings' maximum slippage. The
//! index is the asset's oracle price, which only Phoenix's oracle authority updates: no trade
//! earlier in a bundle moves it, while the mark price takes the median with the book. Hawkeye's
//! `ViewBbo` reports it with the slot it was last updated in ([`super::margin::Prices`]). An
//! index older than [`INDEX_PRICE_MAX_AGE_SLOTS`] is refused, as is none.
//!
//! The arithmetic rounds the way the rule needs. The size rounds up, so that at least the
//! fraction closes, and never past the position. A sell's limit rounds up and a buy's down, so
//! that no fill is further from the index than the slippage allows.

use core::cmp::Ordering;

use ballast_math::Bps;

use super::error::PhoenixError;
use super::margin::Prices;
use crate::venues::trading::{Order, OrderSide};

/// How old an index price may be, in slots: the threshold Phoenix's oracles keep to, which
/// Hawkeye's `ViewMargin` applies to a trader with a position (about 20 seconds;
/// `docs/research/phoenix.md` 4.3).
pub const INDEX_PRICE_MAX_AGE_SLOTS: u64 = 50;

/// One whole, in basis points.
const BPS_ONE: u128 = 10_000;

/// The index price `prices` report, in ticks, checked fresh in `slot`. Hawkeye reads the
/// slot from the same clock as the program, so a price stamped after `slot` does not occur; it
/// would count as fresh.
///
/// # Errors
/// [`PhoenixError::IndexPriceUnavailable`] for an index of zero, which Hawkeye reports for an
/// asset without one, or one last updated more than [`INDEX_PRICE_MAX_AGE_SLOTS`] slots before
/// `slot`.
pub fn index_price(prices: &Prices, slot: u64) -> Result<u64, PhoenixError> {
    let age = slot.saturating_sub(prices.index_price_slot);
    if prices.index_price == 0 || age > INDEX_PRICE_MAX_AGE_SLOTS {
        return Err(PhoenixError::IndexPriceUnavailable);
    }
    Ok(prices.index_price)
}

/// The reduce-only order that closes `fraction` of a position of `base_lots`, its limit the
/// index price `index` worsened by `max_slippage`: a sell for a long, a buy for a short.
/// `None` without a position, or for a fraction that closes nothing.
#[must_use]
pub fn order(base_lots: i64, fraction: Bps, index: u64, max_slippage: Bps) -> Option<Order> {
    let side = match base_lots.cmp(&0) {
        Ordering::Greater => OrderSide::Sell,
        Ordering::Less => OrderSide::Buy,
        Ordering::Equal => return None,
    };
    let base_lots = reduced_lots(base_lots, fraction);
    (base_lots > 0).then(|| Order {
        side,
        base_lots,
        price_limit: price_limit(side, index, max_slippage),
    })
}

/// The base lots that closing `fraction` of a position of `base_lots` takes: the fraction of
/// its size, rounded up, and no more than the position.
#[must_use]
pub fn reduced_lots(base_lots: i64, fraction: Bps) -> u64 {
    let size = base_lots.unsigned_abs();
    // A u64 times a u32 fits a u128.
    let lots = u128::from(size)
        .saturating_mul(u128::from(fraction.get()))
        .div_ceil(BPS_ONE);
    u64::try_from(lots).map_or(size, |lots| lots.min(size))
}

/// The worst price, in ticks, an order on `side` may fill at: the index price `index` worsened
/// by `max_slippage`. A sell's limit is below the index, rounded up, and zero only for a
/// slippage of 100% or more, which the settings never hold; Phoenix refuses an order without
/// a limit. A buy's is above it, rounded down, and at most the largest `u64`.
#[must_use]
pub fn price_limit(side: OrderSide, index: u64, max_slippage: Bps) -> u64 {
    let slippage = u128::from(max_slippage.get());
    // A u64 times at most twice a u32 fits a u128.
    let limit = match side {
        OrderSide::Sell => u128::from(index)
            .saturating_mul(BPS_ONE.saturating_sub(slippage))
            .div_ceil(BPS_ONE),
        OrderSide::Buy => {
            u128::from(index).saturating_mul(BPS_ONE.saturating_add(slippage)) / BPS_ONE
        }
    };
    u64::try_from(limit).unwrap_or(u64::MAX)
}

#[cfg(test)]
#[allow(
    clippy::arithmetic_side_effects,
    reason = "test values far inside u64, and products of a u64 and a u32 in u128"
)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    /// 0.5%: the fixtures' maximum slippage.
    const SLIPPAGE: Bps = Bps::new(50);
    const SLOT: u64 = 466_314_629;

    fn prices(index_price: u64, index_price_slot: u64) -> Prices {
        Prices {
            best_bid: Some(16_409),
            best_ask: Some(16_411),
            mark_price: 16_410,
            index_price,
            mark_price_slot: SLOT,
            index_price_slot,
        }
    }

    /// Threat: T-37.
    #[test]
    fn an_index_is_fresh_up_to_phoenixs_threshold() {
        assert_eq!(index_price(&prices(16_405, SLOT), SLOT), Ok(16_405));
        let oldest = SLOT - INDEX_PRICE_MAX_AGE_SLOTS;
        assert_eq!(index_price(&prices(16_405, oldest), SLOT), Ok(16_405));
        assert_eq!(
            index_price(&prices(16_405, oldest - 1), SLOT),
            Err(PhoenixError::IndexPriceUnavailable)
        );
        // Stamped after the slot: the same clock never does it, and it counts as fresh.
        assert_eq!(index_price(&prices(16_405, SLOT + 1), SLOT), Ok(16_405));
    }

    #[test]
    fn no_index_is_refused() {
        assert_eq!(
            index_price(&prices(0, SLOT), SLOT),
            Err(PhoenixError::IndexPriceUnavailable)
        );
        // Nor does the mark stand in for it: the book moves the mark.
        let mut only_mark = prices(0, SLOT);
        only_mark.mark_price = 16_410;
        assert_eq!(
            index_price(&only_mark, SLOT),
            Err(PhoenixError::IndexPriceUnavailable)
        );
    }

    #[test]
    fn a_long_is_sold_and_a_short_bought_back() {
        assert_eq!(
            order(1_000, Bps::new(2_500), 16_000, SLIPPAGE),
            Some(Order {
                side: OrderSide::Sell,
                base_lots: 250,
                price_limit: 15_920,
            })
        );
        assert_eq!(
            order(-1_000, Bps::new(2_500), 16_000, SLIPPAGE),
            Some(Order {
                side: OrderSide::Buy,
                base_lots: 250,
                price_limit: 16_080,
            })
        );
    }

    #[test]
    fn no_position_or_no_fraction_sends_nothing() {
        assert_eq!(order(0, Bps::ONE, 16_000, SLIPPAGE), None);
        assert_eq!(order(1_000, Bps::ZERO, 16_000, SLIPPAGE), None);
        assert_eq!(order(-1, Bps::ZERO, 16_000, SLIPPAGE), None);
    }

    #[test]
    fn the_size_rounds_up_and_stops_at_the_position() {
        // 1% of 150 lots is 1.5: two lots close.
        assert_eq!(reduced_lots(150, Bps::new(100)), 2);
        assert_eq!(reduced_lots(-150, Bps::new(100)), 2);
        // Any fraction of a lot closes the lot.
        assert_eq!(reduced_lots(1, Bps::new(1)), 1);
        assert_eq!(reduced_lots(1_000, Bps::ONE), 1_000);
        // A fraction above the whole closes the position, no more.
        assert_eq!(reduced_lots(1_000, Bps::new(15_000)), 1_000);
        assert_eq!(reduced_lots(i64::MIN, Bps::ONE), i64::MIN.unsigned_abs());
        assert_eq!(
            reduced_lots(i64::MAX, Bps::new(u32::MAX)),
            i64::MAX.unsigned_abs()
        );
    }

    /// Threat: T-27.
    #[test]
    fn a_limit_is_never_worse_than_the_slippage() {
        // 0.5% below 16,001 is 15,920.995: the sell takes no less than 15,921.
        assert_eq!(price_limit(OrderSide::Sell, 16_001, SLIPPAGE), 15_921);
        // 0.5% above 16,001 is 16,081.005: the buy pays no more than 16,081.
        assert_eq!(price_limit(OrderSide::Buy, 16_001, SLIPPAGE), 16_081);
        // Without slippage, the index itself.
        assert_eq!(price_limit(OrderSide::Sell, 16_001, Bps::ZERO), 16_001);
        assert_eq!(price_limit(OrderSide::Buy, 16_001, Bps::ZERO), 16_001);
    }

    #[test]
    fn a_limit_stays_a_price_at_the_ends() {
        // A tick of index: the sell's limit rounds up to it rather than to nothing.
        assert_eq!(price_limit(OrderSide::Sell, 1, SLIPPAGE), 1);
        assert_eq!(price_limit(OrderSide::Buy, 1, SLIPPAGE), 1);
        assert_eq!(price_limit(OrderSide::Buy, u64::MAX, SLIPPAGE), u64::MAX);
        // A slippage of the whole, which the settings never hold, leaves the sell no limit.
        assert_eq!(price_limit(OrderSide::Sell, 16_000, Bps::ONE), 0);
        assert_eq!(price_limit(OrderSide::Sell, 16_000, Bps::new(20_000)), 0);
    }

    proptest! {
        #[test]
        fn the_share_closed_is_at_least_the_fraction(
            base_lots in any::<i64>(),
            fraction in 0_u32..=10_000,
        ) {
            let size = u128::from(base_lots.unsigned_abs());
            let lots = u128::from(reduced_lots(base_lots, Bps::new(fraction)));
            prop_assert!(lots <= size);
            // At least the fraction, and less than a lot more.
            prop_assert!(lots * BPS_ONE >= size * u128::from(fraction));
            prop_assert!(lots * BPS_ONE < size * u128::from(fraction) + BPS_ONE);
        }

        /// Threat: T-27.
        #[test]
        fn a_fill_at_the_limit_is_within_the_slippage(
            index in 1_u64..,
            slippage in 0_u32..=1_000,
        ) {
            let index_wide = u128::from(index);
            let slippage_wide = u128::from(slippage);
            let sell = u128::from(price_limit(OrderSide::Sell, index, Bps::new(slippage)));
            prop_assert!(sell <= index_wide && sell >= 1);
            prop_assert!(sell * BPS_ONE >= index_wide * (BPS_ONE - slippage_wide));
            let buy = u128::from(price_limit(OrderSide::Buy, index, Bps::new(slippage)));
            prop_assert!(buy >= index_wide);
            prop_assert!(buy * BPS_ONE <= index_wide * (BPS_ONE + slippage_wide));
        }
    }
}
