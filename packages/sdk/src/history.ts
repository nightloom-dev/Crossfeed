/**
 * An account's history, read from the chain without an indexer, which the web never needs
 * (ADR 0017): its latest transactions, and the events the program emitted about it in each.
 */
import type {
  Address,
  GetSignaturesForAddressApi,
  GetTransactionApi,
  Rpc,
  Signature,
} from "@solana/kit";
import { BALLAST_PROGRAM_ADDRESS, EVENT_AUTHORITY_ADDRESS } from "./core.js";
import {
  type BallastEvent,
  readTransactionEvents,
  type TransactionWithMeta,
  type UnknownEvent,
} from "./events.js";

/** An event this SDK decodes: it says which account it is about. */
export type KnownEvent = Exclude<BallastEvent, UnknownEvent>;

/** A transaction that changed the account. */
export interface HistoryTransaction {
  readonly signature: Signature;
  readonly slot: bigint;
  /** When its block was produced, in Unix seconds; `null` if the node does not say. */
  readonly time: bigint | null;
  /** The account's events in it, in order. Never empty. */
  readonly events: readonly KnownEvent[];
}

export interface HistoryPage {
  /** Newest first. */
  readonly transactions: readonly HistoryTransaction[];
  /** What to pass as `before` to read further back; `null` once the account's first transaction is read. */
  readonly older: Signature | null;
  /**
   * The newest transaction the node listed, with or without an event; `null` if it listed
   * none. Passed as `until` later, it leaves only what has landed since.
   */
  readonly latest: Signature | null;
}

/** How many transactions are fetched at once: public RPCs limit the rate. */
const AT_ONCE = 2;

/** How long to wait before asking a node again, in milliseconds; then the error is the caller's. */
const PAUSES = [500, 1_000, 2_000];

/** Asks, and asks again after a pause when the node refuses, as a rate limit does. */
async function patiently<T>(ask: () => Promise<T>, wait: (ms: number) => Promise<void>) {
  for (const pause of PAUSES) {
    try {
      return await ask();
    } catch {
      await wait(pause);
    }
  }
  return await ask();
}

/**
 * Reads up to `limit` of the transactions that name `account`, before `before` or the
 * latest and after `until`, and keeps those in which the program emitted an event about the
 * account. A
 * failed transaction changed nothing and is left out. A request the node refuses is asked
 * again after a pause, a few times.
 *
 * Throws `BallastDecodeError` for an event of the program this SDK cannot decode.
 */
export async function readHistory(
  rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi>,
  account: Address,
  options: {
    readonly limit?: number;
    readonly before?: Signature;
    readonly until?: Signature;
    readonly programAddress?: Address;
    readonly eventAuthority?: Address;
    readonly wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<HistoryPage> {
  const limit = options.limit ?? 10;
  const wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const listed = await patiently(
    () =>
      rpc
        .getSignaturesForAddress(account, {
          limit,
          commitment: "confirmed",
          ...(options.before === undefined ? {} : { before: options.before }),
          ...(options.until === undefined ? {} : { until: options.until }),
        })
        .send(),
    wait,
  );
  const landed = listed.filter((one) => one.err === null);
  const transactions: HistoryTransaction[] = [];
  // Known limit: a request per transaction; an indexer's API replaces this.
  for (let at = 0; at < landed.length; at += AT_ONCE) {
    const read = await Promise.all(
      landed.slice(at, at + AT_ONCE).map(async (one) => {
        const transaction = await patiently(
          () =>
            rpc
              .getTransaction(one.signature, {
                encoding: "json",
                commitment: "confirmed",
                // Version 1 too: a node refuses a newer transaction than the caller says it reads.
                maxSupportedTransactionVersion: 1,
              })
              .send(),
          wait,
        );
        // A node may have pruned it, or not have it yet.
        const events =
          transaction === null
            ? []
            : readTransactionEvents(
                transaction as unknown as TransactionWithMeta,
                options.programAddress ?? BALLAST_PROGRAM_ADDRESS,
                options.eventAuthority ?? EVENT_AUTHORITY_ADDRESS,
              ).filter(
                (event): event is KnownEvent =>
                  event.name !== "Unknown" && event.account === account,
              );
        return { signature: one.signature, slot: one.slot, time: one.blockTime ?? null, events };
      }),
    );
    transactions.push(...read.filter((one) => one.events.length > 0));
  }
  return {
    transactions,
    older: listed.length === limit ? (listed[listed.length - 1]?.signature ?? null) : null,
    latest: listed[0]?.signature ?? null,
  };
}
