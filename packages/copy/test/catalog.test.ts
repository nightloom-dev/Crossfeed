/**
 * Every message against the rules of `rules.ts` and the glossary. Each test lists all its
 * violations at once, as `key [locale]: problem: “text”`, so one run shows what to fix.
 */
import type { Action } from "@ballast/math";
import { describe, expect, it } from "vitest";
import { avoidPattern, TERM_IDS, TERMS } from "../src/glossary.js";
import { LOCALES, type Locale } from "../src/locale.js";
import { type MessageKey, messages, sections } from "../src/messages/index.js";
import { expectGenerated } from "./generated.js";
import { type Arg, describeArg, type Reading, read, sameArg, variants } from "./icu.js";
import {
  BUTTON_MAX,
  ERROR_KEY,
  endingOf,
  FRAGMENT_END,
  kindOf,
  NEVER_SAY,
  SENTENCE_END,
  sentences,
  TAB_KEYS,
  TAB_MAX,
  TYPOGRAPHY,
} from "./rules.js";

const keys = Object.keys(messages) as MessageKey[];

/** Every message read in every locale. */
const readings = new Map<MessageKey, Readonly<Record<Locale, Reading>>>(
  keys.map((key) => [key, { ru: read(messages[key].ru, "ru"), en: read(messages[key].en, "en") }]),
);

function reading(key: MessageKey, locale: Locale): Reading {
  const found = readings.get(key);
  if (found === undefined) {
    throw new Error(`no reading of ${key}`);
  }
  return found[locale];
}

/** What a reader sees of `key` in `locale`, each argument shown as `fill(name)`. */
function seen(key: MessageKey, locale: Locale, fill: (name: string) => string = () => "0") {
  return variants(reading(key, locale).elements, fill);
}

/** A violation, as the reports list it. */
function violation(key: string, locale: Locale | undefined, problem: string, text?: string) {
  const where = locale === undefined ? key : `${key} [${locale}]`;
  return text === undefined ? `${where}: ${problem}` : `${where}: ${problem}: “${text}”`;
}

/** Checks what a reader sees of every message in every locale. */
function checkSeen(check: (text: string, locale: Locale, key: MessageKey) => string[]): string[] {
  return keys.flatMap((key) =>
    LOCALES.flatMap((locale) =>
      seen(key, locale).flatMap((text) =>
        check(text, locale, key).map((problem) => violation(key, locale, problem, text)),
      ),
    ),
  );
}

describe("the catalog", () => {
  it("names keys as dotted camelCase", () => {
    const wellFormed = /^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)+$/u;
    expect(keys.filter((key) => !wellFormed.test(key))).toEqual([]);
  });

  it("has no key in two sections", () => {
    const owners = new Map<string, string[]>();
    for (const [section, part] of Object.entries(sections)) {
      for (const key of Object.keys(part)) {
        owners.set(key, [...(owners.get(key) ?? []), section]);
      }
    }
    const repeated = [...owners].filter(([, in_]) => in_.length > 1);
    expect(repeated.map(([key, in_]) => `${key}: ${in_.join(", ")}`)).toEqual([]);
  });

  it("has every message in every locale, without stray whitespace", () => {
    const problems = keys.flatMap((key) =>
      LOCALES.flatMap((locale) => {
        const source = messages[key][locale];
        if (source.trim() === "") {
          return [violation(key, locale, "is empty")];
        }
        if (source.trim() !== source || /[\n\r\t]/u.test(source)) {
          return [violation(key, locale, "has whitespace at an end or a line break", source)];
        }
        return [];
      }),
    );
    expect(problems).toEqual([]);
  });
});

describe("message syntax", () => {
  it("parses, with no markup, no formatting inside and every plural form", () => {
    const problems = keys.flatMap((key) =>
      LOCALES.flatMap((locale) =>
        reading(key, locale).problems.map((problem) => violation(key, locale, problem)),
      ),
    );
    expect(problems).toEqual([]);
  });

  it("takes the same arguments in every locale", () => {
    const problems = keys.flatMap((key) => {
      const [first, ...rest] = LOCALES;
      const expected = reading(key, first).args;
      return rest.flatMap((locale) => {
        const actual = reading(key, locale).args;
        const names = new Set([...expected.keys(), ...actual.keys()]);
        return [...names].flatMap((name) => {
          const a = expected.get(name);
          const b = actual.get(name);
          if (a === undefined || b === undefined) {
            const has = a === undefined ? locale : first;
            return [violation(key, undefined, `only ${has} has {${name}}`)];
          }
          return sameArg(a, b)
            ? []
            : [
                violation(
                  key,
                  undefined,
                  `{${name}} is ${describeArg(a)} in ${first}, ${describeArg(b)} in ${locale}`,
                ),
              ];
        });
      });
    });
    expect(problems).toEqual([]);
  });
});

