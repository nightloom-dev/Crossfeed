/**
 * Numbers as users read and type them, in each locale.
 *
 * Values come in the units of `@ballast/math` and the SDK: money as integer
 * micro-dollars (`bigint`, 1 USD = 1 000 000), shares and ratios as whole basis points
 * (10 000 = 100%), token amounts as integer base units. They are turned into exact
 * decimal strings before `Intl` sees them, so no value passes through a floating-point
 * number on its way to the screen.
 */
import type { Locale } from "./locale.js";

/** The typographic minus sign. `Intl` writes a hyphen-minus; the interface never does. */
export const MINUS = "−";

const MICROS_PER_USD_DIGITS = 6;
const BPS_DIGITS = 4;

/** How a value is rounded for display. */
export type Rounding =
  /** Half away from zero: the default for amounts shown for information. */
  | "nearest"
  /** Towards zero: for limits such as "available to withdraw", never overstated. */
  | "towardZero"
  /** Away from zero: for costs, never understated. */
  | "awayFromZero";

const ROUNDING_MODE = {
  nearest: "halfExpand",
  towardZero: "trunc",
  awayFromZero: "expand",
} as const satisfies Record<Rounding, Intl.NumberFormatOptions["roundingMode"]>;

/** Whether a positive value shows a plus sign. Negative values always show a minus. */
export type Sign = "auto" | "always";

/** `value / 10^digits` as an exact decimal string, such as `-12.345600`. */
function decimal(value: bigint, digits: number): `${number}` {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const scale = 10n ** BigInt(digits);
  const whole = magnitude / scale;
  const fraction = (magnitude % scale).toString().padStart(digits, "0");
  const text = digits === 0 ? `${whole}` : `${whole}.${fraction}`;
  return (negative ? `-${text}` : text) as `${number}`;
}

/** Replaces the hyphen-minus `Intl` writes with the typographic minus. */
function typographicMinus(text: string): string {
  return text.replaceAll("-", MINUS);
}

function format(value: `${number}`, locale: Locale, options: Intl.NumberFormatOptions): string {
  return typographicMinus(new Intl.NumberFormat(locale, options).format(value));
}

/** Options for {@link formatUsd}. */
export interface UsdOptions {
  /** Default `"auto"`. */
  readonly sign?: Sign;
  /**
   * `"cents"` always shows cents. `"auto"` (the default) drops them from $100 up, and from
   * zero. `"whole"` drops them always: for an estimate, and for an amount beside larger ones
   * that are shown without cents.
   * Either way a non-zero amount under a cent shows two significant digits, so a fee
   * of $0.0004 never reads as $0.00.
   */
  readonly precision?: "cents" | "auto" | "whole";
  /** Default `"nearest"`. */
  readonly rounding?: Rounding;
}

/**
 * Money given in micro-dollars, the unit of `@ballast/math`.
 *
 * @example formatUsd(-10_000_505_000n, "en") // "−$10,001"
 */
export function formatUsd(micros: bigint, locale: Locale, options: UsdOptions = {}): string {
  const { sign = "auto", precision = "auto", rounding = "nearest" } = options;
  const magnitude = micros < 0n ? -micros : micros;
  const cent = 10_000n;
  const hundred = 100_000_000n;
  const base: Intl.NumberFormatOptions = {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    signDisplay: sign === "always" ? "exceptZero" : "auto",
    roundingMode: ROUNDING_MODE[rounding],
  };
  // Whether cents are dropped is decided on the amount as shown, so $99.995 reads as $100
  // like $100 itself, not as $100.00.
  const whole =
    precision === "whole" ||
    (precision === "auto" &&
      (magnitude === 0n || roundMagnitude(magnitude, cent, rounding) >= hundred));
  const digits =
    magnitude !== 0n && magnitude < cent
      ? { minimumFractionDigits: 0, maximumSignificantDigits: 2 }
      : whole
        ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
        : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return format(decimal(micros, MICROS_PER_USD_DIGITS), locale, { ...base, ...digits });
}

/** A non-negative `magnitude` rounded to a multiple of `step` as `rounding` says. */
function roundMagnitude(magnitude: bigint, step: bigint, rounding: Rounding): bigint {
  const down = (magnitude / step) * step;
  const rest = magnitude - down;
  switch (rounding) {
    case "towardZero":
      return down;
    case "awayFromZero":
      return rest === 0n ? down : down + step;
    case "nearest":
      return rest * 2n >= step ? down + step : down;
  }
}

