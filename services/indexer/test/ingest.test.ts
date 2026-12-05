/**
 * Ingestion (ADR 0017, "Ingestion", "Commitment and rollbacks", "Idempotency"): backfill and
 * tail, finality, rollbacks, transactions a node lists but does not return, and what the
 * indexer asks the chain.
 */
import { describe, expect, it } from "vitest";
import type { AccountSummary } from "../src/derive.js";
import type { View } from "../src/store.js";
import { KEY } from "./fake.js";
import { harness } from "./harness.js";
import { STORY_EXPECTED, shortStory, story } from "./scenario.js";

const OWNER = KEY(1);
const OTHER = KEY(2);

/** The last of `list`, which a test knows is there. */
function last<T>(list: readonly T[]): T {
  const found = list[list.length - 1];
  if (found === undefined) {
    throw new Error("empty");
  }
  return found;
}

function summaryOf(h: ReturnType<typeof harness>, account: string, view: View = "confirmed") {
  const body = h.store.summary(view, account);
  return body === undefined ? undefined : (JSON.parse(body) as AccountSummary);
}

describe("backfill", () => {
  it("indexes the program's history from its first transaction", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    const signatures = h.land(steps);
    h.chain.finalized = 2_000n;

    const report = await h.indexer.tick();

    expect(report).toEqual({
      listed: 14,
      fetched: 14,
      missing: 0,
      finalized: 0,
      dropped: 0,
      accounts: 1,
    });
    for (const view of ["confirmed", "finalized"] as const) {
      const summary = summaryOf(h, account, view);
      expect(summary?.owner).toBe(OWNER);
      expect(summary?.created?.seq).toBe("1");
      expect(summary?.events.count).toBe(STORY_EXPECTED.events);
      expect(summary?.events.missing).toBe("0");
      expect(summary?.autopilot.protections).toBe(STORY_EXPECTED.protections);
      expect(summary?.autopilot.episodes).toBe(STORY_EXPECTED.episodes);
      expect(summary?.autopilot.preventedLiquidations).toBe(STORY_EXPECTED.preventedLiquidations);
      expect(summary?.autopilot.unresolved).toBe(STORY_EXPECTED.unresolved);
      expect(summary?.autopilot.protectedValue).toBe(STORY_EXPECTED.protectedValue);
      expect(summary?.autopilot.moved).toBe(STORY_EXPECTED.moved);
      expect(summary?.flows.margin).toEqual(STORY_EXPECTED.margin);
      expect(summary?.flows.autopilot).toEqual(STORY_EXPECTED.autopilot);
      expect(summary?.withdrawals).toEqual({ pending: 0, missed: 0, paid: 1, unpaid: 0 });
    }
    expect(h.store.meta("cursor")).toBe(signatures[signatures.length - 1]);
  });

  it("pages through a history longer than one listing", async () => {
    const h = harness({ pageSize: 3 });
    const { account, steps } = await story(OWNER, 0, 1_000n);
    h.land(steps);
    h.chain.finalized = 2_000n;

    const report = await h.indexer.tick();

    expect(report.listed).toBe(14);
    const listings = h.chain.calls.filter((call) => call.method === "getSignaturesForAddress");
    // 14 in pages of 3: four full pages, then one of 2.
    expect(listings).toHaveLength(5);
    expect(summaryOf(h, account)?.events.count).toBe(STORY_EXPECTED.events);
  });

  it("asks a node only to read: four methods, none that signs or sends", async () => {
    const h = harness();
    const signatures = h.land((await story(OWNER, 0, 1_000n)).steps);
    h.chain.finalized = 1_050n;
    await h.indexer.tick();
    // A rollback, for the indexer to ask where a transaction went.
    h.chain.drop(last(signatures));
    h.chain.finalized = 2_000n;
    await h.indexer.tick();

    expect(new Set(h.chain.calls.map((call) => call.method))).toEqual(
      new Set(["getSlot", "getSignaturesForAddress", "getTransaction", "getSignatureStatuses"]),
    );
  });
});

describe("tail", () => {
  it("lists only what landed after the cursor, and fetches only what it does not keep", async () => {
    const h = harness();
    const first = await shortStory(OWNER, 0, 1_000n);
    h.land(first.steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();
    const cursor = h.store.meta("cursor");
    const fetchedBefore = h.chain.calls.filter((call) => call.method === "getTransaction").length;

    const second = await shortStory(OTHER, 0, 1_200n);
    h.land(second.steps);
    h.chain.finalized = 1_300n;
    const report = await h.indexer.tick();

    expect(report.listed).toBe(3);
    expect(report.fetched).toBe(3);
    const listing = h.chain.calls
      .filter((call) => call.method === "getSignaturesForAddress")
      .at(-1);
    expect(listing?.params[1]).toMatchObject({ until: cursor, commitment: "confirmed" });
    const fetched = h.chain.calls.filter((call) => call.method === "getTransaction").length;
    expect(fetched - fetchedBefore).toBe(3);
    expect(summaryOf(h, second.account)?.owner).toBe(OTHER);
  });

  it("does nothing when nothing landed", async () => {
    const h = harness();
    h.land((await shortStory(OWNER, 0, 1_000n)).steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();
    const before = h.store.dump();

    const report = await h.indexer.tick();

    expect(report).toEqual({
      listed: 0,
      fetched: 0,
      missing: 0,
      finalized: 0,
      dropped: 0,
      accounts: 0,
    });
    expect(h.store.dump()).toEqual(before);
  });
});
