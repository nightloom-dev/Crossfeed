/** The languages the interface speaks. Every message exists in each of them. */
export const LOCALES = ["ru", "en"] as const;

/** One of {@link LOCALES}. */
export type Locale = (typeof LOCALES)[number];

/** The language for anyone whose preferences match none of ours. */
export const FALLBACK_LOCALE: Locale = "en";

/** Whether `value` is one of {@link LOCALES}. */
export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/**
 * Picks the first of the user's preferred languages that the interface speaks.
 *
 * @param preferred BCP 47 tags, most preferred first, as in `navigator.languages`.
 *   Malformed tags are skipped.
 * @returns The matching locale, or {@link FALLBACK_LOCALE} if none matches.
 */
export function negotiateLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    let language: string;
    try {
      language = new Intl.Locale(tag).language;
    } catch {
      continue;
    }
    if (isLocale(language)) {
      return language;
    }
  }
  return FALLBACK_LOCALE;
}
