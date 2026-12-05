/**
 * An account's derived data, rule by rule (ADR 0017, "Derived data"): owner and creation,
 * settings, flows and ADR 0015's counter, withdrawals, the autopilot's episodes (A1 and A2),
 * gaps and conflicts, and that the result depends only on the events.
 */
import { decodeEvent } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import {
  type AccountSummary,
  aboveLiquidation,
  derive,
  EPISODE_GAP_SECONDS,
  type Portfolio,
  type WithdrawalRecord,
} from "../src/derive.js";
import { toJson } from "../src/json.js";
import type { Commitment, EventRow, View } from "../src/store.js";
import { accountOf, KEY } from "./fake.js";
import { T0 } from "./scenario.js";
import { event } from "./vectors.js";

const OWNER = KEY(1);
const ACCOUNT = await accountOf(OWNER, 0);

interface Spec {
  readonly vector: string;
  /** The event type, when the case names one of each. */
  readonly name?: string;
  readonly seq: bigint;
  /** Seconds after T0. */
  readonly after?: bigint;
  readonly commitment?: Commitment;
  readonly slot?: bigint;
  readonly signature?: string;
  readonly owner?: string;
}

function rows(specs: readonly Spec[]): EventRow[] {
  return specs.map((spec, i) => {
    const data = event(spec.vector, {
      ...(spec.name === undefined ? {} : { name: spec.name }),
      account: ACCOUNT,
      seq: spec.seq,
      time: T0 + (spec.after ?? 0n),
    });
    const decoded = decodeEvent(data);
    return {
      signature: spec.signature ?? `sig${i}`,
      position: 0,
      seq: spec.seq,
      name: decoded.name,
      body: JSON.stringify(toJson(decoded)),
      owner: spec.owner ?? null,
      slot: spec.slot ?? 1_000n + BigInt(i),
      blockTime: null,
      commitment: spec.commitment ?? "finalized",
    };
  });
}

function summary(specs: readonly Spec[], view: View = "confirmed"): AccountSummary {
  const derived = derive(ACCOUNT, rows(specs), view);
  if (derived === null) {
    throw new Error("nothing derived");
  }
  return JSON.parse(derived.summary) as AccountSummary;
}

function records<T>(specs: readonly Spec[], kind: string): T[] {
  return (derive(ACCOUNT, rows(specs), "confirmed")?.records ?? [])
    .filter((one) => one.kind === kind)
    .map((one) => JSON.parse(one.body) as T);
}

const CREATED: Spec = { vector: "the account is created", seq: 1n, owner: OWNER };

describe("creation", () => {
  it("takes the owner and the creation from the created event", () => {
    const found = summary([CREATED]);
    expect(found.owner).toBe(OWNER);
    expect(found.created).toMatchObject({ seq: "1", time: T0.toString() });
    expect(found.settings.inForce?.mode).toBe("protect");
  });

  it("has no owner while the creation is not indexed", () => {
    const found = summary([{ vector: "Kamino is opened", seq: 2n }]);
    expect(found.owner).toBeNull();
    expect(found.created).toBeNull();
    expect(found.events).toMatchObject({ missing: "1", firstMissing: "1" });
  });

  it("derives nothing for an account without events in the view", () => {
    expect(derive(ACCOUNT, [], "confirmed")).toBeNull();
    expect(
      derive(ACCOUNT, rows([{ ...CREATED, commitment: "confirmed" }]), "finalized"),
    ).toBeNull();
  });
});

