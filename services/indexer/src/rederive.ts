/**
 * Writing derived data (ADR 0017, "Derived data"): every dirty account's rows in both views,
 * and the global metrics. It reads only the store, never the chain, so `indexer rederive`
 * runs offline, and a change to the rules is applied without fetching a transaction again.
 */
import { type AccountSummary, DERIVATION_VERSION, derive } from "./derive.js";
import { globalMetrics } from "./globals.js";
import { type Store, VIEWS } from "./store.js";

/** The meta key of the version of the rules the derived data was written by. */
const DERIVATION = "derivation";

/**
 * Writes the derived data of every dirty account, and the global metrics when anything
 * changed (`force`) or they are missing. Returns how many accounts it wrote.
 */
export function rederive(store: Store, force = false): number {
  const dirty = store.dirty();
  for (const account of dirty) {
    const events = store.eventsOf(account);
    store.saveDerived(account, {
      confirmed: derive(account, events, "confirmed"),
      finalized: derive(account, events, "finalized"),
    });
  }
  if (force || dirty.length > 0 || VIEWS.some((view) => store.globals(view) === undefined)) {
    for (const view of VIEWS) {
      const summaries = store.summaries(view).map((one) => JSON.parse(one) as AccountSummary);
      const extent = store.extent(view);
      const metrics = globalMetrics(view, summaries, {
        slot: extent.slot === null ? null : extent.slot.toString(),
        transactions: extent.transactions,
        events: extent.events,
      });
      store.saveGlobals(view, JSON.stringify(metrics));
    }
  }
  return dirty.length;
}

/** Writes every account's derived data afresh from the events kept. */
export function rederiveAll(store: Store): number {
  store.markAllDirty();
  const written = rederive(store, true);
  store.setMeta(DERIVATION, DERIVATION_VERSION);
  return written;
}

/**
 * Derives every account again when the store's derived data was written by other rules
 * than these ({@link DERIVATION_VERSION}); returns whether it did. An empty store only takes
 * the version.
 */
export function upgrade(store: Store): boolean {
  if (store.meta(DERIVATION) === DERIVATION_VERSION) {
    return false;
  }
  if (store.counts().events === 0) {
    store.setMeta(DERIVATION, DERIVATION_VERSION);
    return false;
  }
  rederiveAll(store);
  return true;
}
