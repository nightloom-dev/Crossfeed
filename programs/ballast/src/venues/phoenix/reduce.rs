//! The orders of a reduction (ADR 0009): `reduce_trading` closes the fraction the rule gives of
//! every position, with one reduce-only order on each pinned market that holds one.
//!
//! An order's limit is Phoenix's index price worsened by the settings' maximum slippage. The
//! index is the median of the prices Phoenix's oracles last wrote for the asset, which only
//! Phoenix's oracle authority updates: no trade earlier in a bundle moves it, while the mark
//! price takes the median with the book. The program reads the oracles' prices from Phoenix's
//! perp asset map ([`super::asset_map`]) and forms the median as Hawkeye's `ViewBbo` does
//! ([`index_price`]), except that it refuses where too few prices are fresh.
//!
//! The arithmetic rounds the way the rule needs. The size rounds up, so that at least the
//! fraction closes, and never past the position. A sell's limit rounds up and a buy's down, so
//! that no fill is further from the index than the slippage allows.

use core::cmp::Ordering;

use ballast_math::Bps;

use super::asset_map::{OraclePrice, Oracles};
use super::error::PhoenixError;
use crate::venues::trading::{Order, OrderSide};

/// How old an oracle's price may be to count for the index, in slots: the stale threshold
/// Phoenix's oracles had on the snapshot of 2026-12-03, which Hawkeye's `ViewMargin` also
/// applies to a trader with a position (about 20 seconds; `docs/research/phoenix.md` 4.3).
/// Phoenix's own threshold applies where it is lower.
pub const INDEX_PRICE_MAX_AGE_SLOTS: u64 = 50;

/// One whole, in basis points.
const BPS_ONE: u128 = 10_000;

/// A market's index price in `slot`, in ticks, from its oracles' last prices: the median of
/// those that count, as Hawkeye's `ViewBbo` forms it (checked against the view on the fork,
/// `fork/tests/program_index.rs`). A price counts if it is not zero, its oracle is not scored
/// divergent, and it is at most [`INDEX_PRICE_MAX_AGE_SLOTS`] old in `slot`, and no older than
/// Phoenix's stale threshold. Of an even number of prices, the median is the mean of the
/// middle two, rounded down. Hawkeye reads the slot from the same clock as the program, so a
/// price written after `slot` does not occur; it would count.
///
/// Phoenix forms the index of at least its quorum of fresh prices. Where fewer are fresh,
/// Hawkeye's view takes the median of every price written, stale ones included; this program
/// refuses.
///
/// # Errors
/// [`PhoenixError::IndexPriceUnavailable`] if fewer prices count than Phoenix's quorum, or
/// none.
pub fn index_price(oracles: &Oracles, slot: u64) -> Result<u64, PhoenixError> {
    let max_age = INDEX_PRICE_MAX_AGE_SLOTS.min(oracles.stale_threshold);
    let counts = |price: &OraclePrice| {
        price.ticks != 0 && !price.divergent && slot.saturating_sub(price.slot) <= max_age
    };
    let counted = oracles.prices.iter().filter(|price| counts(price)).count();
    if counted < usize::from(oracles.quorum.max(1)) {
        return Err(PhoenixError::IndexPriceUnavailable);
    }
    // The prices that count, in order, then the largest price for each that does not: the
    // first `counted` are the prices that count, whatever they are.
    let mut ticks = oracles.prices.map(|price| {
        if counts(&price) {
            price.ticks
        } else {
            u64::MAX
        }
    });
    ticks.sort_unstable();
    ticks
        .get(..counted)
        .and_then(median)
        .ok_or(PhoenixError::IndexPriceUnavailable)
}

