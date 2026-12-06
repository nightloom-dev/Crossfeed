import { jlpBasket, jlpHolds, OPENING, OPENING_PRICES, open } from "@ballast/sdk/risk";
import { describe, expect, it } from "vitest";
import { jlpToMatch } from "../src/hedge.js";

describe("the JLP that evens out an oversized short", () => {
  const jlp = jlpBasket(OPENING_PRICES);
  const opened = open(OPENING, jlp, OPENING_PRICES);
  const held = jlpHolds(jlp, opened.jlp).sol;
  // The SOL short a tenth larger than the SOL inside the JLP.
  const short = (held * 11n) / 10n;
  const model = {
    ...opened,
    positions: { ...opened.positions, sol: { ...opened.positions.sol, size: -short } },
  };

  it("is in the JLP's own base units: a tenth more JLP, not a thousand times that", () => {
    const more = jlpToMatch(model, jlp, ["sol"]);
    expect(more).toBeGreaterThanOrEqual((opened.jlp * 99n) / 1_000n);
    expect(more).toBeLessThan((opened.jlp * 101n) / 1_000n);
  });

  it("holds the whole short once added", () => {
    const more = jlpToMatch(model, jlp, ["sol"]);
    expect(jlpHolds(jlp, opened.jlp + more).sol).toBeGreaterThanOrEqual(short);
  });

  it("is nothing for a short the JLP covers", () => {
    expect(jlpToMatch(opened, jlp, ["sol"])).toBe(0n);
  });
});
