/**
 * The canary (ADR 0015; docs/ops/canary.md): what the keeper simulates of its owner's operations, each
 * alone, how it reads the answers, what it counts and tells, and what it does when the canary
 * cannot be read.
 */
import {
  associatedTokenAddress,
  JLP_RESERVE_ADDRESS,
  programErrorFromCode,
  type Simulation,
  USDC_MINT,
} from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import {
  CANARY_OPERATIONS,
  CANARY_STATES,
  Canary,
  type CanaryOperation,
  EXIT_OPERATIONS,
  judge,
  receiptsFor,
  worse,
} from "../src/canary.js";
import { Chain } from "../src/chain.js";
import { parseConfig } from "../src/config.js";
import { MAX_TRANSACTION_SIZE, PRICE_INSTRUCTION_SIZE } from "../src/executor.js";
import { jsonLog } from "../src/log.js";
import { keeperMetrics } from "../src/metrics.js";
import { RpcPool } from "../src/rpc.js";
import { KEY, OBLIGATION, ORDERBOOK, VENUE_ERROR } from "./fake.js";
import {
  CANARY,
  CANARY_OWNER,
  type CanaryShape,
  type LogLine,
  putCanary,
  TABLE,
  testChain,
} from "./harness.js";

const ABOVE_BORROW_CAP = 0xba11_0600;
const PRICE_CHECKS_MISSING = 0xba11_040c;
const WITHDRAWAL_PENDING = 0xba11_0706;
const SECOND = 1_000;

/** A canary on a fake chain, probed by a keeper whose clock the test moves. */
async function probing(options: { config?: Record<string, unknown>; shape?: CanaryShape } = {}) {
  const chain = await testChain();
  await putCanary(chain, options.shape);
  const config = parseConfig({
    lookupTable: TABLE,
    canary: { account: CANARY },
    ...options.config,
  });
  const metrics = keeperMetrics();
  const logs: LogLine[] = [];
  const log = jsonLog([], (line) => logs.push(JSON.parse(line) as LogLine));
  const clock = { now: Number(chain.time) * SECOND };
  const pool = new RpcPool([{ name: "rpc1", rpc: chain.rpc() }], { now: () => clock.now });
  const canary = new Canary({
    chain: new Chain(pool, config.programAddress),
    config,
    metrics,
    log,
    now: () => clock.now,
  });
  return {
    chain,
    config,
    metrics,
    logs,
    clock,
    canary,
    /** Moves the clock on, then lets the canary probe if it is due. */
    async after(ms: number) {
      clock.now += ms;
      await canary.tick();
    },
    /** The next round, a round's time on. */
    async round() {
      clock.now += config.canary.every;
      await canary.tick();
    },
    /** Each operation's state, as `/metrics` says it. */
    states: () => states(metrics.registry.render()),
    /** Each operation's rounds in a row broken, as `/metrics` says it. */
    brokenRounds: () => brokenRounds(metrics.registry.render()),
    /** The rounds counted. */
    rounds: () => counted(metrics.registry.render(), "keeper_canary_rounds_total"),
    alerts: () => logs.filter((line) => line.level === "alert"),
    said: (message: RegExp) => logs.filter((line) => message.test(line.message)),
  };
}

/** The state each operation is in, by the series set to 1; each must have exactly one. */
function states(rendered: string): Record<string, string> {
  const found: Record<string, string[]> = {};
  for (const [, labels = ""] of rendered.matchAll(/^keeper_canary_operation\{(.*)\} 1$/gm)) {
    const operation = /operation="([a-zA-Z]+)"/.exec(labels)?.[1] ?? "";
    const state = /state="([a-z]+)"/.exec(labels)?.[1] ?? "";
    found[operation] = [...(found[operation] ?? []), state];
  }
  return Object.fromEntries(
    Object.entries(found).map(([operation, set]) => {
      expect(set, operation).toHaveLength(1);
      return [operation, set[0] ?? ""];
    }),
  );
}

