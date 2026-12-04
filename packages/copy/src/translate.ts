import { IntlMessageFormat } from "intl-messageformat";
import type { MessageArgs } from "./args.generated.js";
import type { Locale } from "./locale.js";
import { type MessageKey, messages } from "./messages/index.js";

/** The values a message takes: none for a message without arguments. */
export type MessageValues<K extends MessageKey> = K extends keyof MessageArgs
  ? [values: MessageArgs[K]]
  : [];

/** Messages of one locale, with their arguments filled in. */
export interface Translator {
  /** The locale this translator speaks. */
  readonly locale: Locale;
  /**
   * The message `key` with `values` filled in. Values are already formatted (see
   * `format.ts`), except plural and select arguments.
   *
   * @throws Error if a value the message needs is missing.
   */
  t<K extends MessageKey>(key: K, ...values: MessageValues<K>): string;
}

/** A translator for `locale`. It compiles each message once, on first use. */
export function createTranslator(locale: Locale): Translator {
  const compiled = new Map<MessageKey, IntlMessageFormat>();
  const compile = (key: MessageKey): IntlMessageFormat => {
    const existing = compiled.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const format = new IntlMessageFormat(messages[key][locale], locale, undefined, {
      ignoreTag: true,
    });
    compiled.set(key, format);
    return format;
  };
  return {
    locale,
    t(key, ...values) {
      const result = compile(key).format<string>(values[0]);
      if (typeof result !== "string") {
        throw new Error(`message ${key} did not format to plain text`);
      }
      return result;
    },
  };
}
