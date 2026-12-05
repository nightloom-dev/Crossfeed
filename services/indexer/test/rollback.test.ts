/**
 * Confirmed and finalized kept apart, and rollbacks (ADR 0017, "Commitment and rollbacks"):
 * a confirmed transaction is in the confirmed view at once and in the finalized one when
 * its slot is; one whose block is rolled back leaves both, and its `seq` can be taken by the
 * transaction the new fork holds instead.
 */
import type { Signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import type { AccountSummary, EventRecord } from "../src/derive.js";
import type { View } from "../src/store.js";
import { KEY } from "./fake.js";
import { type Harness, harness } from "./harness.js";
import { KEEPER, shortStory, story } from "./scenario.js";
import { event } from "./vectors.js";

const OWNER = KEY(1);

function summaryOf(h: Harness, account: string, view: View): AccountSummary | undefined {
  const body = h.store.summary(view, account);
  return body === undefined ? undefined : (JSON.parse(body) as AccountSummary);
}

function eventsOf(h: Harness, account: string, view: View): EventRecord[] {
  return h.store
    .recordPage(view, account, "event", { limit: 100 })
    .map((one) => JSON.parse(one.body) as EventRecord);
}

function at<T>(list: readonly T[], index: number): T {
  const found = list[index];
  if (found === undefined) {
    throw new Error(`nothing at ${index}`);
  }
  return found;
}

describe("commitment", () => {
  it("keeps what is only confirmed out of the finalized view", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    h.land(steps);
    // Slots 1000 to 1130: the first five are finalized.
    h.chain.finalized = 1_040n;

    await h.indexer.tick();

    expect(summaryOf(h, account, "confirmed")?.events.count).toBe(15);
    expect(summaryOf(h, account, "finalized")?.events.count).toBe(5);
    expect(summaryOf(h, account, "finalized")?.autopilot.protections).toBe(0);
    const latest = eventsOf(h, account, "confirmed")[0];
    expect(latest?.commitment).toBe("confirmed");
    expect(eventsOf(h, account, "finalized")[0]?.commitment).toBe("finalized");
    expect(h.store.counts().unsettled).toBe(9);
  });

  it("moves a transaction into the finalized view once its slot is", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    h.land(steps);
    h.chain.finalized = 1_040n;
    await h.indexer.tick();

    h.chain.finalized = 2_000n;
    const report = await h.indexer.tick();

    expect(report.fetched).toBe(0);
    expect(report.finalized).toBe(9);
    expect(summaryOf(h, account, "finalized")?.events.count).toBe(15);
    expect(h.store.counts().unsettled).toBe(0);
    const { commitment: _, ...confirmed } = summaryOf(h, account, "confirmed") ?? {};
    const { commitment: __, ...finalized } = summaryOf(h, account, "finalized") ?? {};
    expect(confirmed).toEqual(finalized);
  });

  it("holds the cursor below what is not finalized, and moves it once it is", async () => {
    const h = harness();
    const signatures = h.land((await shortStory(OWNER, 0, 1_000n)).steps);
    h.chain.finalized = 1_010n;

    await h.indexer.tick();
    expect(h.store.meta("cursor")).toBe(at(signatures, 1));

    h.chain.finalized = 1_020n;
    await h.indexer.tick();
    expect(h.store.meta("cursor")).toBe(at(signatures, 2));
  });
});

