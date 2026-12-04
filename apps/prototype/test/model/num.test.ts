import { describe, expect, it } from "vitest";
import {
  abs,
  amountWorth,
  bpsOf,
  div,
  max,
  min,
  ratioBps,
  toBps,
  tokenValue,
} from "../../src/model/num.js";

describe("div", () => {
  it.each([
    [7n, 2n, "down", 3n],
    [7n, 2n, "up", 4n],
    [-7n, 2n, "down", -4n],
    [-7n, 2n, "up", -3n],
    [6n, 2n, "down", 3n],
    [-6n, 2n, "up", -3n],
    [0n, 5n, "up", 0n],
  ] as const)("%d / %d rounded %s is %d", (n, d, rounding, expected) => {
    expect(div(n, d, rounding)).toBe(expected);
  });

  it("refuses a divisor that is not positive", () => {
    expect(() => div(1n, 0n, "down")).toThrow(RangeError);
    expect(() => div(1n, -1n, "up")).toThrow(RangeError);
  });
});

describe("token values", () => {
  // The same cases as the backtest's `num.rs`, so both round alike.
  const dollar = 1_000_000n;

  it("values a third of a token at $1 down and up", () => {
    expect(tokenValue(333_333_333n, dollar, "down")).toBe(333_333n);
    expect(tokenValue(333_333_333n, dollar, "up")).toBe(333_334n);
  });

  it("values a short as negative, rounding down away from zero", () => {
    expect(tokenValue(-333_333_333n, dollar, "down")).toBe(-333_334n);
  });

  it("finds the amount worth a value", () => {
    expect(amountWorth(dollar, 3_000_000n, "down")).toBe(333_333_333n);
    expect(amountWorth(dollar, 3_000_000n, "up")).toBe(333_333_334n);
    expect(() => amountWorth(dollar, 0n, "up")).toThrow(RangeError);
  });
});

describe("basis points", () => {
  it("takes a share of a value", () => {
    expect(bpsOf(1_000n, 2_500n, "down")).toBe(250n);
    expect(bpsOf(1n, 5_000n, "down")).toBe(0n);
    expect(bpsOf(1n, 5_000n, "up")).toBe(1n);
  });

  it("measures a ratio, rounded down", () => {
    expect(ratioBps(2n, 3n)).toBe(6_666n);
    expect(ratioBps(-2n, 3n)).toBe(-6_667n);
  });

  it("hands the rule a safe integer", () => {
    expect(toBps(90_000n)).toBe(90_000);
    expect(() => toBps(2n ** 60n)).toThrow(RangeError);
  });
});

it("compares and takes absolute values of big integers", () => {
  expect(min(3n, -2n)).toBe(-2n);
  expect(max(3n, -2n)).toBe(3n);
  expect(abs(-5n)).toBe(5n);
  expect(abs(5n)).toBe(5n);
});