describe("settings", () => {
  it("applies safer settings at once, schedules riskier ones, and applies them later", () => {
    const scheduled = summary([
      CREATED,
      { vector: "safer settings apply at once", seq: 2n },
      { vector: "riskier settings wait", seq: 3n },
    ]);
    expect(scheduled.settings.pending?.effectiveAt).toBeDefined();
    const applied = summary([
      CREATED,
      { vector: "safer settings apply at once", seq: 2n },
      { vector: "riskier settings wait", seq: 3n },
      { vector: "pending settings are applied after the delay", seq: 4n },
    ]);
    expect(applied.settings.pending).toBeNull();
    expect(
      records<{ change: string }>(
        [CREATED, { vector: "riskier settings wait", seq: 2n }],
        "settings",
      ).map((one) => one.change),
    ).toEqual(["created", "scheduled"]);
  });

  it("lists a change it does not know, and reads it as nothing", () => {
    const before = summary([CREATED]);
    const after = summary([
      CREATED,
      { vector: "a change value this reader does not know", seq: 2n },
    ]);
    expect(after.settings).toEqual(before.settings);
    expect(
      records<{ change: unknown }>(
        [CREATED, { vector: "a change value this reader does not know", seq: 2n }],
        "settings",
      )[1]?.change,
    ).toBe(250);
  });
});

describe("flows", () => {
  it("sums collateral by mint, and borrowing and repayments", () => {
    const found = summary([
      CREATED,
      { vector: "JLP is deposited as collateral", seq: 2n },
      { vector: "JLP is deposited as collateral", seq: 3n },
      { vector: "collateral is withdrawn", seq: 4n },
      { vector: "USDC is borrowed", seq: 5n },
      { vector: "debt is repaid", seq: 6n },
    ]);
    const jlp = found.flows.collateral.find(
      (one) => one.mint === "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
    );
    expect(jlp?.deposited).toBe("2000000");
    expect(BigInt(jlp?.net ?? "0")).toBe(2_000_000n - BigInt(jlp?.withdrawn ?? "0"));
    expect(BigInt(found.flows.borrowed)).toBeGreaterThan(0n);
    expect(BigInt(found.flows.repaid)).toBeGreaterThan(0n);
  });

  it("counts margin as ADR 0015 does: deposits add, paid withdrawals and claims subtract, floor zero", () => {
    const found = summary([
      CREATED,
      { vector: "USDC is deposited as margin", seq: 2n },
      { vector: "margin is withdrawn at once", seq: 3n },
      { vector: "a margin withdrawal is queued", seq: 4n },
      { vector: "a queued withdrawal is claimed", seq: 5n },
    ]);
    expect(found.flows.margin).toEqual({
      deposited: "1000000",
      withdrawn: "2000000",
      queued: "1000000",
      counter: "0",
    });
  });

  it("leaves out what goes to the owner's wallet and operations it does not know", () => {
    const found = summary([
      CREATED,
      { vector: "tokens go to the owner", seq: 2n },
      { vector: "lamports go to the owner", seq: 3n },
      { vector: "an operation this reader does not know", seq: 4n },
    ]);
    expect(found.flows.collateral).toEqual([]);
    expect(found.flows.margin.deposited).toBe("0");
  });

  it("keeps the last health each venue reported", () => {
    const found = summary([
      CREATED,
      { vector: "a buy of SOL is placed", seq: 2n },
      { vector: "margin is withdrawn at once", seq: 3n },
    ]);
    expect(found.lastKnown.trading).toMatchObject({ seq: "3", health: { equity: "-250000000" } });
    expect(found.lastKnown.lending).toBeNull();
    expect(found.orders).toEqual({ placed: 1, reduced: 0, cancelled: 0, other: 0 });
  });
});

