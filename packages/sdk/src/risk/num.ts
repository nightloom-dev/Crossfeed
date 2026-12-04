/**
 * Integer arithmetic for the model, as in the backtest (`crates/ballast-backtest/src/num.rs`).
 *
 * Money is micro-dollars and token amounts are billionths of a token, both `bigint`, as
 * in `@ballast/math`. Every division states its rounding direction, so the model gives
 * the same numbers on every machine.
 */

/** Basis points in one: 10 000 is 100%. */
export const BPS = 10_000n;

/** Billionths in one whole token. */
export const NANO = 1_000_000_000n;

/** Micro-dollars in one dollar. */
export const MICRO = 1_000_000n;

/** Toward negative infinity (`down`) or positive infinity (`up`). */
export type Rounding = "down" | "up";

/** `n / d`, rounded as asked. The divisor must be positive. */
export function div(n: bigint, d: bigint, rounding: Rounding): bigint {
  if (d <= 0n) {
    throw new RangeError(`the divisor must be positive, got ${d}`);
  }
  const quotient = n / d;
  if (n % d === 0n) {
    return quotient;
  }
  // `/` truncates toward zero, which is down for positive `n` and up for negative.
  if (rounding === "down") {
    return n < 0n ? quotient - 1n : quotient;
  }
  return n > 0n ? quotient + 1n : quotient;
}

/** `value × fraction`, with the fraction in basis points. */
export function bpsOf(value: bigint, fraction: bigint, rounding: Rounding): bigint {
  return div(value * fraction, BPS, rounding);
}

/** `a / b` in basis points, rounded down. `b` must be positive. */
export function ratioBps(a: bigint, b: bigint): bigint {
  return div(a * BPS, b, "down");
}

/** The value of `amount` billionths of a token at `price` micro-dollars per token. */
export function tokenValue(amount: bigint, price: bigint, rounding: Rounding): bigint {
  return div(amount * price, NANO, rounding);
}

/** The amount, in billionths of a token, worth `value` micro-dollars at `price`. */
export function amountWorth(value: bigint, price: bigint, rounding: Rounding): bigint {
  return div(value * NANO, price, rounding);
}

/** The smaller of two values. */
export function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/** The larger of two values. */
export function max(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

/** The absolute value. */
export function abs(a: bigint): bigint {
  return a < 0n ? -a : a;
}

/** A ratio in basis points as the `number` the decision rule takes. */
export function toBps(value: bigint): number {
  const bps = Number(value);
  if (!Number.isSafeInteger(bps)) {
    throw new RangeError(`basis points out of range: ${value}`);
  }
  return bps;
}