/** Each operation's rounds in a row broken. */
function brokenRounds(rendered: string): Record<string, number> {
  const series = rendered.matchAll(
    /^keeper_canary_broken_rounds\{operation="([a-zA-Z]+)"\} (\d+)$/gm,
  );
  return Object.fromEntries(
    [...series].map(([, operation = "", rounds = ""]) => [operation, Number(rounds)]),
  );
}

const counted = (rendered: string, name: string) =>
  Number(new RegExp(`^${name} (\\d+)$`, "m").exec(rendered)?.[1] ?? Number.NaN);

/** Every operation with `value`, but those `others` name. */
const all = <T>(value: T, others: Partial<Record<CanaryOperation, T>> = {}) =>
  Object.fromEntries(CANARY_OPERATIONS.map((operation) => [operation, others[operation] ?? value]));

/** Each operation's own transaction, as a round simulates it. */
const alone = (...operations: CanaryOperation[]) =>
  operations.map((operation) => ["computeBudget", operation]);

const ran: Simulation = { ok: true, units: 60_000, payerAfter: null, logs: [] };

/** A simulation whose instruction at `at` (the unit limit's at 0) failed with `code`. */
function failed(at: number | undefined, code: number): Simulation {
  const error =
    at === undefined ? "BlockhashNotFound" : { InstructionError: [at, { Custom: code }] };
  return { ok: false, error, programError: programErrorFromCode(code), logs: [] };
}

describe("a simulation's answer about one operation", () => {
  it("runs when it ran", () => {
    expect(judge("withdrawMargin", ran)).toEqual({ state: "runs" });
  });

  it("is refused when the program refuses it for the account's own state", () => {
    expect(judge("withdrawMargin", failed(1, WITHDRAWAL_PENDING))).toEqual({
      state: "refused",
      reason: "WithdrawalPending",
    });
    expect(judge("borrow", failed(1, ABOVE_BORROW_CAP))).toEqual({
      state: "refused",
      reason: "AboveBorrowCap",
    });
  });

  it("is broken when the program refuses it otherwise", () => {
    // A deposit checks nothing after it: no state of the account explains a refusal.
    expect(judge("depositMargin", failed(1, ABOVE_BORROW_CAP))).toEqual({
      state: "broken",
      reason: "AboveBorrowCap",
    });
    // klend refuses unchecked prices itself, before the program reads anything.
    expect(judge("withdrawCollateral", failed(1, PRICE_CHECKS_MISSING))).toEqual({
      state: "broken",
      reason: "PriceChecksMissing",
    });
  });

  it("is broken when a venue failed it", () => {
    const outcome = judge("withdrawMargin", failed(1, VENUE_ERROR));
    expect(outcome.state).toBe("broken");
    expect(outcome.reason).toMatch(/6001/);
  });

  it("is broken when what failed is not its instruction, or no instruction", () => {
    for (const simulation of [failed(0, WITHDRAWAL_PENDING), failed(undefined, VENUE_ERROR)]) {
      expect(judge("withdrawMargin", simulation).state).toBe("broken");
    }
  });

  it("keeps the worse of two outcomes of one operation, in the order of the states", () => {
    for (const [i, better] of CANARY_STATES.entries()) {
      for (const [j, other] of CANARY_STATES.entries()) {
        const kept = worse({ state: better }, { state: other });
        expect(kept.state).toBe(CANARY_STATES[Math.max(i, j)]);
      }
    }
    expect(worse(undefined, { state: "skipped" })).toEqual({ state: "skipped" });
  });

  it("names the steps of the way out among the operations", () => {
    expect(EXIT_OPERATIONS.every((operation) => CANARY_OPERATIONS.includes(operation))).toBe(true);
  });
});