describe("withdrawals", () => {
  const queued: Spec = { vector: "repay_lending asked for 500", seq: 2n };

  it("follows a queued withdrawal: pending, missed, then paid", () => {
    const pending = records<WithdrawalRecord>([CREATED, queued], "withdrawal");
    expect(pending.map((one) => one.status)).toEqual(["pending"]);
    const missed = records<WithdrawalRecord>(
      [CREATED, queued, { vector: "the payout of repay_lending's 25 USDC was not in", seq: 3n }],
      "withdrawal",
    );
    expect(missed[0]).toMatchObject({ status: "missed", missed: { clearableFrom: "385000150" } });
    const paid = records<WithdrawalRecord>(
      [
        CREATED,
        queued,
        { vector: "the payout of repay_lending's 25 USDC was not in", seq: 3n },
        { vector: "the payout of repay_lending's 25 USDC was found", seq: 4n },
      ],
      "withdrawal",
    );
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({
      seq: "2",
      status: "paid",
      repaid: "25000000",
      request: { seq: "2" },
      finished: { seq: "4", unwrapped: "25000000" },
    });
  });

  it("calls a withdrawal whose window passed without the payout unpaid", () => {
    const found = records<WithdrawalRecord>(
      [CREATED, queued, { vector: "the window passed without the payout", seq: 3n }],
      "withdrawal",
    );
    expect(found[0]).toMatchObject({ status: "unpaid", repaid: "0" });
    expect(
      summary([CREATED, queued, { vector: "the window passed", seq: 3n }]).withdrawals,
    ).toEqual({
      pending: 0,
      missed: 0,
      paid: 0,
      unpaid: 1,
    });
  });

  it("calls a withdrawal Phoenix paid at once paid", () => {
    const found = records<WithdrawalRecord>(
      [CREATED, { vector: "repay_lending repaid 500", seq: 2n }],
      "withdrawal",
    );
    expect(found[0]).toMatchObject({ status: "paid", queued: false, repaid: "500000000" });
    expect(
      summary([CREATED, { vector: "return_excess repaid 2,000", seq: 2n }]).withdrawals.paid,
    ).toBe(1);
  });

  it("keeps a finish whose request is not indexed, with no request", () => {
    const found = records<WithdrawalRecord>(
      [CREATED, { vector: "the payout of repay_lending's 25 USDC was found", seq: 3n }],
      "withdrawal",
    );
    expect(found[0]).toMatchObject({ status: "paid", request: null, seq: "3" });
  });
});

describe("the autopilot (ADR 0017, A1 and A2)", () => {
  const topUp = (seq: bigint, after: bigint): Spec => ({
    vector: "top_up_trading borrowed",
    seq,
    after,
  });
  const reduce = (seq: bigint, after: bigint): Spec => ({
    vector: "reduce_trading closed half",
    seq,
    after,
  });

  it("joins protective remedies no more than an hour apart into one episode", () => {
    const one = summary([
      CREATED,
      topUp(2n, 0n),
      reduce(3n, EPISODE_GAP_SECONDS),
      topUp(4n, 2n * EPISODE_GAP_SECONDS),
    ]);
    expect(one.autopilot.episodes).toBe(1);
    const two = summary([CREATED, topUp(2n, 0n), topUp(3n, EPISODE_GAP_SECONDS + 1n)]);
    expect(two.autopilot.episodes).toBe(2);
  });

  it("calls an episode prevented by its last remedy, and counts its value at risk before the first", () => {
    // The reduction leaves equity below maintenance; the top-up after it lifts it above.
    const prevented = summary([CREATED, reduce(2n, 0n), topUp(3n, 60n)]);
    expect(prevented.autopilot).toMatchObject({
      episodes: 1,
      preventedLiquidations: 1,
      unresolved: 0,
      protectedValue: "900000000",
    });
    const unresolved = summary([CREATED, topUp(2n, 0n), reduce(3n, 60n)]);
    expect(unresolved.autopilot).toMatchObject({
      preventedLiquidations: 0,
      unresolved: 1,
      protectedValue: "0",
    });
  });

  it("takes the collateral as the value at risk when the lending venue was in danger", () => {
    const found = summary([CREATED, { vector: "repay_lending asked for 500", seq: 2n }]);
    expect(found.autopilot.protectedValue).toBe("10002000000");
  });

  it("never counts return_excess as a protection from liquidation", () => {
    const found = summary([CREATED, { vector: "return_excess repaid 2,000", seq: 2n }]);
    expect(found.autopilot).toMatchObject({
      protections: 1,
      episodes: 0,
      byRemedy: { returnExcess: 1 },
      moved: "2000000000",
    });
  });

  it("counts a remedy tag it does not know as other, and in no episode", () => {
    for (const vector of ["every field zero but the version", "every field at its largest"]) {
      const found = summary([CREATED, { vector, name: "Protected", seq: 2n }]);
      expect(found.autopilot, vector).toMatchObject({
        protections: 1,
        episodes: 0,
        byRemedy: { other: 1 },
      });
    }
  });

  it("reads a line of zero as no position: never liquidated", () => {
    const zero = { collateral: "0", debt: "0", allowedDebt: "0", liquidationDebt: "0" };
    const flat = { equity: "0", maintenance: "0", initial: "0", notional: "0", withdrawable: "0" };
    const portfolio = (lending: object, trading: object) =>
      ({ lending: { ...zero, ...lending }, trading: { ...flat, ...trading } }) as Portfolio;
    expect(aboveLiquidation(portfolio({}, {}))).toBe(true);
    expect(aboveLiquidation(portfolio({ debt: "9", liquidationDebt: "9" }, {}))).toBe(false);
    expect(aboveLiquidation(portfolio({}, { equity: "5", maintenance: "5" }))).toBe(false);
    expect(aboveLiquidation(portfolio({}, { equity: "6", maintenance: "5" }))).toBe(true);
  });
});

