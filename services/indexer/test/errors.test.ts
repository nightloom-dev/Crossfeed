/**
 * What goes wrong on the way in (ADR 0017, "Ingestion" and "Event versions"): transactions a
 * node returns malformed, events the SDK cannot read, newer versions and unknown types,
 * transactions a node lists but does not return, and RPC errors.
 */
import { describe, expect, it } from "vitest";
import type { AccountSummary } from "../src/derive.js";
import { RpcUnavailable } from "../src/rpc.js";
import { accountOf, FakeChain, KEY, PASS } from "./fake.js";
import { type Harness, harness } from "./harness.js";
import { shortStory } from "./scenario.js";
import { event, vector } from "./vectors.js";

const OWNER = KEY(1);
const OTHER = KEY(2);

function summaryOf(h: Harness, account: string): AccountSummary | undefined {
  const body = h.store.summary("confirmed", account);
  return body === undefined ? undefined : (JSON.parse(body) as AccountSummary);
}

describe("transactions that cannot be read", () => {
  it("quarantines a malformed transaction and indexes the rest", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    const junk = h.chain.landRaw(
      { transaction: { message: { accountKeys: "no" } }, meta: {} },
      1_005n,
    );
    h.chain.finalized = 2_000n;

    const report = await h.indexer.tick();

    expect(report.fetched).toBe(4);
    expect(h.store.transaction(junk)).toMatchObject({
      status: "quarantined",
      reason: "malformed transaction: transaction.message.accountKeys is not a list of addresses",
    });
    expect(h.metrics.quarantined).toBe(1);
    expect(h.lines.filter((line) => line.level === "error")).toHaveLength(1);
    expect(summaryOf(h, account)?.events.count).toBe(3);
    // It is kept: the cursor passes it, and it is not fetched again.
    expect(h.store.meta("cursor")).not.toBeNull();
    const fetched = h.chain.calls.filter((call) => call.method === "getTransaction").length;
    await h.indexer.tick();
    expect(h.chain.calls.filter((call) => call.method === "getTransaction")).toHaveLength(fetched);
  });

  it("quarantines a transaction with an event the SDK refuses: the account shows the gap", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    const broken = h.chain.land(
      { signer: OWNER, account, events: [vector("SettingsChanged version 1 one byte short")] },
      1_030n,
    );
    h.chain.land(
      {
        signer: OWNER,
        account,
        events: [event("USDC is deposited as margin", { account, seq: 5n, slot: 1_040n })],
      },
      1_040n,
    );
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    expect(h.store.transaction(broken)?.status).toBe("quarantined");
    expect(h.store.transaction(broken)?.reason).toMatch(/^an event the SDK cannot read: /);
    const summary = summaryOf(h, account);
    expect(summary?.events).toMatchObject({
      count: 4,
      lastSeq: "5",
      missing: "1",
      firstMissing: "4",
    });
    expect(summary?.flows.margin.deposited).toBe("1000000");
  });

  it("keeps a failed transaction without fetching it: it changed nothing", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    const failed = h.chain.land({ signer: OWNER, account, failed: true }, 1_030n);
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    expect(h.store.transaction(failed)?.status).toBe("failed");
    expect(
      h.chain.calls.some((call) => call.method === "getTransaction" && call.params[0] === failed),
    ).toBe(false);
  });

  it("keeps a transaction of the program without events as quiet", async () => {
    const h = harness();
    const { account } = await shortStory(OWNER, 0, 1_000n);
    const quiet = h.chain.land({ signer: OWNER, account, events: [] }, 1_000n);
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    expect(h.store.transaction(quiet)?.status).toBe("quiet");
    expect(h.store.counts().events).toBe(0);
  });
});

describe("event versions (ADR 0005)", () => {
  it("reads a newer version as far as the SDK knows it, and counts it", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    h.chain.land(
      {
        signer: OWNER,
        account,
        events: [event("SettingsChanged version 2 with three more bytes", { account, seq: 4n })],
      },
      1_030n,
    );
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    const summary = summaryOf(h, account);
    expect(summary?.events).toMatchObject({ count: 4, newer: 1, unknown: 0, missing: "0" });
    // Its known part is read: a scheduled change.
    expect(summary?.settings.pending?.effectiveAt).toBe("1765003600");
    const [latest] = h.store.recordPage("confirmed", account, "event", { limit: 1 });
    expect(JSON.parse(latest?.body ?? "{}")).toMatchObject({
      event: { name: "SettingsChanged", version: 2, rest: "aabbcc" },
    });
  });

  it("keeps an event of an unknown type under its account, by the common header", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    const later = event("Kamino is opened", { account, seq: 4n });
    // Another discriminator: a type this SDK does not know.
    later.set([0xde, 0xad, 0xbe, 0xef, 0xde, 0xad, 0xbe, 0xef], 8);
    h.chain.land({ signer: OWNER, account, events: [later] }, 1_030n);
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    const summary = summaryOf(h, account);
    expect(summary?.events).toMatchObject({ count: 4, unknown: 1, missing: "0", lastSeq: "4" });
    expect(summary?.venues.reopened).toBe(0);
    const [latest] = h.store.recordPage("confirmed", account, "event", { limit: 1 });
    expect(JSON.parse(latest?.body ?? "{}")).toMatchObject({
      seq: "4",
      event: { name: "Unknown", discriminator: "deadbeefdeadbeef", version: 1 },
    });
  });

  it("keeps an unknown event too short for a header, under no account", async () => {
    const h = harness();
    const { account } = await shortStory(OWNER, 0, 1_000n);
    const signature = h.chain.land(
      { signer: OWNER, account, events: [vector("an event type defined later,")] },
      1_000n,
    );
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    expect(h.store.transaction(signature)?.status).toBe("events");
    expect(h.store.counts().events).toBe(1);
    expect(h.store.summaries("confirmed")).toEqual([]);
  });
});

