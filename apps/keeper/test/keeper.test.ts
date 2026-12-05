/**
 * The keeper's loop against a fake chain (ADR 0012, "Tests"): what it sends for each answer
 * of the program, in what order, and what it tells of an account.
 */
import { PHOENIX_USDC_MINT, SYSTEM_PROGRAM_ADDRESS } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import { type Exhaustion, KEY, MORE_ORDERBOOKS, ORDERBOOK, TOKEN_ACCOUNT_RENT } from "./fake.js";
import { harness } from "./harness.js";

const A = KEY(101);
const B = KEY(102);
const C = KEY(103);

/** The program's instructions a list of landed names holds, without the compute budget. */
const program = (names: readonly string[]) => names.filter((name) => name !== "computeBudget");

describe("an account in band", () => {
  it("is asked about once, and nothing is sent", async () => {
    const h = await harness();
    await h.chain.account(A);
    await h.tick();
    expect(h.chain.simulated.map(program)).toEqual([["topUpTrading"]]);
    expect(h.chain.landed).toEqual([]);
    expect(h.keeper.status(A)?.outcome).toBe("inBand");
  });

  it("is asked again after the check interval, not before", async () => {
    const h = await harness();
    await h.chain.account(A);
    await h.tick();
    await h.clock.advance(h.config.intervals.check - 1);
    await h.tick();
    expect(h.chain.simulated).toHaveLength(1);
    await h.clock.advance(1);
    await h.tick();
    expect(h.chain.simulated).toHaveLength(2);
  });
});

describe("a remedy the rule names", () => {
  it("is sent as simulated, and the account is asked again at once", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["topUpTrading"]]);
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "landed",
      detail: { what: "topUpTrading" },
    });
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("inBand");
    expect(h.metrics.transactions.get({ what: "topUpTrading", status: "confirmed" })).toBe(1);
  });

  it("is found by asking each remedy in order", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "returnExcess" });
    await h.tick();
    expect(h.chain.simulated.map(program)).toEqual([
      ["topUpTrading"],
      ["reduceTrading"],
      ["repayLending"],
      ["returnExcess"],
    ]);
    expect(h.chain.landed.map(program)).toEqual([["returnExcess"]]);
  });

  it("is asked about first the next time the account needs one", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "repayLending", after: "repayLending" });
    await h.tick();
    h.chain.simulated.length = 0;
    await h.tick();
    expect(h.chain.simulated.map(program)[0]).toEqual(["repayLending"]);
  });

  it("offers the price three blocks in four paid for its accounts lately", async () => {
    const h = await harness({ config: { limits: { maxPriorityPrice: 40_000 } } });
    h.chain.fees = [10, 20, 30, 1_000_000];
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    await h.tick();
    expect(h.chain.prices).toEqual([30n]);
    expect(h.chain.payers).toEqual([h.signer.address]);
  });

  it("offers no more than the configured price in congestion", async () => {
    const h = await harness({ config: { limits: { maxPriorityPrice: 40_000 } } });
    h.chain.fees = [100_000, 200_000, 300_000, 400_000];
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    await h.tick();
    expect(h.chain.prices).toEqual([40_000n]);
  });
});

describe("an account not in Protect", () => {
  it("in another mode is not asked about remedies", async () => {
    const h = await harness();
    await h.chain.account(A, { mode: "warnOnly" }, { rule: "topUpTrading" });
    await h.tick();
    expect(h.chain.simulated).toEqual([]);
    expect(h.keeper.status(A)?.outcome).toBe("off");
  });

  it("without its venues open is not asked about remedies", async () => {
    const h = await harness();
    await h.chain.account(A, { venues: false });
    await h.tick();
    expect(h.chain.simulated).toEqual([]);
    expect(h.keeper.status(A)?.outcome).toBe("notProtected");
  });

  it("whose mode turned off since it was read is told so by the program", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading", broken: null });
    await h.tick();
    // The owner turned the autopilot off: the program answers `AutopilotOff`.
    const stored = h.chain.stored.get(A);
    if (stored !== undefined) {
      stored.data[48] = 0;
    }
    await h.clock.advance(h.config.intervals.check);
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("off");
  });
});

