/**
 * Ingestion (ADR 0017, "Ingestion", "Commitment and rollbacks", "Idempotency"). A tick:
 *
 * 1. reads the finalized slot;
 * 2. lists the program's confirmed transactions, newest first, down to the cursor: the
 *    newest transaction below which everything is kept and finalized. On the first tick
 *    there is none, and the listing goes back to the program's first transaction: the
 *    backfill. Later ticks list what landed since, and what is not finalized yet;
 * 3. fetches each listed transaction it does not keep, and keeps it with its events;
 * 4. settles what it keeps unfinalized: finalized once the node says so, or dropped once
 *    the finalized slot passed it and no node has it, its events with it;
 * 5. moves the cursor, and writes the derived data of every account whose events changed
 *    (`rederive.ts`).
 *
 * Every step is safe to repeat: a transaction already kept is not fetched again, and
 * derived data is a function of the events kept. A tick that fails keeps what it did.
 */
import type { Address, Signature } from "@solana/kit";
import type { Chain, Listed } from "./chain.js";
import type { Log } from "./log.js";
import type { IndexerMetrics } from "./metrics.js";
import { rederive } from "./rederive.js";
import type { Store } from "./store.js";
import { extract } from "./transaction.js";

export interface IndexerOptions {
  readonly store: Store;
  readonly chain: Chain;
  /** The program's event authority (ADR 0005). */
  readonly authority: Address;
  /** How many signatures one listing asks for: 1,000 at most, as nodes allow. */
  readonly pageSize: number;
  /** How many transactions are fetched at once. */
  readonly fetchAtOnce: number;
  readonly log: Log;
  readonly metrics: IndexerMetrics;
}

/** What one tick did. */
export interface TickReport {
  /** Transactions the listing named. */
  listed: number;
  /** Transactions fetched and kept, with what they gave. */
  fetched: number;
  /** Listed transactions the node did not return: asked again next tick. */
  missing: number;
  /** Kept transactions that became finalized. */
  finalized: number;
  /** Kept transactions a rollback dropped. */
  dropped: number;
  /** Accounts whose derived data was written. */
  accounts: number;
}

/** The meta key of the cursor. */
const CURSOR = "cursor";

export class Indexer {
  constructor(private readonly options: IndexerOptions) {}

  async tick(): Promise<TickReport> {
    const { store, chain, pageSize, metrics } = this.options;
    const finalizedSlot = await chain.finalizedSlot();
    metrics.finalizedSlot = finalizedSlot;
    const report: TickReport = {
      listed: 0,
      fetched: 0,
      missing: 0,
      finalized: 0,
      dropped: 0,
      accounts: 0,
    };
    const cursor = (store.meta(CURSOR) ?? undefined) as Signature | undefined;
    const listed: Listed[] = [];
    const missing = new Set<Signature>();
    let before: Signature | undefined;
    for (;;) {
      const page = await chain.signatures({
        limit: pageSize,
        ...(before === undefined ? {} : { before }),
        ...(cursor === undefined ? {} : { until: cursor }),
      });
      listed.push(...page);
      await this.#take(page, finalizedSlot, report, missing);
      const last = page[page.length - 1];
      if (page.length < pageSize || last === undefined) {
        break;
      }
      before = last.signature;
    }
    report.listed = listed.length;
    report.missing = missing.size;
    await this.#settle(listed, finalizedSlot, report);
    this.#advance(listed, finalizedSlot, missing);
    const changed = report.fetched + report.finalized + report.dropped > 0;
    report.accounts = rederive(store, changed);
    return report;
  }

