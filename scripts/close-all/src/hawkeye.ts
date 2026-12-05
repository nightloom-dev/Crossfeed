/**
 * The index price close-all limits a reduction by. Hawkeye's views themselves, their
 * instructions and their decoders, are the SDK's (`@ballast/sdk`, `venues/hawkeye`), read as
 * the program reads them; this is the CLI's own rule on top of `ViewBbo`.
 */
import type { BboView } from "@ballast/sdk";

/** How old an index price may be, in slots, before a reduction waits for a fresh one. */
export const INDEX_PRICE_MAX_AGE_SLOTS = 50n;

/**
 * The index price of `prices` read in `slot`, or `null` where a reduction waits: an index of
 * zero, which Hawkeye reports for an asset without one, or one older than
 * {@link INDEX_PRICE_MAX_AGE_SLOTS}. The owner's `reduce_position` checks no index: this is
 * close-all's own guard on the limit it sets. The autopilot's `reduce_trading` forms its index
 * from Phoenix's perp asset map instead, and waits where fewer oracle prices are fresh than
 * Phoenix's quorum (ADR 0013, Refinements, "the index price").
 */
export function freshIndexPrice(prices: BboView, slot: bigint): bigint | null {
  const age = slot > prices.indexPriceSlot ? slot - prices.indexPriceSlot : 0n;
  return prices.indexPrice === 0n || age > INDEX_PRICE_MAX_AGE_SLOTS ? null : prices.indexPrice;
}