/** Options for {@link formatBps}. */
export interface BpsOptions {
  /** Default `"auto"`. */
  readonly sign?: Sign;
  /**
   * Digits after the decimal point. By default one below 10% and none from 10% up,
   * trailing zeros dropped: `4.5%`, `5%`, `45%`, `900%`.
   */
  readonly fractionDigits?: number;
  /** Default `"nearest"`. */
  readonly rounding?: Rounding;
}

/**
 * A share or ratio in basis points (10 000 = 100%): a debt load of 7 100 (71%), a
 * margin level of 90 000 (900%). A non-zero value too small for the digits shows two
 * significant digits, so a fee of 1 basis point reads as 0.01%, never as 0%.
 */
export function formatBps(bps: number, locale: Locale, options: BpsOptions = {}): string {
  if (!Number.isSafeInteger(bps)) {
    throw new RangeError(`basis points must be a safe integer, got ${bps}`);
  }
  const { sign = "auto", rounding = "nearest" } = options;
  const magnitude = Math.abs(bps);
  const fractionDigits = options.fractionDigits ?? (magnitude < 1_000 ? 1 : 0);
  // One unit of the last digit shown, in basis points: 10 for one decimal of a percent.
  const step = 10 ** Math.max(0, BPS_DIGITS - 2 - fractionDigits);
  const digits =
    magnitude !== 0 && magnitude < step
      ? { minimumFractionDigits: 0, maximumSignificantDigits: 2 }
      : {
          minimumFractionDigits: options.fractionDigits ?? 0,
          maximumFractionDigits: fractionDigits,
        };
  return format(decimal(BigInt(bps), BPS_DIGITS), locale, {
    style: "percent",
    signDisplay: sign === "always" ? "exceptZero" : "auto",
    roundingMode: ROUNDING_MODE[rounding],
    ...digits,
  });
}

/** A price move in basis points, always signed: `+17%`, `−62%`, `+4.5%`. */
export function formatMove(bps: number, locale: Locale): string {
  return formatBps(bps, locale, { sign: "always" });
}

/** An annual rate in basis points, with one decimal: `12.4%`, `−1.2%`. */
export function formatRate(bps: number, locale: Locale): string {
  return formatBps(bps, locale, { fractionDigits: 1 });
}

/** Options for {@link formatToken}. */
export interface TokenOptions {
  /** Shown after the number, such as `JLP`. */
  readonly symbol?: string;
  /** Most digits after the decimal point. Default 4, never more than the token has. */
  readonly maxFractionDigits?: number;
  /** Default `"nearest"`. */
  readonly rounding?: Rounding;
}

/**
 * A token amount in base units: `formatToken(40_000_000_000n, 9, "en", { symbol: "JitoSOL" })`
 * is `40 JitoSOL`. A non-zero amount too small for the digits shows two significant digits.
 */
export function formatToken(
  raw: bigint,
  decimals: number,
  locale: Locale,
  options: TokenOptions = {},
): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30) {
    throw new RangeError(`token decimals must be an integer in 0..=30, got ${decimals}`);
  }
  const maxDigits = Math.min(options.maxFractionDigits ?? 4, decimals);
  const magnitude = raw < 0n ? -raw : raw;
  const smallest = 10n ** BigInt(decimals - maxDigits);
  const digits =
    magnitude !== 0n && magnitude < smallest
      ? { maximumSignificantDigits: 2 }
      : { maximumFractionDigits: maxDigits };
  const number = format(decimal(raw, decimals), locale, {
    ...digits,
    roundingMode: ROUNDING_MODE[options.rounding ?? "nearest"],
  });
  return options.symbol === undefined ? number : `${number} ${options.symbol}`;
}

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long ago `then` was, relative to `now` (both in milliseconds since the epoch):
 * "3 seconds ago", "yesterday". A time in the future reads as "in 5 minutes".
 */
export function formatAgo(then: number, now: number, locale: Locale): string {
  const elapsed = now - then;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "long" });
  // The unit is chosen after rounding: 59.6 seconds is "1 minute ago", not "60 seconds ago".
  const units: [Intl.RelativeTimeFormatUnit, number, number][] = [
    ["second", SECOND, 60],
    ["minute", MINUTE, 60],
    ["hour", HOUR, 24],
  ];
  for (const [unit, size, limit] of units) {
    const value = Math.round(elapsed / size);
    if (Math.abs(value) < limit) {
      return rtf.format(-value, unit);
    }
  }
  return rtf.format(-Math.round(elapsed / DAY), "day");
}

/**
 * A duration such as a settings delay or a countdown: `1 hr 5 min`, `45 sec`. Shows the
 * two largest units; rounds down, so a countdown never claims more time than is left.
 */