describe("events", () => {
  it("counts the seqs it has not, from 1 to the last", () => {
    const found = summary([CREATED, { vector: "Kamino is opened", seq: 4n }]);
    expect(found.events).toMatchObject({ count: 2, lastSeq: "4", missing: "2", firstMissing: "2" });
  });

  it("takes one event per seq: finalized first, then the latest slot, and counts the conflict", () => {
    const specs: Spec[] = [
      CREATED,
      { vector: "Kamino is opened", seq: 2n, commitment: "finalized", slot: 10n, signature: "a" },
      { vector: "Phoenix is opened", seq: 2n, commitment: "confirmed", slot: 20n, signature: "b" },
    ];
    const found = summary(specs);
    expect(found.events).toMatchObject({ count: 2, conflicts: 1 });
    expect(found.venues).toMatchObject({ kamino: true, phoenix: false });
    const unsettled = summary([
      CREATED,
      { vector: "Kamino is opened", seq: 2n, commitment: "confirmed", slot: 10n, signature: "a" },
      { vector: "Phoenix is opened", seq: 2n, commitment: "confirmed", slot: 20n, signature: "b" },
    ]);
    expect(unsettled.venues).toMatchObject({ kamino: false, phoenix: true });
  });

  it("gives the same rows whatever order the events come in", () => {
    const specs: Spec[] = [
      CREATED,
      { vector: "Kamino is opened", seq: 2n },
      { vector: "USDC is deposited as margin", seq: 3n },
      { vector: "top_up_trading borrowed", seq: 4n },
      { vector: "repay_lending asked for 500", seq: 5n, after: 99_999n },
      { vector: "the payout of repay_lending's 25 USDC was found", seq: 6n, after: 99_999n },
    ];
    const ordered = rows(specs);
    const reversed = [...ordered].reverse();
    expect(derive(ACCOUNT, reversed, "confirmed")).toEqual(derive(ACCOUNT, ordered, "confirmed"));
  });

  it("counts newer versions and unknown venues without failing", () => {
    const found = summary([
      CREATED,
      { vector: "VenueOpened version 2 with two more bytes", seq: 2n },
      { vector: "a venue this reader does not know", seq: 3n },
      { vector: "Kamino's obligation is created again", seq: 4n },
    ]);
    expect(found.events.newer).toBe(1);
    expect(found.venues).toMatchObject({ kamino: true, reopened: 1 });
  });
});