describe("settings the owner scheduled", () => {
  it("are applied once their delay has passed", async () => {
    const h = await harness();
    const due = h.chain.time + 60n;
    await h.chain.account(A, { mode: "off", pendingAt: due });
    await h.tick();
    expect(h.chain.simulated).toEqual([]);
    await h.clock.advance(59_000);
    await h.tick();
    expect(h.chain.landed).toEqual([]);
    await h.clock.advance(1_000);
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["applySettings"]]);
    expect(h.chain.mode(A)).toBe(2);
    await h.tick();
    expect(h.chain.landed).toHaveLength(1);
  });

  it("not due by the chain's clock are asked again a little later", async () => {
    const h = await harness();
    // The chain's clock is behind the keeper's.
    await h.chain.account(A, { mode: "off", pendingAt: h.chain.time + 1n });
    await h.clock.advance(1_000);
    h.chain.time -= 5n;
    await h.tick();
    expect(h.chain.simulated.map(program)).toEqual([["applySettings"]]);
    expect(h.chain.landed).toEqual([]);
    h.chain.time += 5n;
    await h.clock.advance(h.config.intervals.due);
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["applySettings"]]);
  });
});

describe("a repayment Phoenix queues", () => {
  it("is cranked and finished in one transaction", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "repayLending", queues: true });
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["repayLending"]]);
    expect(h.chain.record(A)).not.toBeNull();
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["repayLending"], ["crank", "finishWithdrawal"]]);
    expect(h.chain.record(A)).toBeNull();
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "landed",
      detail: { what: "crankAndFinishWithdrawal" },
    });
  });

  it("waits while Phoenix's budget does not cover it, checked every few seconds", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "repayLending", queues: true, budget: false });
    await h.tick();
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("queued");
    expect(h.chain.landed).toHaveLength(1);
    h.chain.model(A).budget = true;
    await h.clock.advance(h.config.intervals.pending - 1);
    await h.tick();
    expect(h.chain.landed).toHaveLength(1);
    await h.clock.advance(1);
    await h.tick();
    expect(h.chain.landed.map(program).at(-1)).toEqual(["crank", "finishWithdrawal"]);
  });

  it("is finished from wherever it was paid, if not the associated account", async () => {
    const h = await harness();
    const elsewhere = KEY(111);
    await h.chain.account(A, { withdrawal: { amount: 5_000_000n, slot: h.chain.slot - 2n } });
    const { wrapped } = h.chain.associated(A);
    h.chain.token(elsewhere, A, PHOENIX_USDC_MINT, 5_000_000n);
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["finishWithdrawal"]]);
    expect(h.chain.record(A)).toBeNull();
    expect(h.chain.amount(elsewhere)).toBe(0n);
    expect(h.chain.amount(wrapped)).toBe(0n);
  });
});

describe("a payout that never came", () => {
  it("is noted, waited for through its window, then cleared", async () => {
    const h = await harness();
    await h.chain.account(A, { withdrawal: { amount: 5_000_000n, slot: h.chain.slot - 2n } });
    await h.tick();
    // The first miss is noted.
    expect(h.chain.landed.map(program)).toEqual([["finishWithdrawal"]]);
    expect(h.chain.record(A)?.unpaidSince).toBeGreaterThan(0n);
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("windowOpen");
    expect(h.chain.simulated.map(program).at(-1)).toEqual(["finishWithdrawal"]);
    // 150 slots later, the record is cleared without a repayment.
    await h.clock.advance(150 * 400);
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["finishWithdrawal"], ["finishWithdrawal"]]);
    expect(h.chain.record(A)).toBeNull();
  });
});

describe("a remedy waiting on a pending withdrawal", () => {
  it("is told, and the withdrawal's step runs at once", async () => {
    const h = await harness();
    await h.chain.account(
      A,
      { withdrawal: { amount: 5_000_000n, slot: h.chain.slot } },
      { rule: "returnExcess", queued: true, budget: false },
    );
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("queued");
    expect(h.chain.simulated.map(program)).toContainEqual(["returnExcess"]);
    expect(h.chain.simulated.map(program)).toContainEqual(["crank", "finishWithdrawal"]);
  });

  it("raises an alert once it waited longer than the configured time", async () => {
    const h = await harness({ config: { alerts: { pendingAfter: 60 } } });
    await h.chain.account(
      A,
      { withdrawal: { amount: 5_000_000n, slot: h.chain.slot } },
      { rule: "repayLending", queued: true, budget: false },
    );
    await h.tick();
    expect(h.alerts()).toEqual([]);
    for (let waited = 0; waited < 60_000; waited += h.config.intervals.check) {
      await h.clock.advance(h.config.intervals.check);
      await h.tick();
    }
    expect(h.alerts()).toEqual(["waiting"]);
  });

  it("does not hold back reduce_trading when the trader is below its minimum", async () => {
    const h = await harness();
    await h.chain.account(
      A,
      { withdrawal: { amount: 5_000_000n, slot: h.chain.slot } },
      { rule: "reduceTrading", urgent: true, queued: true, budget: false },
    );
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["reduceTrading"]]);
  });
});