  /** Keeps every transaction of `page` not kept yet, or kept in another slot. */
  async #take(
    page: readonly Listed[],
    finalizedSlot: bigint,
    report: TickReport,
    missing: Set<Signature>,
  ): Promise<void> {
    const { store, fetchAtOnce } = this.options;
    const wanted: Listed[] = [];
    const seen = new Set<Signature>();
    for (const one of page) {
      const kept = store.transaction(one.signature);
      if (seen.has(one.signature) || (kept !== undefined && kept.slot === one.slot)) {
        continue;
      }
      seen.add(one.signature);
      if (kept?.commitment === "finalized") {
        // A finalized transaction cannot move: the listing is wrong, not the store.
        this.options.log.warn("a node lists a finalized transaction in another slot", {
          signature: one.signature,
          kept: kept.slot,
          listed: one.slot,
        });
        continue;
      }
      wanted.push(one);
    }
    for (let at = 0; at < wanted.length; at += fetchAtOnce) {
      const batch = wanted.slice(at, at + fetchAtOnce);
      const fetched = await Promise.all(
        batch.map(async (one) =>
          one.failed ? null : await this.options.chain.transaction(one.signature),
        ),
      );
      for (const [i, one] of batch.entries()) {
        const raw = fetched[i];
        if (!one.failed && (raw === null || raw === undefined)) {
          missing.add(one.signature);
          continue;
        }
        await this.#keep(one, raw, finalizedSlot);
        report.fetched += 1;
      }
    }
  }

  async #keep(one: Listed, raw: unknown, finalizedSlot: bigint): Promise<void> {
    const { store, chain, authority, log, metrics } = this.options;
    const extracted = one.failed
      ? ({ status: "failed" } as const)
      : await extract(raw, chain.program, authority);
    if (extracted.status === "quarantined") {
      metrics.quarantined += 1;
      log.error("a transaction of the program could not be read: kept without its events", {
        signature: one.signature,
        reason: extracted.reason,
      });
    }
    store.record(
      {
        signature: one.signature,
        slot: one.slot,
        blockTime: one.blockTime,
        commitment: isFinal(one, finalizedSlot) ? "finalized" : "confirmed",
        status: extracted.status,
        reason: extracted.status === "quarantined" ? extracted.reason : null,
      },
      extracted.status === "events" ? extracted.events : [],
    );
  }

  /**
   * Settles what is kept unfinalized: finalized when the listing or the node says so;
   * dropped when the finalized slot passed it, the listing no longer names it and no node
   * knows it. Asking the node before dropping keeps a node that lags from dropping data.
   */
  async #settle(listed: readonly Listed[], finalizedSlot: bigint, report: TickReport) {
    const { store, chain, log, metrics } = this.options;
    const named = new Map(listed.map((one) => [one.signature, one]));
    const unlisted = [];
    for (const kept of store.unsettled()) {
      const one = named.get(kept.signature as Signature);
      if (one === undefined) {
        if (kept.slot <= finalizedSlot) {
          unlisted.push(kept);
        }
        continue;
      }
      if (one.slot === kept.slot && isFinal(one, finalizedSlot)) {
        store.finalize(kept.signature);
        report.finalized += 1;
      }
    }
    if (unlisted.length === 0) {
      return;
    }
    const statuses = await chain.statuses(unlisted.map((kept) => kept.signature as Signature));
    for (const [i, kept] of unlisted.entries()) {
      const status = statuses[i] ?? null;
      if (status === null) {
        store.drop(kept.signature);
        report.dropped += 1;
        metrics.rollbacks += 1;
        log.warn("a confirmed transaction was rolled back: its events are dropped", {
          signature: kept.signature,
          slot: kept.slot,
        });
      } else if (status.slot === kept.slot && status.finalized) {
        store.finalize(kept.signature);
        report.finalized += 1;
      }
    }
  }

  /**
   * Moves the cursor to the newest listed transaction below which everything listed is kept
   * and finalized. A transaction the node did not return holds it back.
   */
  #advance(listed: readonly Listed[], finalizedSlot: bigint, missing: ReadonlySet<Signature>) {
    const { store } = this.options;
    let cursor: Signature | null = null;
    for (let at = listed.length - 1; at >= 0; at -= 1) {
      const one = listed[at];
      const kept = one === undefined ? undefined : store.transaction(one.signature);
      if (
        one === undefined ||
        missing.has(one.signature) ||
        !isFinal(one, finalizedSlot) ||
        kept?.commitment !== "finalized" ||
        kept.slot !== one.slot
      ) {
        break;
      }
      cursor = one.signature;
    }
    if (cursor !== null) {
      store.setMeta(CURSOR, cursor);
    }
  }
}

/** Finalized by the node's word, or by the finalized slot read before the listing. */
function isFinal(one: Listed, finalizedSlot: bigint): boolean {
  return one.finalized || one.slot <= finalizedSlot;
}