describe("the receipts a deposit adds", () => {
  it("are one for one before the reserve holds anything", () => {
    expect(receiptsFor({ totalSupplySf: 0n, collateralMintTotalSupply: 0n }, 7n)).toBe(7n);
  });

  it("are the deposit's share of the reserve's liquidity, rounded down", () => {
    const reserve = { totalSupplySf: 1_050n << 60n, collateralMintTotalSupply: 1_000n };
    expect(receiptsFor(reserve, 1_050n)).toBe(1_000n);
    expect(receiptsFor(reserve, 1_051n)).toBe(1_000n);
  });

  it("are none for less than a receipt is worth", () => {
    const reserve = { totalSupplySf: 2_000n << 60n, collateralMintTotalSupply: 1n };
    expect(receiptsFor(reserve, 1_999n)).toBe(0n);
  });
});

describe("a round of the canary's probes", () => {
  it("simulates each of the owner's operations alone, as the owner, and sends nothing", async () => {
    const t = await probing();
    await t.after(0);
    expect(t.chain.simulated).toEqual(
      alone(
        "depositCollateral",
        "withdrawCollateral",
        "repay",
        "borrow",
        "depositMargin",
        "withdrawMargin",
        "placeOrder",
        "withdrawTokens",
      ),
    );
    expect(new Set(t.chain.simulatedPayers)).toEqual(new Set([CANARY_OWNER]));
    expect(t.chain.simulatedFor.every((account) => account === CANARY)).toBe(true);
    expect(t.chain.calls.get("sendTransaction")).toBeUndefined();
    // As an owner sends them, with a priority fee and no lookup table, each fits in a packet.
    for (const size of t.chain.simulatedSizes) {
      expect(size + PRICE_INSTRUCTION_SIZE).toBeLessThanOrEqual(MAX_TRANSACTION_SIZE);
    }
    expect(t.states()).toEqual(all("runs"));
    expect(t.brokenRounds()).toEqual(all(0));
    expect(t.rounds()).toBe(1);
    expect(t.alerts()).toEqual([]);
    expect(t.said(/the keeper probes the canary/)).toHaveLength(1);
  });

  it("probes again when due, and not before", async () => {
    const t = await probing({ config: { canary: { account: CANARY, every: 120 } } });
    await t.after(0);
    await t.after(119 * SECOND);
    expect(t.rounds()).toBe(1);
    await t.after(SECOND);
    expect(t.rounds()).toBe(2);
    expect(t.chain.simulated).toHaveLength(2 * CANARY_OPERATIONS.length);
    expect(t.said(/the keeper probes the canary/)).toHaveLength(1);
  });

  it("starts the rounds' counter, and each operation's broken rounds, at zero", async () => {
    const t = await probing();
    expect(t.rounds()).toBe(0);
    expect(t.brokenRounds()).toEqual(all(0));
  });
});