describe("what no instruction runs", () => {
  it("is told after the configured time, once in ten minutes", async () => {
    const h = await harness({ config: { alerts: { dueAfter: 60 } } });
    await h.chain.account(A, {}, { rule: "noRemedy" });
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("noInstruction");
    expect(h.alerts()).toEqual([]);
    await h.clock.advance(60_000);
    await h.tick();
    expect(h.alerts()).toEqual(["noInstruction"]);
    await h.clock.advance(h.config.intervals.check);
    await h.tick();
    expect(h.alerts()).toEqual(["noInstruction"]);
  });
});

describe("a remedy that fails in a venue", () => {
  it("is not sent, is told at once, and asked about again soon", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading", broken: "topUpTrading" });
    await h.tick();
    expect(h.chain.landed).toEqual([]);
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "broken",
      detail: { what: "topUpTrading" },
    });
    expect(h.alerts()).toEqual(["broken"]);
    const asked = h.chain.simulated.length;
    await h.clock.advance(h.config.intervals.due);
    await h.tick();
    expect(h.chain.simulated.length).toBeGreaterThan(asked);
  });
});

describe("a reduction on crossed books (T-87)", () => {
  /** An account whose rule names a reduction, pinning three markets. */
  const reducing = async (h: Awaited<ReturnType<typeof harness>>) => {
    await h.chain.account(A, { markets: 3 }, { rule: "reduceTrading" });
  };

  it("runs out of compute; each pinned market's book is uncrossed in a transaction of its own, then it is sent", async () => {
    const h = await harness();
    await reducing(h);
    h.chain.cross(ORDERBOOK, 20);
    h.chain.cross(MORE_ORDERBOOKS[1], 5);
    await h.tick();
    expect(h.chain.simulated.map(program)).toEqual([
      ["topUpTrading"],
      ["reduceTrading"],
      ["uncross"],
      ["uncross"],
      ["uncross"],
    ]);
    expect(h.chain.landed.map(program)).toEqual([["uncross"], ["uncross"], ["uncross"]]);
    expect(h.chain.crossed(ORDERBOOK)).toBe(0);
    expect(h.chain.crossed(MORE_ORDERBOOKS[1])).toBe(0);
    expect(h.keeper.status(A)).toMatchObject({ outcome: "landed", detail: { what: "uncross" } });
    expect(h.metrics.transactions.get({ what: "uncross", status: "confirmed" })).toBe(3);
    expect(h.alerts()).toEqual([]);

    // Asked again at once: the reduction now runs.
    await h.tick();
    expect(h.chain.landed.map(program).at(-1)).toEqual(["reduceTrading"]);
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "landed",
      detail: { what: "reduceTrading" },
    });
  });

  it("uncrosses again while a crank leaves a book crossed", async () => {
    const h = await harness();
    await reducing(h);
    // Deeper than one crank matches: 32 orders each.
    h.chain.cross(ORDERBOOK, 40);
    await h.tick();
    expect(h.chain.crossed(ORDERBOOK)).toBe(8);
    // A slot later: the same cranks again, under a new blockhash.
    await h.clock.advance(400);
    await h.tick();
    expect(h.chain.crossed(ORDERBOOK)).toBe(0);
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([
      ["uncross"],
      ["uncross"],
      ["uncross"],
      ["uncross"],
      ["uncross"],
      ["uncross"],
      ["reduceTrading"],
    ]);
  });

  it("keeps the episode's start in the status across rounds, while `since` starts again (B13.4)", async () => {
    const h = await harness();
    await reducing(h);
    h.chain.cross(ORDERBOOK, 40);
    await h.tick();
    const first = h.keeper.status(A);
    expect(first).toMatchObject({ outcome: "landed", detail: { what: "uncross" } });
    expect(first?.outOfBandSince).toEqual(expect.any(String));

    await h.clock.advance(400);
    await h.tick();
    await h.tick();
    const reduced = h.keeper.status(A);
    expect(reduced).toMatchObject({
      outcome: "landed",
      detail: { what: "reduceTrading" },
      outOfBandSince: first?.outOfBandSince,
    });
    expect(reduced?.since).not.toBe(first?.since);

    // Back in band: the episode is over.
    await h.clock.advance(30_000);
    await h.tick();
    expect(h.keeper.status(A)).toMatchObject({ outcome: "inBand", outOfBandSince: null });
  });

  it.each<[Exhaustion, boolean]>([
    ["budget", true],
    ["meter", true],
    ["truncated", true],
    ["panic", false],
  ])(
    "reads a failure as want of compute by the runtime's words: %s",
    async (exhaustion, uncrosses) => {
      const h = await harness();
      h.chain.exhaustion = exhaustion;
      await reducing(h);
      h.chain.cross(ORDERBOOK, 20);
      await h.tick();
      expect(h.chain.landed.map(program)).toEqual(
        uncrosses ? [["uncross"], ["uncross"], ["uncross"]] : [],
      );
      expect(h.keeper.status(A)?.outcome).toBe(uncrosses ? "landed" : "broken");
    },
  );

  it("keeps uncrossing while the reduction stays short of compute, and alerts as out of band", async () => {
    const h = await harness({ config: { alerts: { dueAfter: 60 } } });
    await h.chain.account(A, { markets: 3 }, { rule: "reduceTrading", exhausts: "reduceTrading" });
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["uncross"], ["uncross"], ["uncross"]]);
    expect(h.alerts()).toEqual([]);
    await h.clock.advance(60_000);
    await h.tick();
    expect(h.chain.landed).toHaveLength(6);
    expect(h.alerts()).toEqual(["outOfBand"]);
  });

  it("is broken when no pinned market's crank runs", async () => {
    const h = await harness();
    await reducing(h);
    h.chain.cross(ORDERBOOK, 20);
    h.chain.answers.set("uncross", { Custom: 7 });
    await h.tick();
    expect(h.chain.landed).toEqual([]);
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "broken",
      detail: { what: "reduceTrading" },
    });
    expect(h.alerts()).toEqual(["broken"]);
  });

  it("waits while fewer transactions than its cranks may be in flight", async () => {
    const h = await harness({ config: { limits: { maxInFlight: 2 } } });
    await reducing(h);
    h.chain.cross(ORDERBOOK, 20);
    await h.tick();
    expect(h.chain.landed).toEqual([]);
    expect(h.keeper.status(A)).toMatchObject({ outcome: "unsent", detail: { what: "uncross" } });
  });

  it("is not how another remedy short of compute is answered: that one is broken", async () => {
    const h = await harness();
    await h.chain.account(A, { markets: 3 }, { rule: "topUpTrading", exhausts: "topUpTrading" });
    await h.tick();
    expect(h.chain.simulated.map(program)).toEqual([["topUpTrading"]]);
    expect(h.chain.landed).toEqual([]);
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "broken",
      detail: { what: "topUpTrading" },
    });
  });
});

