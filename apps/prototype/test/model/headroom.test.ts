import { type BallastMath, loadBallastMath, type Settings } from "@ballast/math";
import { beforeAll, describe, expect, it } from "vitest";
import { open } from "../../src/model/account.js";
import {
  aloneHeadroom,
  firstMove,
  RANGE,
  type RiskMap,
  riskMap,
  WHAT_IF_STEP,
} from "../../src/model/headroom.js";
import { DEFAULT_SETTINGS, jlpBasket, OPENING, OPENING_PRICES } from "../../src/model/market.js";

let math: BallastMath;
let protect: RiskMap;
let off: RiskMap;

const jlp = jlpBasket(OPENING_PRICES);
const opened = open(OPENING, jlp, OPENING_PRICES);
const map = (settings: Settings): RiskMap => riskMap(opened, jlp, OPENING_PRICES, math, settings);

beforeAll(async () => {
  math = await loadBallastMath();
  protect = map(DEFAULT_SETTINGS);
  off = map({ ...DEFAULT_SETTINGS, mode: "off" });
});

describe("headroom", () => {
  it("bounds each venue on one side only: Kamino falls, Phoenix rises", () => {
    const { kamino, phoenix } = aloneHeadroom(opened, jlp, OPENING_PRICES);
    expect(kamino).toBeLessThan(0);
    expect(phoenix).toBeGreaterThan(0);
  });

  it("is each venue's own without the autopilot acting", () => {
    for (const mode of ["off", "warnOnly"] as const) {
      const { headroom } = map({ ...DEFAULT_SETTINGS, mode });
      expect(headroom.up).toBe(headroom.phoenix);
      expect(headroom.down).toBe(headroom.kamino);
    }
  });

  it("is wider on both sides with the autopilot protecting", () => {
    const { headroom } = protect;
    expect(headroom.up).not.toBeNull();
    expect(headroom.up ?? 0).toBeGreaterThan(headroom.phoenix ?? RANGE);
    // Falling, the hedge's profit repays Kamino all the way to the edge of the range.
    expect(headroom.down).toBeNull();
  });
});

describe("what if", () => {
  it("covers −90% to +90% in steps of 1%", () => {
    for (const { whatIf } of [protect, off]) {
      expect(whatIf.map((point) => point.move)).toEqual(
        Array.from({ length: 181 }, (_, i) => (i - 90) * WHAT_IF_STEP),
      );
    }
  });

  it("does nothing at no move", () => {
    const now = protect.whatIf.find((point) => point.move === 0);
    expect(now?.actions).toEqual([]);
    expect(now?.beyond).toBe(false);
    expect(now?.alone).toEqual([]);
  });

  it("is beyond the headroom exactly past it, and stays beyond further out", () => {
    for (const { headroom, whatIf } of [protect, off]) {
      for (const point of whatIf) {
        const beyond =
          (headroom.up !== null && point.move >= headroom.up) ||
          (headroom.down !== null && point.move <= headroom.down);
        expect(point.beyond, `${point.move}`).toBe(beyond);
      }
    }
  });

  it("marks the venues that would have liquidated alone", () => {
    const { headroom, whatIf } = protect;
    for (const point of whatIf) {
      expect(point.alone.includes("kamino")).toBe(
        headroom.kamino !== null && point.move <= headroom.kamino,
      );
      expect(point.alone.includes("phoenix")).toBe(
        headroom.phoenix !== null && point.move >= headroom.phoenix,
      );
    }
  });

  it("adds up the autopilot's actions on the way, more of them further out", () => {
    const at = (move: number) => protect.whatIf.find((point) => point.move === move);
    const up = at(3_000);
    expect(up?.actions.map((total) => total.kind)).toEqual(["topUpTrading"]);
    const down = at(-3_000);
    expect(down?.actions.map((total) => total.kind)).toEqual(["returnExcess"]);
    const count = (move: number) =>
      at(move)?.actions.reduce((sum, total) => sum + total.count, 0) ?? 0;
    expect(count(6_000)).toBeGreaterThanOrEqual(count(3_000));
    expect(count(-6_000)).toBeGreaterThanOrEqual(count(-3_000));
  });

  it("reduces the hedge past the headroom up, and no venue liquidates with Ballast", () => {
    const edge = protect.whatIf.at(-1);
    expect(edge?.beyond).toBe(true);
    expect(edge?.actions.some((total) => total.kind === "reduceTrading")).toBe(true);
    expect(protect.whatIf.every((point) => point.liquidated.length === 0)).toBe(true);
  });

  it("lets the venues liquidate when the autopilot is off", () => {
    expect(off.whatIf.at(-1)?.liquidated).toEqual(["phoenix"]);
    expect(off.whatIf.at(0)?.liquidated).toEqual(["kamino"]);
    expect(off.whatIf.every((point) => point.actions.length === 0)).toBe(true);
  });
});

describe("firstMove", () => {
  it("finds the first whole basis point at which something happens", () => {
    expect(firstMove(1, (move) => move >= 1_234)).toBe(1_234);
    expect(firstMove(-1, (move) => move <= -4_321)).toBe(-4_321);
  });

  it("is zero if it happens already, null if not even at the edge", () => {
    expect(firstMove(1, () => true)).toBe(0);
    expect(firstMove(-1, () => false)).toBeNull();
    expect(firstMove(1, (move) => move > RANGE)).toBeNull();
  });
});
