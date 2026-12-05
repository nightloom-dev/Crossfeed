/**
 * A rebuild from scratch reaches the state the indexer reached tick by tick (ADR 0017,
 * "Rebuild"), whatever happened on the way: small pages, rollbacks, transactions landed
 * again, a node that lags, RPC errors and ticks that failed half way, repeated ticks.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { rederiveAll, upgrade } from "../src/rederive.js";
import { SchemaMismatch, Store } from "../src/store.js";
import { KEY, PASS } from "./fake.js";
import { harness } from "./harness.js";
import { KEEPER, shortStory, story } from "./scenario.js";
import { event } from "./vectors.js";

const A = KEY(1);
const B = KEY(2);

/** Ticks; whether the tick failed, as a test provokes it to. */
async function failedTick(h: ReturnType<typeof harness>): Promise<boolean> {
  try {
    await h.indexer.tick();
    return false;
  } catch {
    // The next tick goes on from what is kept.
    return true;
  }
}

function nth<T>(list: readonly T[], index: number): T {
  const found = list[index];
  if (found === undefined) {
    throw new Error(`nothing at ${index}`);
  }
  return found;
}

describe("rebuild", () => {
  it("reaches the same state from scratch as tick by tick through chaos", async () => {
    const live = harness({ pageSize: 2, fetchAtOnce: 3 });
    const a = await story(A, 0, 1_000n);
    const b = await story(B, 0, 1_005n);
    const c = await shortStory(A, 1, 1_200n);
    const { chain } = live;

    // A first part lands; the node lags on one transaction.
    const firstA = live.land(a.steps.slice(0, 6));
    live.land(b.steps.slice(0, 4));
    chain.withheld.add(nth(firstA, 2));
    chain.finalized = 1_020n;
    await live.indexer.tick();

    // More lands; a listing fails twice, a fetch fails for good half way.
    live.land(a.steps.slice(6, 10));
    live.land(b.steps.slice(4));
    chain.withheld.clear();
    chain.fail("getSignaturesForAddress", new Error("429"), new Error("429"));
    // Enough errors that a fetch fails in every round, however many run at once.
    chain.fail(
      "getTransaction",
      PASS,
      PASS,
      ...Array.from({ length: 12 }, () => new Error("down")),
    );
    expect(await failedTick(live)).toBe(true);
    chain.recover();
    chain.finalized = 1_060n;
    await live.indexer.tick();

    // A remedy lands on a fork that is abandoned; another lands again in a later slot.
    const ghost = chain.land(
      {
        signer: KEEPER,
        account: a.account,
        events: [event("return_excess repaid 2,000", { account: a.account, seq: 11n })],
      },
      1_105n,
    );
    const rest = live.land(a.steps.slice(10));
    await live.indexer.tick();
    chain.drop(ghost);
    chain.move(nth(rest, 0), 1_141n);
    live.land(c.steps);
    await live.indexer.tick();

    // Everything finalizes; the live indexer settles.
    chain.finalized = 5_000n;
    await live.indexer.tick();
    await live.indexer.tick();

    const fresh = harness({ chain });
    await fresh.indexer.tick();

    expect(live.store.counts().unsettled).toBe(0);
    expect(live.metrics.rollbacks).toBe(1);
    expect(live.store.summaries("finalized")).toHaveLength(3);
    expect(live.store.dump()).toEqual(fresh.store.dump());
  });

  it("changes nothing when a tick finds nothing new: ingestion is idempotent", async () => {
    const h = harness();
    h.land((await story(A, 0, 1_000n)).steps);
    h.chain.finalized = 1_050n;
    await h.indexer.tick();
    const once = h.store.dump();

    await h.indexer.tick();
    await h.indexer.tick();

    expect(h.store.dump()).toEqual(once);
  });

  it("derives the same rows again from the events kept, without the chain", async () => {
    const h = harness();
    h.land((await story(A, 0, 1_000n)).steps);
    h.land((await shortStory(B, 0, 2_000n)).steps);
    h.chain.finalized = 1_100n;
    await h.indexer.tick();
    const before = h.store.dump();
    const calls = h.chain.calls.length;

    expect(rederiveAll(h.store)).toBe(2);

    expect(h.store.dump()).toEqual(before);
    expect(h.chain.calls).toHaveLength(calls);
  });

  it("derives again at start when the rules changed, and only then", async () => {
    const h = harness();
    h.land((await story(A, 0, 1_000n)).steps);
    h.chain.finalized = 2_000n;
    await h.indexer.tick();
    expect(upgrade(h.store)).toBe(true);
    expect(upgrade(h.store)).toBe(false);
    const before = h.store.dump();

    h.store.setMeta("derivation", "0");
    expect(upgrade(h.store)).toBe(true);
    expect(h.store.dump()).toEqual(before);
  });
});

describe("the store's file", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir !== null) {
      rmSync(dir, { recursive: true, force: true });
      dir = null;
    }
  });

  it("keeps everything across a restart, and a rebuild starts from nothing", async () => {
    dir = mkdtempSync(join(tmpdir(), "indexer-"));
    const path = join(dir, "data", "indexer.sqlite");
    const h = harness({ store: new Store(path) });
    h.land((await story(A, 0, 1_000n)).steps);
    h.chain.finalized = 1_050n;
    await h.indexer.tick();
    const before = h.store.dump();
    const cursor = h.store.meta("cursor");
    h.store.close();

    const reopened = new Store(path);
    expect(reopened.dump()).toEqual(before);
    expect(reopened.meta("cursor")).toBe(cursor);
    reopened.close();

    const rebuilt = new Store(path, { fresh: true });
    expect(rebuilt.counts().events).toBe(0);
    expect(rebuilt.meta("cursor")).toBeNull();
    rebuilt.close();
  });

  it("refuses tables of another version, and a rebuild replaces them", () => {
    dir = mkdtempSync(join(tmpdir(), "indexer-"));
    const path = join(dir, "indexer.sqlite");
    const old = new Store(path);
    old.setMeta("schema", "0");
    old.close();

    expect(() => new Store(path)).toThrow(SchemaMismatch);
    const rebuilt = new Store(path, { fresh: true });
    expect(rebuilt.meta("schema")).toBe("1");
    rebuilt.close();
  });
});