/// The median of `sorted`, values in order: the middle one, or the mean of the middle two,
/// rounded down. `None` for no values.
fn median(sorted: &[u64]) -> Option<u64> {
    let middle = sorted.len() / 2;
    let upper = *sorted.get(middle)?;
    if !sorted.len().is_multiple_of(2) {
        return Some(upper);
    }
    let lower = *sorted.get(middle.checked_sub(1)?)?;
    Some(lower.midpoint(upper))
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

    use super::super::asset_map::MAX_ORACLES;
    use super::*;

    /// 0.5%: the fixtures' maximum slippage.
    const SLIPPAGE: Bps = Bps::new(50);
    const SLOT: u64 = 466_314_629;

    /// A fresh price of `ticks`, written in [`SLOT`].
    fn fresh(ticks: u64) -> OraclePrice {
        written(ticks, SLOT)
    }

    /// A price of `ticks`, written in `slot`.
    fn written(ticks: u64, slot: u64) -> OraclePrice {
        OraclePrice {
            slot,
            ticks,
            divergent: false,
        }
    }

    /// A price that never counts: never written.
    const NONE: OraclePrice = OraclePrice {
        slot: 0,
        ticks: 0,
        divergent: false,
    };

    /// Oracles with `prices`, Phoenix's threshold of 50 slots and quorum of one, as on the
    /// snapshot of 2026-12-03.
    fn oracles(prices: [OraclePrice; MAX_ORACLES]) -> Oracles {
        Oracles {
            prices,
            stale_threshold: 50,
            quorum: 1,
        }
    }

    /// Threat: T-27, T-38.
    #[test]
    fn the_index_is_the_median_of_the_oracles() {
        // SOL on the snapshot of 2026-12-03: Hawkeye's `ViewBbo` reported 7,019.
        let sol = [
            written(7_020, SLOT - 13),
            written(7_019, SLOT),
            written(7_019, SLOT - 7),
            written(7_019, SLOT - 7),
            written(7_019, SLOT - 3),
        ];
        assert_eq!(index_price(&oracles(sol), SLOT), Ok(7_019));
        // In any order, and one far price moves nothing.
        let prices = [
            fresh(7_040),
            fresh(7_000),
            fresh(7_030),
            fresh(7_010),
            fresh(7_020),
        ];
        assert_eq!(index_price(&oracles(prices), SLOT), Ok(7_020));
        let far = [
            fresh(7_000),
            fresh(7_010),
            fresh(7_020),
            fresh(7_030),
            fresh(u64::MAX),
        ];
        assert_eq!(index_price(&oracles(far), SLOT), Ok(7_020));
        let two_far = [fresh(1), fresh(2), fresh(7_020), fresh(7_030), fresh(7_040)];
        assert_eq!(index_price(&oracles(two_far), SLOT), Ok(7_020));
    }

    #[test]
    fn of_an_even_number_the_index_is_the_mean_of_the_middle_two_rounded_down() {
        // As Hawkeye rounds them on the fork: 7,005.5 is 7,005, 7,000.5 is 7,000.
        let four = [fresh(7_000), fresh(7_010), fresh(7_020), fresh(7_030), NONE];
        assert_eq!(index_price(&oracles(four), SLOT), Ok(7_015));
        let two = [fresh(7_000), fresh(7_011), NONE, NONE, NONE];
        assert_eq!(index_price(&oracles(two), SLOT), Ok(7_005));
        let adjacent = [fresh(7_000), fresh(7_001), NONE, NONE, NONE];
        assert_eq!(index_price(&oracles(adjacent), SLOT), Ok(7_000));
        // At the top of the range, without overflow.
        let top = [fresh(u64::MAX), fresh(u64::MAX - 1), NONE, NONE, NONE];
        assert_eq!(index_price(&oracles(top), SLOT), Ok(u64::MAX - 1));
    }

    /// Threat: T-24, T-37.
    #[test]
    fn a_price_counts_up_to_the_threshold() {
        let oldest = SLOT - INDEX_PRICE_MAX_AGE_SLOTS;
        let at_threshold = [
            fresh(7_000),
            fresh(7_010),
            fresh(7_020),
            fresh(7_030),
            written(7_040, oldest),
        ];
        assert_eq!(index_price(&oracles(at_threshold), SLOT), Ok(7_020));
        let past = [
            fresh(7_000),
            fresh(7_010),
            fresh(7_020),
            fresh(7_030),
            written(7_040, oldest - 1),
        ];
        assert_eq!(index_price(&oracles(past), SLOT), Ok(7_015));
        // Phoenix's threshold applies where it is lower; a higher one changes nothing.
        let mut lower = oracles(at_threshold);
        lower.stale_threshold = 10;
        let recent = [
            fresh(7_000),
            fresh(7_010),
            fresh(7_020),
            fresh(7_030),
            written(7_040, SLOT - 10),
        ];
        assert_eq!(
            index_price(
                &Oracles {
                    prices: recent,
                    ..lower
                },
                SLOT
            ),
            Ok(7_020)
        );
        assert_eq!(index_price(&lower, SLOT), Ok(7_015));
        let mut higher = oracles(past);
        higher.stale_threshold = u64::MAX;
        assert_eq!(index_price(&higher, SLOT), Ok(7_015));
        // Written after the slot: the same clock never does it, and it counts.
        let later = [written(7_000, SLOT + 1), NONE, NONE, NONE, NONE];
        assert_eq!(index_price(&oracles(later), SLOT), Ok(7_000));
        // A threshold of zero leaves only the slot's own prices.
        let mut zero = oracles([fresh(7_000), written(7_010, SLOT - 1), NONE, NONE, NONE]);
        zero.stale_threshold = 0;
        assert_eq!(index_price(&zero, SLOT), Ok(7_000));
    }

    #[test]
    fn a_price_never_written_or_scored_divergent_does_not_count() {
        let unwritten = [
            fresh(7_000),
            fresh(7_010),
            written(0, SLOT),
            fresh(7_030),
            fresh(7_040),
        ];
        assert_eq!(index_price(&oracles(unwritten), SLOT), Ok(7_020));
        let mut divergent = [
            fresh(7_000),
            fresh(7_010),
            fresh(7_020),
            fresh(7_030),
            fresh(7_040),
        ];
        divergent[4].divergent = true;
        assert_eq!(index_price(&oracles(divergent), SLOT), Ok(7_015));
    }

    /// Threat: T-24, T-37.
    #[test]
    fn too_few_prices_for_phoenixs_quorum_are_refused() {
        let unavailable = Err(PhoenixError::IndexPriceUnavailable);
        // Every price stale: Hawkeye still reports their median, stamped with its own slot,
        // which the program's freshness check refused before.
        let stale = [written(7_000, SLOT - 100); MAX_ORACLES];
        assert_eq!(index_price(&oracles(stale), SLOT), unavailable);
        assert_eq!(
            index_price(&oracles([NONE; MAX_ORACLES]), SLOT),
            unavailable
        );
        let mut every_divergent = oracles([fresh(7_000); MAX_ORACLES]);
        for price in &mut every_divergent.prices {
            price.divergent = true;
        }
        assert_eq!(index_price(&every_divergent, SLOT), unavailable);
        // Two fresh against a quorum of three: Hawkeye falls back on all five, stale ones
        // included (7,030 on the fork); the program refuses.
        let mut short = oracles([
            fresh(7_000),
            fresh(7_100),
            written(7_020, SLOT - 100),
            written(7_030, SLOT - 100),
            written(7_040, SLOT - 100),
        ]);
        short.quorum = 3;
        assert_eq!(index_price(&short, SLOT), unavailable);
        short.quorum = 2;
        assert_eq!(index_price(&short, SLOT), Ok(7_050));
        // A quorum of zero still needs a price, and one above the oracles none can meet.
        short.quorum = 0;
        assert_eq!(index_price(&short, SLOT), Ok(7_050));
        let mut all = oracles([fresh(7_000); MAX_ORACLES]);
        all.quorum = 6;
        assert_eq!(index_price(&all, SLOT), unavailable);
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

        /// The index lies within the prices that count, and is their median: no fewer than
        /// half of them at or below it, and no fewer than half at or above it.
        #[test]
        fn the_index_is_a_median_of_the_prices_that_count(
            prices in proptest::array::uniform5((any::<u64>(), 0_u64..=120, any::<bool>())),
            stale_threshold in 0_u64..=100,
            quorum in 0_u8..=6,
        ) {
            let mut oracles = Oracles { stale_threshold, quorum, ..Oracles::default() };
            for (price, (ticks, age, divergent)) in oracles.prices.iter_mut().zip(prices) {
                *price = OraclePrice { slot: SLOT - age, ticks, divergent };
            }
            let max_age = INDEX_PRICE_MAX_AGE_SLOTS.min(stale_threshold);
            let counted: Vec<u64> = oracles
                .prices
                .iter()
                .filter(|price| price.ticks != 0 && !price.divergent && SLOT - price.slot <= max_age)
                .map(|price| price.ticks)
                .collect();
            match index_price(&oracles, SLOT) {
                Ok(index) => {
                    prop_assert!(counted.len() >= usize::from(quorum.max(1)));
                    let below = counted.iter().filter(|ticks| **ticks <= index).count();
                    let above = counted.iter().filter(|ticks| **ticks >= index).count();
                    prop_assert!(2 * below >= counted.len() && 2 * above >= counted.len());
                    prop_assert!(index >= *counted.iter().min().unwrap());
                    prop_assert!(index <= *counted.iter().max().unwrap());
                }
                Err(error) => {
                    prop_assert_eq!(error, PhoenixError::IndexPriceUnavailable);
                    prop_assert!(counted.len() < usize::from(quorum.max(1)));
                }
            }
        }

        /// The oracles' order does not matter.
        #[test]
        fn the_index_does_not_depend_on_the_oracles_order(
            ticks in proptest::array::uniform5(any::<u64>()),
            rotation in 0_usize..MAX_ORACLES,
        ) {
            let prices = ticks.map(fresh);
            let mut rotated = prices;
            rotated.rotate_left(rotation);
            prop_assert_eq!(
                index_price(&oracles(prices), SLOT),
                index_price(&oracles(rotated), SLOT)
            );
        }
    }
}
