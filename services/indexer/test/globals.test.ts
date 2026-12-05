/** The global metrics (ADR 0017, "Global metrics"): sums over accounts, and what cannot be. */
import { describe, expect, it } from "vitest";
import type { AccountSummary } from "../src/derive.js";
import { globalMetrics, NOT_COMPUTABLE } from "../src/globals.js";
import { KEY } from "./fake.js";
import { harness } from "./harness.js";
import { STORY_EXPECTED, shortStory, story } from "./scenario.js";

const A = KEY(1);
const B = KEY(2);

describe("globalMetrics", () => {
  it("sums every account in the view", async () => {
    const h = harness();
    h.land((await story(A, 0, 1_000n)).steps);
    h.land((await story(B, 0, 1_003n)).steps);
    h.land((await shortStory(A, 1, 1_500n)).steps);
    h.chain.finalized = 1_499n;
    await h.indexer.tick();

    const metrics = JSON.parse(h.store.globals("confirmed") ?? "{}") as ReturnType<
      typeof globalMetrics
    >;
    expect(metrics.accounts).toEqual({
      total: 3,
      owners: 2,
      // The stories end with protect settings in force; the short one keeps its first.
      byMode: { off: 0, warnOnly: 0, protect: 3, other: 0 },
      withKamino: 3,
      withPhoenix: 2,
      incomplete: 0,
    });
    expect(metrics.autopilot).toMatchObject({
      protections: 2 * STORY_EXPECTED.protections,
      episodes: 2 * STORY_EXPECTED.episodes,
      preventedLiquidations: 2 * STORY_EXPECTED.preventedLiquidations,
      protectedValue: (2n * BigInt(STORY_EXPECTED.protectedValue)).toString(),
    });
    expect(metrics.withdrawals).toEqual({ pending: 0, missed: 0, paid: 2, unpaid: 0 });
    expect(metrics.flows.collateral).toEqual([
      {
        mint: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
        deposited: "3000000",
        withdrawn: "0",
        net: "3000000",
      },
    ]);
    expect(metrics.flows.margin.deposited).toBe("2000000");
    expect(metrics.orders.placed).toBe(2);
    expect(metrics.indexed).toMatchObject({ transactions: 31, events: 33 });
    // The finalized view holds what finalized: the short story's account is not in it yet.
    const finalized = JSON.parse(h.store.globals("finalized") ?? "{}") as typeof metrics;
    expect(finalized.accounts.total).toBe(2);
    expect(finalized.indexed.slot).toBe("1133");
  });

  it("counts an account with a gap as incomplete, and an unknown mode as other", () => {
    const base = {
      owner: null,
      events: { missing: "2" },
      settings: { inForce: { mode: 9 } },
      venues: { kamino: false, phoenix: false, reopened: 0 },
      withdrawals: { pending: 1, missed: 0, paid: 0, unpaid: 0 },
      orders: { placed: 0, reduced: 0, cancelled: 0, other: 0 },
      autopilot: {
        protections: 0,
        byRemedy: { topUpTrading: 0, repayLending: 0, returnExcess: 0, reduceTrading: 0, other: 0 },
        episodes: 0,
        preventedLiquidations: 0,
        unresolved: 0,
        protectedValue: "0",
        moved: "0",
      },
      flows: {
        collateral: [],
        margin: { deposited: "0", withdrawn: "0", queued: "0", counter: "0" },
        borrowed: "0",
        repaid: "0",
        autopilot: { toppedUp: "0", withdrawn: "0" },
      },
    } as unknown as AccountSummary;
    const metrics = globalMetrics("confirmed", [base], { slot: null, transactions: 0, events: 0 });
    expect(metrics.accounts).toMatchObject({ total: 1, owners: 0, incomplete: 1 });
    expect(metrics.accounts.byMode.other).toBe(1);
    expect(metrics.withdrawals.pending).toBe(1);
  });

  it("says which metrics of ballast.md section 11 it cannot give, and why", () => {
    const metrics = globalMetrics("finalized", [], { slot: null, transactions: 0, events: 0 });
    expect(metrics.notComputable.map((one) => one.metric)).toEqual([
      "amountSaved",
      "flightVolume",
      "capital",
      "kaminoJlpShare",
      "yieldingCapitalShare",
    ]);
    expect(metrics.notComputable).toBe(NOT_COMPUTABLE);
    expect(NOT_COMPUTABLE.every((one) => one.reason.length > 40)).toBe(true);
  });
});
