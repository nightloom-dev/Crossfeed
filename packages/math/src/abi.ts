/**
 * The flat ABI of the WebAssembly module: where each value goes in the block of slots,
 * how it is coded, and what the statuses mean. The authority is the documentation of
 * `crates/ballast-math-wasm/src/lib.rs`; the golden vectors check that both sides agree.
 *
 * Every value is checked before it is written: a `BigInt64Array` silently wraps a
 * bigint that does not fit 64 bits, and the module would then decide on another number.
 */
import { BallastMathError } from "./errors.js";
import type {
  Action,
  Bps,
  DeleverageOrder,
  MathErrorCode,
  Mode,
  Portfolio,
  Settings,
  SettingsErrorCode,
  Usd,
} from "./types.js";

/** The version of the ABI this package speaks. */
export const ABI_VERSION = 1;

/** Where each record starts in the block, and the block's size, in slots. */
export const SLOT = {
  portfolio: 0,
  settings: 9,
  action: 19,
  portfolioAfter: 21,
  nextSettings: 30,
  count: 40,
} as const;

const MODES: readonly Mode[] = ["off", "warnOnly", "protect"];
const ORDERS: readonly DeleverageOrder[] = ["tradingFirst", "lendingFirst"];

const MATH_ERRORS: ReadonlyMap<number, MathErrorCode> = new Map([
  [-1, "overflow"],
  [-2, "invalidDivisor"],
  [-3, "negativeValue"],
]);
const SETTINGS_ERRORS: ReadonlyMap<number, SettingsErrorCode> = new Map([
  [-10, "tradingBand"],
  [-11, "lendingBand"],
  [-12, "borrowCap"],
  [-13, "slippage"],
  [-14, "returnThreshold"],
]);
/** The module refused a value this package wrote: a bug here, never the caller's. */
const BAD_INPUT = -20;

function money(value: Usd, field: string): bigint {
  if (typeof value !== "bigint" || BigInt.asIntN(64, value) !== value) {
    throw new RangeError(
      `${field} must be a bigint of micro-dollars within 64 bits, got ${String(value)}`,
    );
  }
  return value;
}

function bps(value: Bps, field: string): bigint {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError(
      `${field} must be a whole number of basis points in [0, 2^32), got ${String(value)}`,
    );
  }
  return BigInt(value);
}

function choice<T>(table: readonly T[], value: T, field: string): bigint {
  const index = table.indexOf(value);
  if (index < 0) {
    throw new TypeError(`${field} must be one of ${table.join(", ")}, got ${String(value)}`);
  }
  return BigInt(index);
}

function slot(slots: BigInt64Array, index: number): bigint {
  const value = slots[index];
  if (value === undefined) {
    throw new RangeError(`slot ${index} is outside the block`);
  }
  return value;
}

export function writePortfolio(slots: BigInt64Array, at: number, portfolio: Portfolio): void {
  const { lending: l, trading: t } = portfolio;
  slots.set(
    [
      money(l.collateral, "lending.collateral"),
      money(l.debt, "lending.debt"),
      money(l.allowedDebt, "lending.allowedDebt"),
      money(l.liquidationDebt, "lending.liquidationDebt"),
      money(t.equity, "trading.equity"),
      money(t.maintenance, "trading.maintenance"),
      money(t.initial, "trading.initial"),
      money(t.notional, "trading.notional"),
      money(t.withdrawable, "trading.withdrawable"),
    ],
    at,
  );
}

export function readPortfolio(slots: BigInt64Array, at: number): Portfolio {
  const value = (offset: number) => slot(slots, at + offset);
  return {
    lending: {
      collateral: value(0),
      debt: value(1),
      allowedDebt: value(2),
      liquidationDebt: value(3),
    },
    trading: {
      equity: value(4),
      maintenance: value(5),
      initial: value(6),
      notional: value(7),
      withdrawable: value(8),
    },
  };
}

export function writeSettings(slots: BigInt64Array, at: number, settings: Settings): void {
  const { trading, lending } = settings;
  slots.set(
    [
      choice(MODES, settings.mode, "mode"),
      bps(trading.min, "trading.min"),
      bps(trading.target, "trading.target"),
      bps(trading.max, "trading.max"),
      bps(lending.target, "lending.target"),
      bps(lending.trigger, "lending.trigger"),
      bps(lending.borrowCapLtv, "lending.borrowCapLtv"),
      money(settings.returnThreshold, "returnThreshold"),
      bps(settings.maxSlippage, "maxSlippage"),
      choice(ORDERS, settings.deleverageOrder, "deleverageOrder"),
    ],
    at,
  );
}

export function writeAction(slots: BigInt64Array, at: number, action: Action): void {
  slots.set(encodeAction(action), at);
}

function encodeAction(action: Action): [bigint, bigint] {
  switch (action.kind) {
    case "none":
      return [0n, 0n];
    case "topUpTrading":
      return [1n, money(action.amount, "action.amount")];
    case "repayLending":
      return [2n, money(action.amount, "action.amount")];
    case "returnExcess":
      return [3n, money(action.amount, "action.amount")];
    case "reduceTrading":
      return [4n, bps(action.fraction, "action.fraction")];
    case "reduceLending":
      return [5n, money(action.collateral, "action.collateral")];
    case "noRemedy":
      return [6n, 0n];
    default: {
      // Unreachable for typed callers; JavaScript callers can pass anything.
      const unknown: never = action;
      throw new TypeError(`unknown action kind ${String((unknown as { kind?: unknown }).kind)}`);
    }
  }
}

export function readAction(slots: BigInt64Array, at: number): Action {
  const kind = slot(slots, at);
  const value = slot(slots, at + 1);
  switch (kind) {
    case 0n:
      return { kind: "none" };
    case 1n:
      return { kind: "topUpTrading", amount: value };
    case 2n:
      return { kind: "repayLending", amount: value };
    case 3n:
      return { kind: "returnExcess", amount: value };
    case 4n:
      return { kind: "reduceTrading", fraction: Number(value) };
    case 5n:
      return { kind: "reduceLending", collateral: value };
    case 6n:
      return { kind: "noRemedy" };
    default:
      throw new Error(`the WebAssembly module returned an unknown action kind ${kind}`);
  }
}

/** A successful status as is; an error status thrown as the error it stands for. */
export function check(status: number): number {
  if (status >= 0) {
    return status;
  }
  const math = MATH_ERRORS.get(status);
  if (math !== undefined) {
    throw new BallastMathError(math);
  }
  const settings = SETTINGS_ERRORS.get(status);
  if (settings !== undefined) {
    throw new BallastMathError("invalidSettings", settings);
  }
  if (status === BAD_INPUT) {
    throw new Error("the WebAssembly module refused a value @ballast/math wrote: a bug here");
  }
  throw new Error(`the WebAssembly module returned an unknown status ${status}`);
}

/** The status of a validation: undefined if the settings are consistent, else why not. */
export function validation(status: number): SettingsErrorCode | undefined {
  const error = SETTINGS_ERRORS.get(status);
  if (error === undefined) {
    check(status);
  }
  return error;
}
