/**
 * The keeper when things go wrong (ADR 0012, "Tests"): providers that fail, transactions the
 * network drops or lands late, a restart, and another keeper on the same accounts.
 */
import { PHOENIX_USDC_MINT } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import type { SolanaRpc } from "../src/rpc.js";
import { KEY } from "./fake.js";
import { harness, TABLE, testChain } from "./harness.js";

const A = KEY(101);

const program = (names: readonly string[]) => names.filter((name) => name !== "computeBudget");

/** A provider that refuses every request, quoting its address as a client would. */
const down = (): SolanaRpc =>
  new Proxy(
    {},
    {
      get: () => () => ({
        send: async () => {
          throw new Error("fetch failed: https://rpc.invalid/?api-key=secret");
        },
      }),
    },
  ) as SolanaRpc;

describe("RPC providers", () => {
  it("one down: the next answers, and the failures are counted against it", async () => {
    const h = await harness({
      providers: (chain) => [
        { name: "rpc1", rpc: down() },
        { name: "rpc2", rpc: chain.rpc() },
      ],
    });
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["topUpTrading"]]);
    expect(h.metrics.rpcErrors.get({ provider: "rpc1" })).toBeGreaterThan(0);
    expect(h.metrics.rpcErrors.get({ provider: "rpc2" })).toBe(0);
  });

  it("all down: the accounts stay due, health fails, and all resumes when one returns", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    h.chain.failing.add("*");
    await h.tick();
    expect(h.keeper.health().ok).toBe(false);
    // Asked again after a pause, not every tick.
    const asked = h.chain.calls.get("getProgramAccounts");
    await h.clock.advance(h.config.intervals.tick);
    await h.tick();
    expect(h.chain.calls.get("getProgramAccounts")).toBe(asked);
    for (let i = 0; i < 3; i += 1) {
      await h.clock.advance(h.config.intervals.check);
      await h.tick();
    }
    expect(h.chain.landed).toEqual([]);
    h.chain.failing.clear();
    await h.clock.advance(h.config.intervals.discover);
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["topUpTrading"]]);
    expect(h.keeper.health().ok).toBe(true);
  });

  it("failing between the check and the send: nothing is sent, and the account stays due", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    h.chain.failing.add("sendTransaction");
    await h.tick();
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "unsent",
      detail: { what: "topUpTrading" },
    });
    h.chain.failing.clear();
    await h.clock.advance(h.config.intervals.due);
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["topUpTrading"]]);
  });
});

describe("transactions", () => {
  it("dropped by the network are sent again, then given up when they expire", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    h.chain.landing = "drop";
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("sent");
    // 150 blocks, 400 ms each: it can no longer land after a minute.
    await h.clock.advance(65_000);
    expect(h.keeper.status(A)?.outcome).toBe("expired");
    // Sent once, then again every two seconds.
    expect(h.chain.calls.get("sendTransaction")).toBeGreaterThanOrEqual(30);
    h.chain.landing = "now";
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["topUpTrading"]]);
  });

  it("dropped for a while land on a later send of the same bytes", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    h.chain.landing = "drop";
    await h.tick();
    await h.clock.advance(10_000);
    h.chain.landing = "now";
    await h.clock.advance(h.config.intervals.resend);
    expect(h.chain.landed.map(program)).toEqual([["topUpTrading"]]);
    expect(h.keeper.status(A)?.outcome).toBe("landed");
  });

  it("landing late land once, however often they were sent", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    h.chain.landing = "later";
    await h.tick();
    await h.clock.advance(3 * h.config.intervals.resend);
    h.chain.land();
    await h.clock.advance(h.config.intervals.resend);
    expect(h.chain.landed).toHaveLength(1);
    expect(h.keeper.status(A)?.outcome).toBe("landed");
  });

  it("whose fate was not read are decided afresh by the next question", async () => {
    const h = await harness();
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    h.chain.landing = "later";
    h.chain.failing.add("getSignatureStatuses");
    await h.tick();
    expect(h.keeper.status(A)?.outcome).toBe("unreachable");
    h.chain.land();
    h.chain.failing.clear();
    await h.tick();
    // It landed after all: the program finds the account in band.
    expect(h.chain.landed).toHaveLength(1);
    expect(h.keeper.status(A)?.outcome).toBe("inBand");
  });

  it("too large to send are not asked about, and are told", async () => {
    // A table without the addresses it should hold.
    const chain = await testChain();
    chain.venues(TABLE, []);
    const h = await harness({ chain });
    await h.chain.account(A, {}, { rule: "topUpTrading" });
    await h.tick();
    expect(h.chain.simulated).toEqual([]);
    expect(h.keeper.status(A)).toMatchObject({
      outcome: "broken",
      detail: { reason: expect.stringMatching(/bytes: more than a transaction holds/) },
    });
    expect(h.alerts()).toEqual(["broken"]);
  });
});

describe("a restart", () => {
  it("resumes a withdrawal's second step at once", async () => {
    const chain = await testChain();
    await chain.account(A, { withdrawal: { amount: 5_000_000n, slot: chain.slot - 2n } });
    const { wrapped } = chain.associated(A);
    chain.token(wrapped, A, PHOENIX_USDC_MINT, 5_000_000n);
    const h = await harness({ chain });
    await h.tick();
    expect(h.chain.landed.map(program)).toEqual([["finishWithdrawal"]]);
    expect(h.chain.record(A)).toBeNull();
  });
});

describe("two keepers on the same accounts", () => {
  it("send one remedy's effect: the later transaction fails and costs only its fee", async () => {
    const chain = await testChain();
    const first = await harness({ chain, seed: 7 });
    const second = await harness({ chain, seed: 8, clock: first.clock });
    await chain.account(A, {}, { rule: "topUpTrading" });
    chain.landing = "later";
    await first.tick();
    await second.tick();
    expect(chain.waiting).toHaveLength(2);
    chain.land();
    await first.clock.advance(first.config.intervals.resend);
    expect(chain.landed.map(program)).toEqual([["topUpTrading"], ["topUpTrading"]]);
    const errors = [...chain.statuses.values()].filter((status) => status.err !== null);
    expect(errors).toHaveLength(1);
    expect(first.keeper.status(A)?.outcome).toBe("landed");
    expect(second.keeper.status(A)?.outcome).toBe("failed");
    // Both ask again, and find it in band.
    chain.landing = "now";
    await first.tick();
    await second.tick();
    expect(first.keeper.status(A)?.outcome).toBe("inBand");
    expect(second.keeper.status(A)?.outcome).toBe("inBand");
  });
});