describe("what the canary tells", () => {
  it("alerts once when a step of the way out breaks, counts its rounds, and says when it runs again", async () => {
    const t = await probing();
    t.chain.answers.set("withdrawMargin", { Custom: VENUE_ERROR });
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { withdrawMargin: "broken" }));
    expect(t.brokenRounds()).toEqual(all(0, { withdrawMargin: 1 }));
    expect(t.alerts()).toEqual([
      expect.objectContaining({
        kind: "canary",
        account: CANARY,
        operation: "withdrawMargin",
        exit: true,
        reason: expect.stringMatching(/6001/),
      }),
    ]);
    expect(t.metrics.registry.render()).toMatch(/keeper_alerts_total\{kind="canary"\} 1/);

    // Still broken: counted, and told once.
    await t.round();
    expect(t.brokenRounds()).toEqual(all(0, { withdrawMargin: 2 }));
    expect(t.alerts()).toHaveLength(1);

    t.chain.answers.delete("withdrawMargin");
    await t.round();
    expect(t.states()).toEqual(all("runs"));
    expect(t.brokenRounds()).toEqual(all(0));
    expect(t.said(/no longer fails on the canary/)).toEqual([
      expect.objectContaining({ operation: "withdrawMargin", state: "runs", level: "info" }),
    ]);
  });

  it("tells a broken withdrawal while its deposit is broken too", async () => {
    // In one transaction, the withdrawal would wait on the deposit, and its break would not show.
    const t = await probing();
    t.chain.answers.set("depositMargin", { Custom: VENUE_ERROR });
    t.chain.answers.set("withdrawMargin", { Custom: VENUE_ERROR });
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { depositMargin: "broken", withdrawMargin: "broken" }));
    expect(t.alerts()).toEqual([
      expect.objectContaining({ operation: "depositMargin", exit: false }),
      expect.objectContaining({ operation: "withdrawMargin", exit: true }),
    ]);
  });

  it("breaks a deposit the program refuses, which checks nothing after it, and still probes its withdrawal", async () => {
    const t = await probing();
    t.chain.answers.set("depositCollateral", { Custom: ABOVE_BORROW_CAP });
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { depositCollateral: "broken" }));
    expect(t.alerts()).toEqual([
      expect.objectContaining({
        operation: "depositCollateral",
        exit: false,
        reason: "AboveBorrowCap",
      }),
    ]);
  });

  it("breaks a withdrawal the program refuses for prices, which klend checked before it", async () => {
    const t = await probing();
    t.chain.answers.set("withdrawCollateral", { Custom: PRICE_CHECKS_MISSING });
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { withdrawCollateral: "broken" }));
    expect(t.alerts()).toEqual([
      expect.objectContaining({
        operation: "withdrawCollateral",
        exit: true,
        reason: "PriceChecksMissing",
      }),
    ]);
  });

  it("names the market an order failed on", async () => {
    const t = await probing();
    t.chain.answers.set("placeOrder", { Custom: VENUE_ERROR });
    await t.after(0);
    expect(t.alerts()).toEqual([
      expect.objectContaining({ operation: "placeOrder", exit: false, market: ORDERBOOK }),
    ]);
  });

  it("says once, and alerts nothing, of a refusal the account's own state explains", async () => {
    const t = await probing();
    t.chain.answers.set("borrow", { Custom: ABOVE_BORROW_CAP });
    await t.after(0);
    await t.round();
    expect(t.states()).toEqual(all("runs", { borrow: "refused" }));
    expect(t.brokenRounds()).toEqual(all(0));
    expect(t.alerts()).toEqual([]);
    expect(t.said(/does not run on the canary/)).toEqual([
      expect.objectContaining({ operation: "borrow", state: "refused", reason: "AboveBorrowCap" }),
    ]);
  });

  it("keeps the broken rounds through a round that skips the operation, and tells no recovery", async () => {
    const t = await probing();
    const ownerUsdc = await associatedTokenAddress(CANARY_OWNER, USDC_MINT);
    const account = t.chain.stored.get(ownerUsdc);
    t.chain.answers.set("withdrawTokens", { Custom: VENUE_ERROR });
    await t.after(0);
    expect(t.brokenRounds()).toEqual(all(0, { withdrawTokens: 1 }));

    // Skipped: nothing is learned of it, so its count stands.
    t.chain.stored.delete(ownerUsdc);
    await t.round();
    expect(t.states()).toEqual(all("runs", { withdrawTokens: "skipped" }));
    expect(t.brokenRounds()).toEqual(all(0, { withdrawTokens: 1 }));
    expect(t.said(/no longer fails/)).toEqual([]);
    expect(t.said(/does not run on the canary/)).toEqual([
      expect.objectContaining({
        operation: "withdrawTokens",
        state: "skipped",
        reason: "the owner has no associated USDC account",
        brokenRounds: 1,
      }),
    ]);

    // Broken again, with no round between that ran it: its second round in a row, told once.
    expect(account).toBeDefined();
    if (account !== undefined) {
      t.chain.stored.set(ownerUsdc, account);
    }
    await t.round();
    expect(t.brokenRounds()).toEqual(all(0, { withdrawTokens: 2 }));
    expect(t.alerts()).toHaveLength(1);
  });

  it("keeps every count through a round that does not finish", async () => {
    const t = await probing();
    t.chain.answers.set("withdrawMargin", { Custom: VENUE_ERROR });
    await t.after(0);
    t.chain.failing.add("simulateTransaction");
    await t.round();
    expect(t.said(/the canary was not probed/)).toEqual([
      expect.objectContaining({ level: "warn", account: CANARY }),
    ]);
    expect(t.rounds()).toBe(1);
    expect(t.states()).toEqual(all("runs", { withdrawMargin: "broken" }));
    expect(t.brokenRounds()).toEqual(all(0, { withdrawMargin: 1 }));

    t.chain.failing.clear();
    await t.after(t.config.intervals.due);
    expect(t.rounds()).toBe(2);
    expect(t.brokenRounds()).toEqual(all(0, { withdrawMargin: 2 }));
    expect(t.alerts()).toHaveLength(1);
  });
});

