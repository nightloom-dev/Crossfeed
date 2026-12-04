/** The crash test on the model: what happens to each of the two accounts in each scenario. */
import { loadBallastMath } from "@ballast/math";
import { describe, expect, it } from "vitest";
import {
  type CrashEvent,
  type CrashTest,
  crashLevels,
  crashTest,
  hasPositions,
} from "../src/risk/index.js";

const math = await loadBallastMath();

/** How many times each thing happened to `account`. */
const tally = (test: CrashTest, account: CrashEvent["account"]) => {
  const counts: Record<string, number> = {};
  for (const { event } of test.events.filter((one) => one.account === account)) {
    const name = event.kind === "acted" ? event.action.kind : event.kind;
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
};

describe("the invented rally", () => {
  const test = crashTest("rally", math);
  const frame = (minute: number) => {
    const found = test.frames[minute];
    if (found === undefined) {
      throw new Error(`no frame ${minute}`);
    }
    return found;
  };

  it("rises by a quarter in twelve hours, every asset alike", () => {
    const { sol, btc } = crashLevels("rally");
    expect(sol).toHaveLength(721);
    expect([sol[0], sol[360], sol[720]]).toEqual([1_000_000, 1_125_000, 1_250_000]);
    expect(btc).toEqual(sol);
    expect(test.start).toBeNull();
  });

  it("starts both accounts alike, a frame per minute", () => {
    expect(test.frames).toHaveLength(721);
    expect(test.frames[0]?.plain).toEqual(test.frames[0]?.guarded);
    expect(test.frames[720]?.prices.sol).toBe(225_000_000n);
  });

  it("has Phoenix liquidate the plain account's hedge, and only that", () => {
    expect(tally(test, "plain")).toEqual({ phoenixLiquidation: 1 });
    const liquidation = test.events.find((one) => one.account === "plain");
    // A rise of 14.9%: the hedge's margin is gone while Kamino holds collateral to spare.
    expect(liquidation?.minute).toBe(428);
    expect(hasPositions(frame(427).plain)).toBe(true);
    expect(hasPositions(frame(428).plain)).toBe(false);
  });

  it("has the autopilot top the margin up instead, and keep the hedge", () => {
    expect(tally(test, "guarded")).toEqual({ topUpTrading: 4 });
    expect(hasPositions(frame(720).guarded)).toBe(true);
  });
});

describe("5 and 6 February 2026", () => {
  const test = crashTest("feb2026", math);

  it("covers the two days from midnight UTC", () => {
    expect(test.frames).toHaveLength(2 * 24 * 60 + 1);
    expect(new Date((test.start ?? 0) * 1_000).toISOString()).toBe("2026-02-05T00:00:00.000Z");
  });

  it("liquidates neither account at the default 2×: the hedge pays for the fall", () => {
    expect(tally(test, "plain")).toEqual({});
    expect(tally(test, "guarded")).toEqual({ topUpTrading: 3, returnExcess: 2 });
  });

  it("keeps the events in order of time", () => {
    const minutes = test.events.map((one) => one.minute);
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
  });
});
