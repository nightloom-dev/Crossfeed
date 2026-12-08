/**
 * What happened to an account since its followers were last told, read from the chain
 * without an indexer (`readHistory` of the SDK).
 */
import type { HistoryPage, KnownEvent } from "@ballast/sdk";
import type { Signature } from "@solana/kit";

/**
 * Whether followers are told of the account's health: it was `was` when they were last
 * told and is `now`. An account read for the first time, or one that held nothing on
 * either side, has no change to tell.
 */
export function healthChanged(was: string | null | undefined, now: string | null): boolean {
  // Known limit: a level that flickers at a boundary is told at every change; a hold-off when that annoys.
  return typeof was === "string" && now !== null && was !== now;
}

/** How many transactions one request lists. */
const PAGE = 25;

// Known limit: at most PAGE × MAX_PAGES transactions between two checks are told; the rest are
// skipped with the cursor. Reading the events from the indexer, which takes every one,
// replaces this.
const MAX_PAGES = 4;

/** Reads a page of the account's history: the SDK's `readHistory`, with its RPC and account. */
export type Read = (options: {
  readonly limit: number;
  readonly until?: Signature;
  readonly before?: Signature;
}) => Promise<HistoryPage>;

export interface News {
  /** The account's events since `cursor`, oldest first. */
  readonly events: readonly KnownEvent[];
  /** The newest transaction read: the cursor of the next check. */
  readonly cursor: Signature | null;
}

/**
 * The account's events that landed after `cursor`. `undefined`: the account is read for
 * the first time, and what it did before is history, not news; `null`: it had no
 * transactions when it was last read.
 */
export async function news(read: Read, cursor: Signature | null | undefined): Promise<News> {
  if (cursor === undefined) {
    return { events: [], cursor: (await read({ limit: 1 })).latest };
  }
  const pages: HistoryPage[] = [];
  let before: Signature | null = null;
  do {
    const page: HistoryPage = await read({
      limit: PAGE,
      ...(cursor === null ? {} : { until: cursor }),
      ...(before === null ? {} : { before }),
    });
    pages.push(page);
    before = page.older;
  } while (before !== null && pages.length < MAX_PAGES);
  return {
    // Pages and their transactions are newest first; a transaction's events are in order.
    events: pages
      .flatMap((page) => page.transactions)
      .reverse()
      .flatMap((transaction) => transaction.events),
    cursor: pages[0]?.latest ?? cursor,
  };
}