describe("what a probe needs", () => {
  it("skips what moves idle tokens the canary lacks, probes the rest, and says so once", async () => {
    const t = await probing({ shape: { idle: 999_999n } });
    await t.after(0);
    expect(t.chain.simulated).toEqual(
      alone("withdrawCollateral", "borrow", "withdrawMargin", "placeOrder"),
    );
    const skipped = {
      depositCollateral: "skipped",
      repay: "skipped",
      depositMargin: "skipped",
      withdrawTokens: "skipped",
    } as const;
    expect(t.states()).toEqual(all("runs", skipped));
    expect(t.said(/does not run on the canary/)).toContainEqual(
      expect.objectContaining({
        operation: "depositCollateral",
        state: "skipped",
        reason:
          "the canary's collateral token account holds 999999, less than the 1000000 a probe moves",
      }),
    );
    await t.round();
    expect(t.said(/does not run on the canary/)).toHaveLength(Object.keys(skipped).length);
    expect(t.alerts()).toEqual([]);
  });

  it("skips the repayment without a debt as large as it repays, and still borrows", async () => {
    const t = await probing({ shape: { owed: 999_999n } });
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { repay: "skipped" }));
    expect(t.said(/does not run on the canary/)).toEqual([
      expect.objectContaining({
        operation: "repay",
        reason: "the canary owes 999999, less than the 1000000 a probe repays",
      }),
    ]);
  });

  it("skips the withdrawal of collateral when the obligation holds less than it withdraws", async () => {
    const t = await probing({ shape: { deposited: 999_999n } });
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { withdrawCollateral: "skipped" }));
    expect(t.said(/does not run on the canary/)).toEqual([
      expect.objectContaining({
        operation: "withdrawCollateral",
        reason:
          "the canary's obligation holds 999999 receipts, less than the 1000000 a probe withdraws",
      }),
    ]);
  });

  it("skips the withdrawal of collateral when the amount is worth no receipt", async () => {
    const t = await probing({ config: { canary: { account: CANARY, amount: 1_000 } } });
    // A receipt worth a million tokens: 10^12 of liquidity for 10^6 receipts.
    const reserve = t.chain.stored.get(JLP_RESERVE_ADDRESS);
    expect(reserve).toBeDefined();
    if (reserve !== undefined) {
      const view = new DataView(reserve.data.buffer, reserve.data.byteOffset);
      view.setBigUint64(224, 1_000_000_000_000n, true);
      view.setBigUint64(2_592, 1_000_000n, true);
    }
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { withdrawCollateral: "skipped" }));
    expect(t.said(/does not run on the canary/)).toEqual([
      expect.objectContaining({
        operation: "withdrawCollateral",
        reason: "1000 of collateral is no receipt at the reserve's rate",
      }),
    ]);
  });

  it("skips the withdrawal of tokens without the owner's USDC account", async () => {
    const t = await probing({ shape: { ownerUsdc: false } });
    await t.after(0);
    expect(t.states()).toEqual(all("runs", { withdrawTokens: "skipped" }));
  });

  it("moves the amount configured, and withdraws the receipts as much would add", async () => {
    const t = await probing({ config: { canary: { account: CANARY, amount: 2_000_000 } } });
    await t.after(0);
    expect(t.states()).toEqual(all("runs"));
    const data = new Map(
      t.chain.simulated.flatMap((names, i) =>
        names.map((name, j) => [name, t.chain.simulatedData[i]?.[j] ?? new Uint8Array()] as const),
      ),
    );
    const u64 = (name: string, at: number) => {
      const bytes = data.get(name) ?? new Uint8Array(at + 8);
      return new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(at, true);
    };
    // The reserve holds nothing in the fake: one receipt for one token.
    const moved = CANARY_OPERATIONS.filter((name) => name !== "placeOrder");
    expect(Object.fromEntries(moved.map((name) => [name, u64(name, 1)]))).toEqual(
      Object.fromEntries(moved.map((name) => [name, 2_000_000n])),
    );
    // The order: a buy (side 0) of one lot at one tick.
    expect([data.get("placeOrder")?.[1], u64("placeOrder", 2), u64("placeOrder", 10)]).toEqual([
      0,
      1n,
      1n,
    ]);
  });
});

