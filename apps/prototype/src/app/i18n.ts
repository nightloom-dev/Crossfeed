/**
 * The prototype's words: the shared `I18n` of `@ballast/ui` plus the prototype's own
 * strings.
 */
import type { Locale } from "@ballast/copy";
import { createI18n as createShared, type I18n as Shared } from "@ballast/ui";
import { PROTOTYPE_STRINGS, type PrototypeKey } from "./strings.js";

export interface I18n extends Shared {
  /** A prototype-only string with `{name}` placeholders filled in. */
  p(key: PrototypeKey, values?: Readonly<Record<string, string>>): string;
}

export function createI18n(locale: Locale): I18n {
  return {
    ...createShared(locale),
    p(key, values = {}) {
      return PROTOTYPE_STRINGS[key][locale].replace(
        /\{(\w+)\}/gu,
        (_, name: string) => values[name] ?? `{${name}}`,
      );
    },
  };
}
