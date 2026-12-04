/**
 * The app's words: components never format a number themselves; they read the locale's
 * `I18n` from {@link I18nContext}, which each app provides.
 */
import { createContext, useContext } from "react";
import type { I18n } from "./view/i18n.js";

export { createI18n, type I18n } from "./view/i18n.js";

/** The app's `I18n`. Every app wraps its tree in a provider of it. */
export const I18nContext = createContext<I18n | null>(null);

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (value === null) {
    throw new Error("useI18n outside an I18nContext provider");
  }
  return value;
}
