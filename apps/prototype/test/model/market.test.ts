import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  JLP_PRICE,
  jlpBasket,
  jlpHolds,
  jlpPrice,
  movePrices,
  OPENING,
  type Prices,
  perAsset,
  scalePrices,
} from "../../src/model/market.js";

const usd = (dollars: number): bigint => BigInt(dollars) * 1_000_000n;

/** The backtest's test prices (`jlp.rs`), so the basket can be checked against its numbers. */
const PRICES: Prices = { sol: usd(100), eth: usd(2_000), btc: usd(50_000) };

describe("JLP as a basket", () => {
  it("is worth its price where it starts", () => {
    const jlp = jlpBasket(PRICES);
    expect(jlpPrice(jlp, PRICES)).toBe(JLP_PRICE);
    // One JLP holds 45.58% of $3.472 in SOL at $100.
    const held = jlpHolds(jlp, 1_000_000_000n);
    expect(held.sol).toBe(15_825_376n);
    expect(held.btc).toBe(6_360n);
  });

  it("follows each asset by its weight", () => {
    const jlp = jlpBasket(PRICES, usd(10));
    // SOL +10% moves JLP by 10% of SOL's 45.58% weight.
    expect(jlpPrice(jlp, { ...PRICES, sol: usd(110) })).toBe(10_455_800n);
    // Everything −100%: only the stablecoins are left.
    expect(
      jlpPrice(
        jlp,
        perAsset(() => 0n),
      ),
    ).toBe(3_770_000n);
  });

  it("refuses weights above 100%", () => {
    expect(() =>
      jlpBasket(
        PRICES,
        JLP_PRICE,
        perAsset(() => 4_000n),
      ),
    ).toThrow(RangeError);
  });
});

describe("price moves", () => {
  it("moves every price by the same share", () => {
    expect(movePrices(PRICES, 1_500)).toEqual({ sol: usd(115), eth: usd(2_300), btc: usd(57_500) });
    expect(movePrices(PRICES, -10_000)).toEqual(perAsset(() => 0n));
    expect(() => movePrices(PRICES, -10_001)).toThrow(RangeError);
  });

  it("scales prices by millionths", () => {
    expect(scalePrices(PRICES, 1_000_000)).toEqual(PRICES);
    expect(scalePrices(PRICES, 1_250_000).sol).toBe(usd(125));
    expect(() => scalePrices(PRICES, 0)).toThrow(RangeError);
    expect(() => scalePrices(PRICES, 1.5)).toThrow(RangeError);
  });
});

describe("the defaults", () => {
  it("are the backtest's 2× settings", () => {
    expect(DEFAULT_SETTINGS.trading).toEqual({ min: 60_000, target: 90_000, max: 150_000 });
    expect(DEFAULT_SETTINGS.lending).toEqual({
      target: 7_000,
      trigger: 8_500,
      borrowCapLtv: 7_500,
    });
    // $50 for every $10 000 of capital.
    expect(DEFAULT_SETTINGS.returnThreshold).toBe((OPENING.capital * 50n) / 10_000n);
    expect(DEFAULT_SETTINGS.mode).toBe("protect");
  });
});