describe("owners", () => {
  it("takes the owner from create_account, checked against the account's address", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 3, 1_000n);
    h.land(steps);
    h.chain.finalized = 2_000n;
    await h.indexer.tick();
    expect(summaryOf(h, account)?.owner).toBe(OWNER);
  });

  it("names no owner when the instruction's owner and index do not give the account", async () => {
    const h = harness();
    const account = await accountOf(OWNER, 0);
    h.chain.land(
      {
        signer: OTHER,
        account,
        create: 0,
        events: [event("the account is created", { account, seq: 1n })],
      },
      1_000n,
    );
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    const summary = summaryOf(h, account);
    expect(summary?.owner).toBeNull();
    expect(summary?.created?.seq).toBe("1");
  });

  it("reads events when the event authority comes from a lookup table", async () => {
    const h = harness();
    const account = await accountOf(OWNER, 0);
    h.chain.land(
      {
        signer: OWNER,
        account,
        create: 0,
        lookup: true,
        events: [event("the account is created", { account, seq: 1n })],
      },
      1_000n,
    );
    h.chain.finalized = 2_000n;

    await h.indexer.tick();

    expect(summaryOf(h, account)?.owner).toBe(OWNER);
  });
});

describe("transactions a node lists but does not return", () => {
  it("asks again next tick, and holds the cursor below them meanwhile", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    const signatures = h.land(steps);
    const lagging = signatures[1];
    if (lagging === undefined) {
      throw new Error("no transaction");
    }
    h.chain.withheld.add(lagging);
    h.chain.finalized = 2_000n;

    const first = await h.indexer.tick();
    expect(first).toMatchObject({ listed: 3, fetched: 2, missing: 1 });
    expect(h.store.meta("cursor")).toBe(signatures[0]);
    expect(summaryOf(h, account)?.events).toMatchObject({ count: 2, missing: "1" });

    h.chain.withheld.delete(lagging);
    const second = await h.indexer.tick();
    expect(second).toMatchObject({ listed: 2, fetched: 1, missing: 0 });
    expect(h.store.meta("cursor")).toBe(signatures[2]);
    expect(summaryOf(h, account)?.events).toMatchObject({ count: 3, missing: "0" });
  });
});

describe("RPC errors", () => {
  it("tries again after a pause when every provider failed, and counts each error", async () => {
    const h = harness();
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    h.chain.finalized = 2_000n;
    h.chain.fail("getTransaction", new Error("429"), new Error("429"));

    await h.indexer.tick();

    expect(h.metrics.rpcErrors.get("rpc1")).toBe(2);
    expect(summaryOf(h, account)?.events.count).toBe(3);
  });

  it("goes to the next provider when one fails", async () => {
    const backup = new FakeChain();
    const h = harness({ backups: [backup] });
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    for (const step of steps) {
      backup.land(step.spec, step.slot);
    }
    h.chain.finalized = 2_000n;
    backup.finalized = 2_000n;
    h.chain.fail("getSignaturesForAddress", new Error("timeout"));

    await h.indexer.tick();

    expect(h.metrics.rpcErrors.get("rpc1")).toBe(1);
    expect(backup.calls.map((call) => call.method)).toEqual(["getSignaturesForAddress"]);
    expect(summaryOf(h, account)?.events.count).toBe(3);
  });

  it("fails the tick when no provider answers, and leaves the store as it was", async () => {
    const h = harness();
    h.land((await shortStory(OWNER, 0, 1_000n)).steps);
    h.chain.finalized = 2_000n;
    const before = h.store.dump();
    h.chain.fail("getSlot", ...Array.from({ length: 4 }, () => new Error("down")));

    await expect(h.indexer.tick()).rejects.toBeInstanceOf(RpcUnavailable);
    expect(h.store.dump()).toEqual(before);
    expect(h.metrics.rpcErrors.get("rpc1")).toBe(4);
  });

  it("keeps what a failed tick wrote, and the next tick finishes the work", async () => {
    const h = harness({ fetchAtOnce: 1 });
    const { account, steps } = await shortStory(OWNER, 0, 1_000n);
    h.land(steps);
    h.chain.finalized = 2_000n;
    h.chain.fail("getTransaction", PASS, ...Array.from({ length: 4 }, () => new Error("down")));

    await expect(h.indexer.tick()).rejects.toBeInstanceOf(RpcUnavailable);
    expect(h.store.counts().transactions.events).toBe(1);
    expect(h.store.meta("cursor")).toBeNull();

    await h.indexer.tick();
    expect(summaryOf(h, account)?.events.count).toBe(3);
  });
});