describe("token accounts the owner closed", () => {
  it("are created again in the remedy's transaction, the keeper paying their rent", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" }, false);
    const before = h.chain.stored.get(h.signer.address)?.lamports ?? 0n;
    await h.tick();
    const landed = h.chain.landed.map(program)[0] ?? [];
    expect(landed.filter((name) => name === "createIdempotent").length).toBeGreaterThan(0);
    expect(landed.at(-1)).toBe("topUpTrading");
    const after = h.chain.stored.get(h.signer.address)?.lamports ?? 0n;
    expect(before - after).toBeGreaterThanOrEqual(TOKEN_ACCOUNT_RENT);
    expect(h.metrics.rentCreations.get()).toBeGreaterThan(0);
  });

  it("are created at most as often as a day's budget allows", async () => {
    const h = await harness({ config: { limits: { rentBudget: 2 } } });
    await h.chain.account(A, {}, { rule: "topUpTrading", after: "topUpTrading" }, false);
    for (let i = 0; i < 3; i += 1) {
      // The owner closes them again after each remedy.
      const { usdc, wrapped } = h.chain.associated(A);
      h.chain.stored.delete(usdc);
      h.chain.stored.delete(wrapped);
      await h.clock.advance(h.config.intervals.check);
      await h.tick();
    }
    expect(h.metrics.rentCreations.get()).toBeLessThanOrEqual(2);
    expect(h.keeper.status(A)?.outcome).toBe("rentBudgetSpent");
    expect(h.alerts()).toContain("rentBudget");
  });
});