describe("words", () => {
  it("never promise what Ballast can’t keep, nor ask for keys", () => {
    const problems = checkSeen((text, locale) =>
      NEVER_SAY[locale]
        .filter((rule) => rule.pattern.test(text))
        .map((rule) => `says ${rule.says}. ${rule.why}`),
    );
    expect(problems).toEqual([]);
  });

  it("follow each locale’s typography", () => {
    const problems = checkSeen((text, locale) =>
      TYPOGRAPHY[locale]
        .filter((rule) => rule.pattern.test(text))
        .map((rule) => `${rule.says}: ${rule.why}`),
    );
    expect(problems).toEqual([]);
  });

  it("in Russian, never mix Cyrillic and Latin letters in a word", () => {
    const problems = checkSeen((text, locale) =>
      locale === "ru"
        ? (text.match(/[\p{L}\p{M}]+/gu) ?? [])
            .filter((word) => /\p{Script=Cyrillic}/u.test(word) && /\p{Script=Latin}/u.test(word))
            .map((word) => `“${word}” mixes scripts`)
        : [],
    );
    expect(problems).toEqual([]);
  });

  it("use the glossary’s terms, never the words it avoids", () => {
    const rules = TERM_IDS.flatMap((id) => {
      return LOCALES.flatMap((locale) =>
        (TERMS[id].avoid?.[locale] ?? []).map((entry) => ({
          id,
          locale,
          entry,
          pattern: avoidPattern(entry),
        })),
      );
    });
    const problems = checkSeen((text, locale) =>
      rules
        .filter((rule) => rule.locale === locale && rule.pattern.test(text))
        .map((rule) => `says “${rule.entry}”, which the glossary avoids for ${rule.id}`),
    );
    expect(problems).toEqual([]);
  });
});

describe("kinds of text", () => {
  it("ends sentences with a period, a question or an ellipsis, and fragments without one", () => {
    const problems = checkSeen((text, _locale, key) => {
      const kind = kindOf(key);
      if (kind === "sentence" && !SENTENCE_END.test(text)) {
        return ["is a sentence without an end"];
      }
      if (kind === "fragment" && FRAGMENT_END.test(text)) {
        return ["is a fragment ending like a sentence"];
      }
      return [];
    });
    expect(problems).toEqual([]);
  });

  it("ends the same way in every locale", () => {
    const problems = keys.flatMap((key) => {
      const endings = LOCALES.map((locale) =>
        [...new Set(seen(key, locale).map(endingOf))].sort().join(" or "),
      );
      return new Set(endings).size === 1
        ? []
        : [violation(key, undefined, `ends as ${endings.join(" vs ")} (${LOCALES.join(" vs ")})`)];
    });
    expect(problems).toEqual([]);
  });

  it("says in every error what happened and what to do (principle 7)", () => {
    const errors = keys.filter((key) => ERROR_KEY.test(key));
    expect(errors.length).toBeGreaterThan(10);
    const problems = errors.flatMap((key) =>
      LOCALES.flatMap((locale) =>
        seen(key, locale)
          .filter((text) => sentences(text) < 2)
          .map((text) =>
            violation(key, locale, "is one sentence, not what happened and what to do", text),
          ),
      ),
    );
    expect(problems).toEqual([]);
  });

  it(`keeps buttons within ${BUTTON_MAX} characters, an argument counted as eight`, () => {
    const problems = keys
      .filter((key) => key.endsWith(".button"))
      .flatMap((key) =>
        LOCALES.flatMap((locale) =>
          seen(key, locale, () => "00000000")
            .filter((text) => [...text].length > BUTTON_MAX)
            .map((text) => violation(key, locale, `${[...text].length} characters`, text)),
        ),
      );
    expect(problems).toEqual([]);
  });

  it(`keeps the phone’s tab labels within ${TAB_MAX} characters`, () => {
    const problems = TAB_KEYS.flatMap((key) =>
      LOCALES.filter((locale) => [...messages[key][locale]].length > TAB_MAX).map((locale) =>
        violation(key, locale, "is too long for the tab bar", messages[key][locale]),
      ),
    );
    expect(problems).toEqual([]);
  });
});

/** Every action of the rule (`Action["kind"]` in `@ballast/math`) but `none`, which is silent. */
const ACTION_KINDS = [
  "topUpTrading",
  "repayLending",
  "returnExcess",
  "reduceTrading",
  "reduceLending",
  "noRemedy",
] as const satisfies readonly Exclude<Action["kind"], "none">[];

/** `true` only if the list above has every kind: a kind the rule gains fails the typecheck. */
type Unlisted = Exclude<Exclude<Action["kind"], "none">, (typeof ACTION_KINDS)[number]>;
const listsEveryKind: [Unlisted] extends [never] ? true : Unlisted = true;

describe("the autopilot’s words", () => {
  it("say what every action did and why (principle 3)", () => {
    expect(listsEveryKind).toBe(true);
    const missing = ACTION_KINDS.flatMap((kind) => {
      const prefix = `autopilot.action.${kind}`;
      const title = keys.includes(`${prefix}.title` as MessageKey);
      const why = keys.some((key) => key === `${prefix}.why` || key.startsWith(`${prefix}.why.`));
      return [...(title ? [] : [`${prefix}.title`]), ...(why ? [] : [`${prefix}.why`])];
    });
    expect(missing).toEqual([]);
  });
});

/** The TypeScript type of an argument's value. */
function typeOf(arg: Arg): string {
  switch (arg.kind) {
    case "text":
      return "string";
    case "plural":
      return "number";
    case "select":
      return arg.options.map((option) => JSON.stringify(option)).join(" | ");
  }
}

/** `src/args.generated.ts`: the values of every message that takes any. */
function argsSource(): string {
  const lines = [
    "// Generated from the messages by `make copy` (test/catalog.test.ts). Do not edit.",
    "",
    "/** The values each message with arguments takes, by key. */",
    "export interface MessageArgs {",
  ];
  for (const key of [...keys].sort()) {
    const args = reading(key, "en").args;
    if (args.size > 0) {
      const fields = [...args]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, arg]) => `readonly ${name}: ${typeOf(arg)}`);
      lines.push(`  readonly "${key}": { ${fields.join("; ")} };`);
    }
  }
  lines.push("}", "");
  return lines.join("\n");
}

describe("generated files", () => {
  it("types every message’s values in src/args.generated.ts", () => {
    expectGenerated(new URL("../src/args.generated.ts", import.meta.url), argsSource());
  });
});
