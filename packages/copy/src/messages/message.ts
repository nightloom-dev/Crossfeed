import type { Locale } from "../locale.js";

/**
 * One message in every locale, as ICU MessageFormat.
 *
 * Arguments carry values the interface has already formatted (amounts, percentages,
 * times: see `format.ts`), except plural and select arguments, which take a number or
 * a keyword. Markup is not allowed: structure belongs to the component, not the text.
 */
export type Message = Readonly<Record<Locale, string>>;

/** A group of messages keyed by their full dotted key. */
export type Messages = Readonly<Record<string, Message>>;
