/**
 * Words and numbers in one locale: the catalog's messages, the prototype's own strings,
 * and the formats of `@ballast/copy` bound to the locale. Components never format a
 * number themselves.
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
import { PROTOTYPE_STRINGS, type PrototypeKey } from "./strings.js";

export interface I18n extends Translator {
  /** A prototype-only string with `{name}` placeholders filled in. */
  p(key: PrototypeKey, values?: Readonly<Record<string, string>>): string;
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
    p(key, values = {}) {
      return PROTOTYPE_STRINGS[key][locale].replace(
        /\{(\w+)\}/gu,
        (_, name: string) => values[name] ?? `{${name}}`,
      );
    },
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
