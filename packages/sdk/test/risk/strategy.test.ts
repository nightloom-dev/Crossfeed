import { loadBallastMath } from "@ballast/math";
import { describe, expect, it } from "vitest";
import { lending, trading } from "../../src/risk/account.js";
import { ASSETS, jlpBasket, jlpHolds, OPENING_PRICES } from "../../src/risk/market.js";
import { HEDGED_JLP, planHedgedJlp } from "../../src/risk/strategy.js";

const jlp = jlpBasket(OPENING_PRICES);
/** 3,000 JLP, in billionths. */
const COLLATERAL = 3_000_000_000_000n;

describe("the hedged JLP template", () => {
  const plan = planHedgedJlp(COLLATERAL, jlp, OPENING_PRICES);

  it("puts all of the owner's JLP on Kamino and borrows only the Phoenix margin", () => {
    expect(plan.account.jlp).toBe(COLLATERAL);
    expect(plan.loan).toBe(plan.account.margin);
    expect(plan.account.debt).toBe(plan.loan);
    expect(plan.account.idle).toBe(0n);
  });

  it("shorts the crypto the collateral holds, and no more", () => {
    const held = jlpHolds(jlp, COLLATERAL);
    for (const asset of ASSETS) {
      expect(plan.shorts[asset]).toBeGreaterThan(0n);
      expect(plan.shorts[asset]).toBeLessThanOrEqual(held[asset]);
      // Within a millionth of what the collateral holds: the model rounds the purchase down.
      expect(held[asset] - plan.shorts[asset]).toBeLessThanOrEqual(held[asset] / 1_000_000n + 1n);
      expect(plan.account.positions[asset].size).toBe(-plan.shorts[asset]);
    }
  });

  it("opens at the band's target, inside the borrow cap, and the rule finds nothing to do", async () => {
    const math = await loadBallastMath();
    const { settings } = HEDGED_JLP;
    expect(math.validateSettings(settings)).toBeUndefined();
    const health = {
      lending: lending(plan.account, jlp, OPENING_PRICES),
      trading: trading(plan.account, OPENING_PRICES),
    };
    const level = (health.trading.equity * 10_000n) / health.trading.maintenance;
    expect(level).toBeGreaterThanOrEqual(BigInt(settings.trading.target));
    expect(health.lending.debt * 10_000n).toBeLessThan(
      health.lending.collateral * BigInt(settings.lending.borrowCapLtv),
    );
    expect(math.decide(health, settings)).toEqual({ kind: "none" });
  });

  it("refuses no collateral", () => {
    expect(() => planHedgedJlp(0n, jlp, OPENING_PRICES)).toThrow(RangeError);
  });
});