describe("a canary the keeper cannot probe", () => {
  const unreadable = async (
    reason: RegExp,
    prepare: (t: Awaited<ReturnType<typeof probing>>) => void,
  ) => {
    const t = await probing();
    prepare(t);
    await t.after(0);
    expect(t.said(/the canary cannot be probed/)).toEqual([
      expect.objectContaining({
        level: "error",
        account: CANARY,
        reason: expect.stringMatching(reason),
      }),
    ]);
    expect(t.rounds()).toBe(0);
    expect(t.alerts()).toEqual([]);
    // A person must look: tried again a round later, not sooner.
    await t.after(t.config.canary.every - 1);
    expect(t.said(/the canary cannot be probed/)).toHaveLength(1);
    await t.after(1);
    expect(t.said(/the canary cannot be probed/)).toHaveLength(2);
  };

  it("when its account does not exist", () =>
    unreadable(/account does not exist/, (t) => void t.chain.stored.delete(CANARY)));

  it("when its account is not the program's", () =>
    unreadable(/not the program's/, (t) => {
      const stored = t.chain.stored.get(CANARY);
      if (stored !== undefined) {
        stored.owner = KEY(99);
      }
    }));

  it("when it has not opened both venues", () =>
    unreadable(/not opened both venues/, (t) => {
      // The lending venue's slot, as before open_kamino.
      t.chain.stored.get(CANARY)?.data.fill(0, 133, 397);
    }));

  it("when its obligation is closed", () =>
    unreadable(/obligation is closed/, (t) => void t.chain.stored.delete(OBLIGATION)));

  it("when its account does not decode", () =>
    unreadable(/account was not decoded/, (t) => {
      t.chain.stored.get(CANARY)?.data.fill(0, 0, 8);
    }));

  it("when its obligation does not decode", () =>
    unreadable(/obligation was not decoded/, (t) => {
      t.chain.stored.get(OBLIGATION)?.data.fill(0, 0, 8);
    }));

  it("when a reserve it pins does not decode", () =>
    unreadable(/the reserve \w+ was not decoded/, (t) => {
      t.chain.stored.get(JLP_RESERVE_ADDRESS)?.data.fill(0, 0, 8);
    }));

  it("tries again soon when the chain does not answer, and tells it as a warning", async () => {
    const t = await probing();
    t.chain.failing.add("getMultipleAccounts");
    await t.after(0);
    expect(t.said(/the canary was not probed/)).toEqual([
      expect.objectContaining({ level: "warn", account: CANARY }),
    ]);
    t.chain.failing.clear();
    await t.after(t.config.intervals.due);
    expect(t.rounds()).toBe(1);
  });

  it("is not made without an account to probe", async () => {
    const chain = await testChain();
    const config = parseConfig({ lookupTable: TABLE });
    const pool = new RpcPool([{ name: "rpc1", rpc: chain.rpc() }], { now: () => 0 });
    expect(
      () =>
        new Canary({
          chain: new Chain(pool, config.programAddress),
          config,
          metrics: keeperMetrics(),
          log: jsonLog([], () => undefined),
          now: () => 0,
        }),
    ).toThrow(/canary.account/);
  });
});
