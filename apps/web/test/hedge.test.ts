import { jlpBasket, jlpHolds, OPENING, OPENING_PRICES, open } from "@ballast/sdk/risk";
import { describe, expect, it } from "vitest";
import { jlpToMatch, lotSizes, rebalanceOf } from "../src/hedge.js";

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

describe("what a short lacks, in Phoenix's lots", () => {
  const jlp = jlpBasket(OPENING_PRICES);
  // A small account: half a percent of its BTC is far less than a lot.
  const opened = open({ ...OPENING, capital: OPENING.capital / 100n }, jlp, OPENING_PRICES);
  const held = jlpHolds(jlp, opened.jlp).btc;
  // BTC's market trades lots of 0.0001 BTC: 100,000 billionths.
  const lots = lotSizes(new Map([["BTC", { symbol: "BTC", baseLotsDecimals: 4, markPrice: 0n }]]));
  const lacking = (lack: bigint) => ({
    ...opened,
    positions: { ...opened.positions, btc: { ...opened.positions.btc, size: -(held - lack) } },
  });

  it("is a lot for each asset whose market was read, and 1 for the others", () => {
    expect(lots.btc).toBe(100_000n);
    expect(lots.sol).toBe(1n);
  });

  it("asks for nothing less than one lot: no order could short it", () => {
    expect(rebalanceOf(lacking(99_999n), jlp, [], lots).add.btc).toBe(0n);
  });

  it("asks for a lot or more", () => {
    expect(rebalanceOf(lacking(100_000n), jlp, [], lots).add.btc).toBe(100_000n);
  });
});
