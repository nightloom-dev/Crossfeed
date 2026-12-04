/**
 * The rules themselves: each catches what it should and lets through what it should,
 * so a passing catalog test means the catalog is clean, not that a rule is blind.
 */
import { describe, expect, it } from "vitest";
import type { Locale } from "../src/locale.js";
import {
  ERROR_KEY,
  endingOf,
  type Forbidden,
  kindOf,
  NEVER_SAY,
  sentences,
  TYPOGRAPHY,
} from "./rules.js";

function caught(rules: readonly Forbidden[], text: string): boolean {
  return rules.some((rule) => rule.pattern.test(text));
}

describe("NEVER_SAY", () => {
  const cases: readonly [Locale, string, boolean][] = [
    ["ru", "Мы гарантируем доход.", true],
    ["ru", "Гарантированная защита.", true],
    ["ru", "Ballast не гарантирует доход.", false],
    ["ru", "Доход без риска.", true],
    ["ru", "Безрисковая стратегия.", true],
    ["ru", "Счёт защищён от ликвидации.", true],
    ["ru", "Ликвидации не будет.", true],
    ["ru", "Автопилот снижает риск ликвидации.", false],
    ["ru", "Введите seed-фразу, чтобы продолжить.", true],
    ["ru", "Пришлите приватный ключ в поддержку.", true],
    ["ru", "Ballast никогда не попросит seed-фразу или приватный ключ.", false],
    ["ru", "Никому не сообщайте seed-фразу.", false],
    ["ru", "Готово!", true],
    ["ru", "Готово 🚀", true],
    ["en", "Guaranteed returns.", true],
    ["en", "We guarantee your yield.", true],
    ["en", "Ballast doesn’t guarantee returns.", false],
    ["en", "There’s no guarantee.", false],
    ["en", "A risk-free strategy.", true],
    ["en", "No risk at all.", true],
    ["en", "Your account is protected from liquidation.", true],
    ["en", "It can’t be liquidated.", true],
    ["en", "The autopilot lowers the risk of liquidation.", false],
    ["en", "Enter your seed phrase to continue.", true],
    ["en", "Paste your private key here.", true],
    ["en", "Ballast will never ask for your seed phrase or private key.", false],
    ["en", "Never share your seed phrase with anyone.", false],
    ["en", "Done!", true],
    ["en", "Done ✅", true],
  ];
  it.each(cases)("%s: %s → %s", (locale, text, expected) => {
    expect(caught(NEVER_SAY[locale], text)).toBe(expected);
  });
});

describe("TYPOGRAPHY", () => {
  const cases: readonly [Locale, string, boolean][] = [
    ["ru", "Нажмите «Готово».", false],
    ["ru", 'Нажмите "Готово".', true],
    ["ru", "Нажмите “Готово”.", true],
    ["ru", "Загрузка…", false],
    ["ru", "Загрузка...", true],
    ["ru", "Два  пробела.", true],
    ["ru", "Слово , запятая.", true],
    ["ru", "( скобка).", true],
    ["ru", "Слово - слово.", true],
    ["ru", "Слово — слово, seed-фраза.", false],
    ["ru", "Ликвидация при 100%.", true],
    ["ru", "Ликвидация при 100 %.", true],
    ["ru", "Ликвидация при 100\u00a0%.", false],
    ["ru", "Ещё одно.", false],
    ["ru", "Еще одно.", true],
    ["ru", "Её счёт.", false],
    ["ru", "Ее счет.", true],
    ["ru", "Счётом и счета.", false],
    ["ru", "Счетом.", true],
    ["en", "It’s “done”.", false],
    ["en", "It's done.", true],
    ["en", "«Done».", true],
    ["en", "Loading…", false],
    ["en", "Loading...", true],
    ["en", "A word , a comma.", true],
    ["en", "a - b", true],
    ["en", "a — b", false],
    ["en", "Liquidation at 100%.", false],
    ["en", "Liquidation at 100 %.", true],
    ["en", "Liquidation at 100\u00a0%.", true],
    ["en", "Привет.", true],
  ];
  it.each(cases)("%s: %s → %s", (locale, text, expected) => {
    expect(caught(TYPOGRAPHY[locale], text)).toBe(expected);
  });
});

describe("kindOf", () => {
  it.each([
    ["banner.stale.title", "fragment"],
    ["wallet.install.button", "fragment"],
    ["glossary.headroom.term", "fragment"],
    ["strategy.hedgedJlp.name", "fragment"],
    ["banner.stale.body", "sentence"],
    ["autopilot.action.reduceTrading.why.margin", "sentence"],
    ["autopilot.settings.invalid.slippage", "sentence"],
    ["error.venueStale", "sentence"],
    ["error.title", "fragment"],
    ["trade.positions.empty", "sentence"],
    ["nav.help", undefined],
    ["trade.side.long", undefined],
  ] as const)("%s is %s", (key, kind) => {
    expect(kindOf(key)).toBe(kind);
  });
});

describe("endingOf", () => {
  it.each([
    ["Готово.", "sentence"],
    ["Продолжить?", "sentence"],
    ["Загрузка…", "sentence"],
    ["Нажмите «Готово».", "sentence"],
    ["Нажмите «Закрыть всё»", "open"],
    ["(Подробнее ниже.)", "sentence"],
    ["Автопилот сделает 2 действия:", "colon"],
    ["Готово", "open"],
  ] as const)("“%s” ends as %s", (text, ending) => {
    expect(endingOf(text)).toBe(ending);
  });
});

describe("error messages", () => {
  it.each([
    ["error.venueStale", true],
    ["error.title", false],
    ["tx.failed.body", true],
    ["state.error.body", true],
    ["preview.simulationFailed.body", true],
    ["wallet.rejected.body", true],
    ["state.error.title", false],
    ["trade.side.long", false],
  ] as const)("%s is an error message: %s", (key, expected) => {
    expect(ERROR_KEY.test(key)).toBe(expected);
  });

  it("count sentences by their ends", () => {
    expect(sentences("Цена ушла. Деньги на месте. Обновите превью.")).toBe(3);
    expect(sentences("Сумма 1.5 USDC больше остатка.")).toBe(1);
    expect(sentences("Нажмите «Готово». Ждём…")).toBe(2);
    expect(sentences("Готово")).toBe(0);
  });
});
