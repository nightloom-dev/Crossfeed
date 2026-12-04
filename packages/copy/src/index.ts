/**
 * Every word a Ballast user reads: messages in Russian and English, the glossary they
 * follow, and the formats of numbers, amounts and times.
 *
 * The web app, the notification service and the prototype all speak through this
 * package, so a term means the same thing on every screen and in every notification.
 */
export type { MessageArgs } from "./args.generated.js";
export {
  type AmountError,
  type BpsOptions,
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
  MINUS,
  type ParsedAmount,
  parseAmount,
  type Rounding,
  type Sign,
  shortAddress,
  type TokenOptions,
  type UsdOptions,
} from "./format.js";
export { avoidPattern, TERM_IDS, TERMS, type TermId, type TermRules } from "./glossary.js";
export { FALLBACK_LOCALE, isLocale, LOCALES, type Locale, negotiateLocale } from "./locale.js";
export {
  isMessageKey,
  type Message,
  type MessageKey,
  type Messages,
  messages,
  sections,
} from "./messages/index.js";
export { createTranslator, type MessageValues, type Translator } from "./translate.js";
