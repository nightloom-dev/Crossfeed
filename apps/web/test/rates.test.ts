import { USDC_RESERVE_ADDRESS } from "@ballast/sdk";
import { jlpBasket, OPENING, OPENING_PRICES, open } from "@ballast/sdk/risk";
import { describe, expect, it } from "vitest";
import { ratesFor, ratesOf } from "../src/rates.js";

// The venues' answers as they came on 2026-12-06, cut to what is read.
const jupiter = { jlpAprBps: "3210", jlpAprPct: "32.10" };
const kamino = [
  { reserve: "2ov3CMqPBYG3jNBmmpXgK9KMW5GmU5GWZNGcwf7w3BC1", borrowApy: "0.0525" },
  { reserve: USDC_RESERVE_ADDRESS, borrowApy: "0.03650314513873365" },
];
const phoenix = {
  markets: [
    { symbol: "AAPL", annualized_funding_rate: 3.9 },
    { symbol: "SOL", annualized_funding_rate: 10.6732795265 },
    { symbol: "ETH", annualized_funding_rate: 10.9083362158 },
    { symbol: "BTC", annualized_funding_rate: -2.5 },
  ],
};

describe("today's rates from the venues' answers", () => {
  it("reads each in basis points a year", () => {
    expect(ratesOf(jupiter, kamino, phoenix)).toEqual({
      jlp: 3_210n,
      borrow: 365n,
      funding: { sol: 1_067n, eth: 1_091n, btc: -250n },
    });
  });

  it("is nothing when an answer lacks its rate, so the page keeps the example's", () => {
    expect(ratesOf({}, kamino, phoenix)).toBeNull();
    expect(ratesOf(jupiter, kamino.slice(0, 1), phoenix)).toBeNull();
    expect(ratesOf(jupiter, kamino, { markets: phoenix.markets.slice(0, 3) })).toBeNull();
    expect(ratesOf(jupiter, { error: "down" }, phoenix)).toBeNull();
    expect(ratesOf(null, null, null)).toBeNull();
  });

  it("refuses a rate no venue pays: a mistake in the answer", () => {
    expect(ratesOf({ jlpAprPct: "320000" }, kamino, phoenix)).toBeNull();
    expect(ratesOf({ jlpAprPct: "" }, kamino, phoenix)).toBeNull();
  });
});

describe("the rates the model takes for an account", () => {
  const prices = OPENING_PRICES;
  const opened = open(OPENING, jlpBasket(prices), prices);
  const rates = { jlp: 3_210n, borrow: 365n, funding: { sol: 1_000n, eth: 1_000n, btc: 1_000n } };

  it("gives shorts the funding as it is", () => {
    expect(ratesFor(rates, opened, prices)).toEqual({ jlp: 3_210n, borrow: 365n, funding: 1_000n });
  });

  it("makes a long pay it", () => {
    const long = {
      ...opened,
      positions: {
        sol: { size: 1_000_000_000n, entry: prices.sol },
        eth: { size: 0n, entry: 0n },
        btc: { size: 0n, entry: 0n },
      },
    };
    expect(ratesFor(rates, long, prices).funding).toBe(-1_000n);
  });

  it("is no funding without positions", () => {
    const none = {
      ...opened,
      positions: {
        sol: { size: 0n, entry: 0n },
        eth: { size: 0n, entry: 0n },
        btc: { size: 0n, entry: 0n },
      },
    };
    expect(ratesFor(rates, none, prices).funding).toBe(0n);
  });
});