describe("rollbacks", () => {
  it("drops a confirmed transaction whose slot never finalized", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    const signatures = h.land(steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();
    expect(summaryOf(h, account, "confirmed")?.events.count).toBe(15);

    // The last three transactions' fork is abandoned; the cluster finalizes past them.
    for (const signature of signatures.slice(-3)) {
      h.chain.drop(signature);
    }
    h.chain.finalized = 1_200n;
    const report = await h.indexer.tick();

    expect(report.dropped).toBe(3);
    expect(h.metrics.rollbacks).toBe(3);
    const summary = summaryOf(h, account, "confirmed");
    expect(summary?.events.count).toBe(11);
    expect(summary?.events.lastSeq).toBe("11");
    expect(summary?.settings.pending).toBeNull();
    expect(summaryOf(h, account, "finalized")).toEqual({ ...summary, commitment: "finalized" });
    expect(h.store.counts().unsettled).toBe(0);
    expect(h.lines.filter((line) => line.level === "warn")).toHaveLength(3);
  });

  it("waits while the finalized slot is below a transaction that is no longer listed", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    const signatures = h.land(steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();

    h.chain.drop(at(signatures, 13));
    const report = await h.indexer.tick();

    expect(report.dropped).toBe(0);
    expect(h.chain.calls.some((call) => call.method === "getSignatureStatuses")).toBe(false);
    expect(summaryOf(h, account, "confirmed")?.events.count).toBe(15);
  });

  it("keeps a transaction a lagging listing misses, when a node still knows it", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    const signatures = h.land(steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();

    // The listing is cut short (a node behind), but getSignatureStatuses finds it finalized.
    const kept = at(signatures, 13);
    h.chain.finalized = 1_200n;
    h.chain.hidden.add(kept);
    const report = await h.indexer.tick();

    expect(report.dropped).toBe(0);
    expect(report.finalized).toBeGreaterThan(0);
    expect(h.store.transaction(kept)?.commitment).toBe("finalized");
    expect(summaryOf(h, account, "finalized")?.events.count).toBe(15);
  });

  it("lets another transaction take a rolled-back one's seq: one event per seq, no duplicate", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    const signatures = h.land(steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();

    // On the new fork, seq 15 is an order instead of the margin withdrawal.
    const old = at(signatures, 13);
    h.chain.drop(old);
    const replacement = h.chain.land(
      {
        signer: OWNER,
        account,
        events: [event("a sell of BTC is placed", { account, seq: 15n, slot: 1_135n })],
      },
      1_135n,
    );
    // Before the old one is settled, both are kept: a conflict, the newer slot shown.
    await h.indexer.tick();
    let summary = summaryOf(h, account, "confirmed");
    expect(summary?.events.conflicts).toBe(1);
    expect(summary?.events.count).toBe(15);
    expect(eventsOf(h, account, "confirmed")[0]?.signature).toBe(replacement);

    h.chain.finalized = 1_200n;
    await h.indexer.tick();
    summary = summaryOf(h, account, "confirmed");
    expect(summary?.events.conflicts).toBe(0);
    expect(summary?.orders.placed).toBe(2);
    expect(summary?.flows.margin.withdrawn).toBe("0");
    expect(h.store.transaction(old)).toBeUndefined();
    expect(eventsOf(h, account, "finalized")).toHaveLength(15);
  });

  it("follows a transaction that lands again in another slot", async () => {
    const h = harness();
    const { account, steps } = await story(OWNER, 0, 1_000n);
    const signatures = h.land(steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();

    const moved: Signature = at(signatures, 13);
    h.chain.move(moved, 1_150n);
    await h.indexer.tick();
    expect(h.store.transaction(moved)?.slot).toBe(1_150n);
    expect(summaryOf(h, account, "confirmed")?.events.conflicts).toBe(0);

    h.chain.finalized = 1_200n;
    const report = await h.indexer.tick();
    expect(report.dropped).toBe(0);
    expect(h.store.transaction(moved)?.commitment).toBe("finalized");
    expect(eventsOf(h, account, "finalized")[0]?.slot).toBe("1150");
  });

  it("never moves a finalized transaction, whatever a node lists", async () => {
    const h = harness();
    const signatures = h.land((await shortStory(OWNER, 0, 1_000n)).steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();
    h.store.setMeta("cursor", null);

    h.chain.move(at(signatures, 2), 1_300n);
    await h.indexer.tick();

    expect(h.store.transaction(at(signatures, 2))?.slot).toBe(1_020n);
    expect(h.lines.some((line) => line.message.includes("finalized transaction in another"))).toBe(
      true,
    );
  });

  it("drops a remedy's events with it: the keeper's protection is gone from the account", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    const remedy = h.chain.land(
      {
        signer: KEEPER,
        account,
        events: [event("top_up_trading borrowed", { account, seq: 4n, slot: 1_500n })],
      },
      1_500n,
    );
    h.chain.finalized = 1_100n;
    await h.indexer.tick();
    expect(summaryOf(h, account, "confirmed")?.autopilot.protections).toBe(1);
    expect(summaryOf(h, account, "finalized")?.autopilot.protections).toBe(0);

    h.chain.drop(remedy);
    h.chain.finalized = 1_600n;
    await h.indexer.tick();

    expect(summaryOf(h, account, "confirmed")?.autopilot.protections).toBe(0);
    expect(h.store.recordPage("confirmed", account, "protection", { limit: 10 })).toEqual([]);
  });
});