export function formatDuration(milliseconds: number, locale: Locale): string {
  const total = Math.max(0, Math.floor(milliseconds / SECOND));
  const parts: [number, string][] = [
    [Math.floor(total / 86_400), "day"],
    [Math.floor((total % 86_400) / 3_600), "hour"],
    [Math.floor((total % 3_600) / 60), "minute"],
    [total % 60, "second"],
  ];
  const first = parts.findIndex(([amount]) => amount > 0);
  const shown =
    first === -1
      ? [parts[3] ?? [0, "second"]]
      : parts.slice(first, first + 2).filter(([n]) => n > 0);
  const list = new Intl.ListFormat(locale, { style: "narrow", type: "unit" });
  return list.format(
    shown.map(([amount, unit]) =>
      new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(amount),
    ),
  );
}

/**
 * How long something took, for a sentence: one unit, in words, rounded to the nearest:
 * `2 hours`, `3 days`, `45 minutes`. "Crypto fell 14% in 2 hours."
 */
export function formatPeriod(milliseconds: number, locale: Locale): string {
  const units: [Intl.NumberFormatOptions["unit"], number][] = [
    ["day", DAY],
    ["hour", HOUR],
    ["minute", MINUTE],
  ];
  const span = Math.max(0, milliseconds);
  // The largest unit the span holds whole; under a minute, a minute.
  const [unit, size] = units.find(([, length]) => span >= length) ?? ["minute", MINUTE];
  const amount = Math.max(1, Math.round(span / size));
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(amount);
}

/** A date and time in the user's time zone (or `timeZone`): `Dec 4, 2026, 2:32 PM`. */
export function formatDateTime(date: Date, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(date);
}

/** A time of day in the user's time zone (or `timeZone`): `2:32 PM`, `14:32`. */
export function formatTime(date: Date, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeStyle: "short",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(date);
}

/**
 * A day as a feed heading: "Today", "Yesterday", or the date with its year, "December 2,
 * 2026", in the user's time zone (or `timeZone`).
 */
export function formatDay(date: Date, now: Date, locale: Locale, timeZone?: string): string {
  const zone = timeZone === undefined ? {} : { timeZone };
  const calendar = new Intl.DateTimeFormat("en-US", {
    ...zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
  // The calendar day in the time zone, as days since the epoch, and its year.
  const dayOf = (value: Date): [day: number, year: number] => {
    const parts = calendar.formatToParts(value);
    const part = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(parts.find((candidate) => candidate.type === type)?.value);
    return [Date.UTC(part("year"), part("month") - 1, part("day")) / DAY, part("year")];
  };
  const [day] = dayOf(date);
  const [today] = dayOf(now);
  const daysAgo = today - day;
  if (daysAgo === 0 || daysAgo === 1) {
    const text = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-daysAgo, "day");
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  }
  return new Intl.DateTimeFormat(locale, {
    ...zone,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

/** A Solana address shortened for display: `7xKX…gAsU`. Full addresses go in a copy button. */
export function shortAddress(address: string): string {
  return address.length <= 11 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Why an amount the user typed was not accepted. */
export type AmountError = "empty" | "notNumber" | "negative" | "zero" | "tooPrecise";

/** The result of {@link parseAmount}. */
export type ParsedAmount =
  | { readonly ok: true; readonly raw: bigint }
  | { readonly ok: false; readonly error: AmountError };

/**
 * Reads an amount the user typed into base units with `decimals` digits, exactly.
 *
 * Accepts a comma or a point as the decimal separator (people type either, whatever
 * their locale), and spaces between digit groups. Rejects grouping commas, exponents,
 * signs and more digits than the token has: an amount input never guesses.
 */
export function parseAmount(input: string, decimals: number): ParsedAmount {
  // \s covers the no-break and narrow no-break spaces that formatted amounts contain.
  const text = input.replace(/\s/gu, "");
  if (text === "") {
    return { ok: false, error: "empty" };
  }
  if (text.startsWith("-") || text.startsWith(MINUS)) {
    return { ok: false, error: "negative" };
  }
  const match = /^(\d*)(?:[.,](\d*))?$/u.exec(text);
  const whole = match?.[1] ?? "";
  const typedFraction = match?.[2] ?? "";
  if (match === null || (whole === "" && typedFraction === "")) {
    return { ok: false, error: "notNumber" };
  }
  // Trailing zeros carry no precision: "5.0" is a whole amount even for a token without decimals.
  const fraction = typedFraction.replace(/0+$/u, "");
  if (fraction.length > decimals) {
    return { ok: false, error: "tooPrecise" };
  }
  const raw = BigInt(`${whole || "0"}${fraction.padEnd(decimals, "0")}`);
  return raw === 0n ? { ok: false, error: "zero" } : { ok: true, raw };
}
