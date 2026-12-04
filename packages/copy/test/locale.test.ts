import { describe, expect, it } from "vitest";
import { FALLBACK_LOCALE, isLocale, LOCALES, negotiateLocale } from "../src/locale.js";

describe("isLocale", () => {
  it("accepts exactly the locales we speak", () => {
    expect(LOCALES.every(isLocale)).toBe(true);
    expect(["de", "RU", "ru-RU", ""].some(isLocale)).toBe(false);
  });
});

describe("negotiateLocale", () => {
  it.each([
    [["ru-RU", "en"], "ru"],
    [["en-GB", "ru"], "en"],
    [["de-DE", "ru"], "ru"],
    [["RU"], "ru"],
    [["not a tag", "ru"], "ru"],
    [["uk-UA", "de"], FALLBACK_LOCALE],
    [[], FALLBACK_LOCALE],
  ])("picks %j as %s", (preferred, locale) => {
    expect(negotiateLocale(preferred)).toBe(locale);
  });

  it("falls back to English", () => {
    expect(FALLBACK_LOCALE).toBe("en");
  });
});
