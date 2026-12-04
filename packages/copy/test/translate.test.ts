import { describe, expect, it } from "vitest";
import { LOCALES } from "../src/locale.js";
import { type MessageKey, messages } from "../src/messages/index.js";
import { createTranslator, type Translator } from "../src/translate.js";
import { read } from "./icu.js";

const NB = " ";

describe("createTranslator", () => {
  const ru = createTranslator("ru");
  const en = createTranslator("en");

  it("speaks its locale", () => {
    expect(ru.locale).toBe("ru");
    expect(en.t("nav.overview")).toBe("Overview");
    expect(ru.t("nav.overview")).toBe("Обзор");
  });

  it("fills in values", () => {
    expect(en.t("autopilot.action.topUpTrading.title", { amount: "$1,200" })).toBe(
      "Borrowed $1,200 on Kamino and added it to Phoenix",
    );
    expect(ru.t("common.change", { before: "71 %", after: "64 %" })).toBe("71 % → 64 %");
  });

  it("picks the plural form each language needs", () => {
    const counts = [1, 2, 5, 11, 21, 22, 1_000];
    expect(counts.map((count) => ru.t("banner.more", { count }))).toEqual([
      "Ещё 1 сообщение",
      "Ещё 2 сообщения",
      "Ещё 5 сообщений",
      "Ещё 11 сообщений",
      "Ещё 21 сообщение",
      "Ещё 22 сообщения",
      `Ещё 1${NB}000 сообщений`,
    ]);
    expect([1, 2, 1_000].map((count) => en.t("banner.more", { count }))).toEqual([
      "1 more message",
      "2 more messages",
      "1,000 more messages",
    ]);
  });

  it("chooses the select option", () => {
    const values = { move: "18%", period: "24 hours" } as const;
    expect(en.t("crash.move", { ...values, direction: "down" })).toBe(
      "Crypto fell 18% in 24 hours.",
    );
    expect(en.t("crash.move", { ...values, direction: "up" })).toBe("Crypto rose 18% in 24 hours.");
  });

  it("throws when a value is missing", () => {
    const t = en.t as (key: string, values?: Record<string, string>) => string;
    expect(() => t("common.approx", {})).toThrow(/value/u);
  });

  it("formats every message in every locale, leaving no syntax behind", () => {
    const problems: string[] = [];
    for (const locale of LOCALES) {
      const { t } = createTranslator(locale) as unknown as {
        t: (key: string, values?: Record<string, string | number>) => string;
      };
      for (const key of Object.keys(messages) as MessageKey[]) {
        const values: Record<string, string | number> = {};
        for (const [name, arg] of read(messages[key][locale], locale).args) {
          values[name] =
            arg.kind === "plural" ? 2 : arg.kind === "select" ? (arg.options[0] ?? "") : "X";
        }
        const text = t(key, values);
        if (text === "" || /[{}#]/u.test(text)) {
          problems.push(`${key} [${locale}]: “${text}”`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

/**
 * Calls that must not compile: `tsc` fails on an `@ts-expect-error` that has no error
 * to expect, so each line proves the types reject that mistake. Never run.
 */
function mistakes(t: Translator["t"]): void {
  // @ts-expect-error: the key does not exist
  t("nav.nowhere");
  // @ts-expect-error: the message needs a count
  t("banner.more");
  // @ts-expect-error: a plural takes a number, not text
  t("banner.more", { count: "2" });
  // @ts-expect-error: the message takes no values
  t("nav.overview", { count: 2 });
  // @ts-expect-error: a value is missing
  t("common.change", { before: "1" });
  // @ts-expect-error: amounts are formatted text, not raw numbers
  t("funds.available", { amount: 1_000_000n });
  // @ts-expect-error: a select takes only its keywords
  t("crash.move", { direction: "sideways", move: "1%", period: "1 hour" });
}

describe("message values", () => {
  it("are typed per message (checked by tsc)", () => {
    expect(mistakes).toBeTypeOf("function");
  });
});