describe("in a crash", () => {
  it("the most urgent account goes first", async () => {
    const h = await harness({ config: { limits: { maxProbes: 1 } } });
    // A: lending's excess; B: a payout window open; C: a trader near liquidation.
    await h.chain.account(A, {}, { rule: "returnExcess", broken: "returnExcess" });
    await h.chain.account(
      B,
      { withdrawal: { amount: 1n, slot: h.chain.slot, unpaidSince: h.chain.slot } },
      { rule: "none" },
    );
    await h.chain.account(C, {}, { rule: "topUpTrading", broken: "topUpTrading" });
    await h.tick();
    // B first: its window runs.
    expect(h.chain.simulatedFor[0]).toBe(B);
    expect(h.chain.simulated.map(program)[1]).toEqual(["finishWithdrawal"]);
    // All three are due again: B's window, then the trader, then the excess.
    h.chain.simulatedFor.length = 0;
    await h.clock.advance(h.config.intervals.due);
    await h.tick();
    expect([...new Set(h.chain.simulatedFor)]).toEqual([B, C, A]);
  });

  it("no more transactions wait at once than the limit", async () => {
    const h = await harness({ config: { limits: { maxInFlight: 1 } } });
    h.chain.landing = "later";
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    await h.chain.account(B, {}, { rule: "topUpTrading" });
    await h.tick();
    expect(h.executor.inFlight).toBe(1);
    expect(h.chain.waiting).toHaveLength(1);
    expect(h.keeper.status(B)).toMatchObject({
      outcome: "unsent",
      detail: { what: "topUpTrading" },
    });
    h.chain.land();
    h.chain.landing = "now";
    await h.clock.advance(h.config.intervals.resend);
    await h.keeper.settled();
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["topUpTrading"], ["topUpTrading"]]);
  });
});

describe("the endpoints' state", () => {
  it("tells nothing of an account the keeper does not follow", async () => {
    const h = await harness();
    await h.tick();
    expect(h.keeper.status(A)).toBeUndefined();
  });

  it("forgets an account once it is closed", async () => {
    const h = await harness();
    await h.chain.account(A);
    await h.tick();
    h.chain.stored.delete(A);
    await h.clock.advance(h.config.intervals.check);
    await h.tick();
    expect(h.keeper.status(A)).toBeUndefined();
  });

  it("is healthy once the accounts are listed, with every account checked lately", async () => {
    const h = await harness();
    await h.chain.account(A);
    expect(h.keeper.health()).toMatchObject({ ok: false });
    await h.tick();
    expect(h.keeper.health()).toMatchObject({ ok: true, accounts: 1 });
    expect(h.metrics.healthy.get()).toBe(1);
    h.chain.failing.add("*");
    await h.clock.advance(2 * h.config.intervals.check + 1_000);
    await h.tick();
    expect(h.keeper.health().ok).toBe(false);
    expect(h.keeper.health().reasons.join()).toMatch(/last checked/);
    // Prometheus sees it too, though the tick could read nothing (plan 11.2).
    expect(h.metrics.healthy.get()).toBe(0);
    expect(h.metrics.oldestCheck.get()).toBeGreaterThan((2 * h.config.intervals.check) / 1_000);
  });

  it("is not healthy before it listed the accounts, and Prometheus sees it", async () => {
    const h = await harness();
    h.chain.failing.add("getProgramAccounts");
    await h.tick();
    expect(h.metrics.healthy.get()).toBe(0);
    expect(h.metrics.ticks.get()).toBe(1);
  });

  it("is not healthy while the key is low, and says so", async () => {
    const h = await harness({ lamports: 1_000n });
    await h.tick();
    expect(h.keeper.health()).toMatchObject({ ok: false, balanceLamports: "1000" });
    expect(h.alerts()).toEqual(["lowBalance"]);
  });

  it("is healthy again within a minute of the key's top-up, without a restart", async () => {
    const h = await harness({ lamports: 1_000n });
    await h.tick();
    expect(h.keeper.health().ok).toBe(false);
    // The runbook's answer to `lowBalance` (README.md, "Alerts"): send the key SOL.
    h.chain.stored.set(h.signer.address, {
      owner: SYSTEM_PROGRAM_ADDRESS,
      data: new Uint8Array(),
      lamports: 1_000_000_000n,
    });
    await h.clock.advance(60_000);
    await h.tick();
    expect(h.keeper.health()).toMatchObject({ ok: true, balanceLamports: "1000000000" });
    expect(h.alerts()).toEqual(["lowBalance"]);
  });
});
