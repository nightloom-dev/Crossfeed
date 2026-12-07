/** The crash test on the model: what happens to each of the two accounts in each scenario. */
import { loadBallastMath } from "@ballast/math";
import { describe, expect, it } from "vitest";
import {
  type CrashEvent,
  type CrashTest,
  crashLevels,
  crashTest,
  hasPositions,
  netValue,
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

  it("rises by a quarter in twelve hours and comes back in twelve more, every asset alike", () => {
    const { sol, btc } = crashLevels("rally");
    expect(sol).toHaveLength(1441);
    expect([sol[0], sol[720], sol[1440]]).toEqual([1_000_000, 1_250_000, 1_000_000]);
    // Never past the start or the top, which it touches once each.
    expect(sol.filter((level) => level <= 1_000_000 || level >= 1_250_000)).toHaveLength(3);
    expect(btc).toEqual(sol);
    expect(test.start).toBeNull();
  });

  it("strays from the straight path as a price does, by the same turns on every run", () => {
    const { sol } = crashLevels("rally");
    const falls = sol.slice(1, 721).filter((level, minute) => level < (sol[minute] ?? 0));
    // A broken line: on the way up it falls back one minute in five.
    expect(falls.length).toBeGreaterThan(100);
    expect(crashLevels("rally").sol).toEqual(sol);
    // Within 2.6% of the straight line, as the reaches of its turns add up to.
    for (const [minute, level] of sol.entries()) {
      const straight = 1_000_000 + (250_000 * Math.min(minute, 1440 - minute)) / 720;
      expect(Math.abs(level - straight)).toBeLessThanOrEqual(25_500);
    }
  });

  it("starts both accounts alike, a frame per minute", () => {
    expect(test.frames).toHaveLength(1441);
    expect(test.frames[0]?.plain).toEqual(test.frames[0]?.guarded);
    expect(test.frames[720]?.prices.sol).toBe(225_000_000n);
    expect(test.frames[1440]?.prices).toEqual(test.frames[0]?.prices);
  });

  it("has Phoenix liquidate the plain account's hedge, and only that", () => {
    expect(tally(test, "plain")).toEqual({ phoenixLiquidation: 1 });
    const liquidation = test.events.find((one) => one.account === "plain");
    // A rise of 14.9%: the hedge's margin is gone while Kamino holds collateral to spare.
    expect(liquidation?.minute).toBe(436);
    expect(hasPositions(frame(435).plain)).toBe(true);
    expect(hasPositions(frame(436).plain)).toBe(false);
  });

  it("has the autopilot top the margin up instead, return it on the way back, and keep the hedge", () => {
    expect(tally(test, "guarded")).toEqual({ topUpTrading: 4, returnExcess: 2 });
    expect(hasPositions(frame(1440).guarded)).toBe(true);
  });

  it("ends where it began: the plain account a fifth poorer, the guarded one whole", () => {
    const worth = (name: CrashEvent["account"], minute: number) =>
      netValue(frame(minute)[name], test.jlp, frame(minute).prices);
    // Unhedged from the liquidation on, it rose with crypto and fell with it from higher up.
    expect(worth("plain", 720)).toBeGreaterThan(worth("plain", 0));
    expect(worth("plain", 1440)).toBe(16_152_744_503n);
    expect(worth("guarded", 1440)).toBe(worth("guarded", 0));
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
