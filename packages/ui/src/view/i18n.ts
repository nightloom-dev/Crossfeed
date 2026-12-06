/**
 * Words and numbers in one locale: the catalog's messages and the formats of
 * `@ballast/copy` bound to the locale. Nothing here needs a screen: the notifications
 * tell an event with the same `I18n` the components read.
 */
import {
  type BpsOptions,
  createTranslator,
  formatAgo,
  formatBps,
  formatDateTime,
  formatDay,
  formatDuration,
  formatMove,
  formatPeriod,
  formatRate,
  formatTime,
  formatToken,
  formatUsd,
  type Locale,
  type TokenOptions,
  type Translator,
  type UsdOptions,
} from "@ballast/copy";

export interface I18n extends Translator {
  usd(micros: bigint, options?: UsdOptions): string;
  bps(bps: number, options?: BpsOptions): string;
  /** A price move, always signed: `+17%`. */
  move(bps: number): string;
  /** An annual rate: `12.4%`. */
  rate(bps: number): string;
  token(raw: bigint, decimals: number, options?: TokenOptions): string;
  ago(then: number, now: number): string;
  duration(milliseconds: number): string;
  /** How long something took, in one unit and in words: `2 hours`. */
  period(milliseconds: number): string;
  day(date: Date, now: Date): string;
  time(date: Date): string;
  dateTime(date: Date): string;
}

export function createI18n(locale: Locale): I18n {
  const translator = createTranslator(locale);
  return {
    locale,
    t: translator.t,
    usd: (micros, options) => formatUsd(micros, locale, options),
    bps: (bps, options) => formatBps(bps, locale, options),
    move: (bps) => formatMove(bps, locale),
    rate: (bps) => formatRate(bps, locale),
    token: (raw, decimals, options) => formatToken(raw, decimals, locale, options),
    ago: (then, now) => formatAgo(then, now, locale),
    duration: (milliseconds) => formatDuration(milliseconds, locale),
    period: (milliseconds) => formatPeriod(milliseconds, locale),
    day: (date, now) => formatDay(date, now, locale),
    time: (date) => formatTime(date, locale),
    dateTime: (date) => formatDateTime(date, locale),
  };
}

/**
 * Amounts read together, a column or a "before → after", at one precision: without cents
 * when any of them is $100 or more, as that one is shown anyway.
 */
export function usdTogether(
  values: readonly bigint[],
  i18n: I18n,
  options: UsdOptions = {},
): string[] {
  const hundred = 100_000_000n;
  // Whole dollars from $100, and where every value is whole: "$40 → $0", not "$40.00 → $0".
  const whole =
    values.some((value) => (value < 0n ? -value : value) >= hundred) ||
    values.every((value) => value % 1_000_000n === 0n);
  return values.map((value) =>
    i18n.usd(value, whole ? { ...options, precision: "whole" } : options),
  );
}
