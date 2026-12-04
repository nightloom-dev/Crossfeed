/**
 * The glossary: every term is named and defined in every locale, names never collide or
 * contradict the words a term avoids, and `docs/ux/glossary.md` shows exactly this.
 */
import { describe, expect, it } from "vitest";
import { avoidPattern, TERM_IDS, TERMS, type TermId } from "../src/glossary.js";
import { LOCALES, type Locale } from "../src/locale.js";
import { glossary } from "../src/messages/glossary.js";
import { expectGenerated } from "./generated.js";
import { NEVER_SAY, TYPOGRAPHY } from "./rules.js";

type GlossaryKey = keyof typeof glossary;

function termName(id: TermId, locale: Locale): string {
  return glossary[`glossary.${id}.term` as GlossaryKey][locale];
}

function definition(id: TermId, locale: Locale): string {
  return glossary[`glossary.${id}.definition` as GlossaryKey][locale];
}

describe("the glossary", () => {
  it("names and defines every term, and has nothing else", () => {
    const expected = TERM_IDS.flatMap((id) => [`glossary.${id}.term`, `glossary.${id}.definition`]);
    expect(Object.keys(glossary).sort()).toEqual(expected.sort());
  });

  it("gives every term its own name in each locale", () => {
    const clashes = LOCALES.flatMap((locale) => {
      const byName = new Map<string, TermId[]>();
      for (const id of TERM_IDS) {
        const name = termName(id, locale).toLocaleLowerCase(locale);
        byName.set(name, [...(byName.get(name) ?? []), id]);
      }
      return [...byName]
        .filter(([, ids]) => ids.length > 1)
        .map(([name, ids]) => `${locale}: “${name}” names ${ids.join(", ")}`);
    });
    expect(clashes).toEqual([]);
  });

  it("never avoids a word that another term is named with", () => {
    const contradictions = TERM_IDS.flatMap((id) =>
      LOCALES.flatMap((locale) =>
        (TERMS[id].avoid?.[locale] ?? []).flatMap((entry) => {
          const pattern = avoidPattern(entry);
          return TERM_IDS.filter((other) => pattern.test(termName(other, locale))).map(
            (other) => `${id} avoids “${entry}” [${locale}], the name of ${other}`,
          );
        }),
      ),
    );
    expect(contradictions).toEqual([]);
  });
});

describe("avoidPattern", () => {
  it("matches whole words in any case, spaces as any whitespace", () => {
    const pattern = avoidPattern("health factor");
    expect(pattern.test("Your Health  factor")).toBe(true);
    expect(pattern.test("healthfactor")).toBe(false);
    expect(avoidPattern("займ").test("Погасить займ.")).toBe(true);
    expect(avoidPattern("займ").test("Загрузка займа")).toBe(false);
    expect(avoidPattern("AI").test("Fair price")).toBe(false);
  });

  it("matches any ending of a word that ends with a star", () => {
    const pattern = avoidPattern("буфер*");
    expect(pattern.test("Буфера хватит")).toBe(true);
    expect(pattern.test("антибуфер")).toBe(false);
    const phrase = avoidPattern("безопасн* зон*");
    expect(phrase.test("до безопасной зоны")).toBe(true);
    expect(phrase.test("безопасно, зона")).toBe(false);
    expect(avoidPattern("safety zone*").test("Safety zones")).toBe(true);
  });

  it("takes other characters literally", () => {
    expect(avoidPattern("a.b").test("axb")).toBe(false);
    expect(avoidPattern("a.b").test("a.b")).toBe(true);
  });
});

/** An `avoid` entry as a reader would see it: `безопасн* зон*` is `безопасн… зон…`. */
function shown(entry: string): string {
  return entry.replace(/\*(?=\s|$)/gu, "…");
}

/** Characters shown as code, so that spaces and quotes stay visible; words as they are. */
function symbols(text: string): string {
  return /\p{L}/u.test(text) ? cell(text) : `\`${cell(text)}\``;
}

/** A Markdown table cell: pipes escaped. */
function cell(text: string): string {
  return text.replaceAll("|", "\\|");
}

/** `docs/ux/glossary.md`, in Russian like the rest of `docs/ux`. */
function glossaryPage(): string {
  const lines = [
    "<!-- Создан из packages/copy (src/messages/glossary.ts, src/glossary.ts, test/rules.ts) командой `make copy`. Не правьте руками. -->",
    "",
    "# Словарь",
    "",
    "Одно понятие — одно слово (принцип 13 в [principles.md](principles.md)). Интерфейс, уведомления, справка и документация называют вещи так, как здесь, а тесты пакета `@ballast/copy` проверяют каждое сообщение: слова из строк «Не говорим» в интерфейс не попадут. Как писать, объясняет [voice-and-tone.md](voice-and-tone.md).",
    "",
    "Чтобы изменить термин, правьте `packages/copy/src/messages/glossary.ts` (название и определение) и `packages/copy/src/glossary.ts` (имя в коде, запреты, пояснение), затем запустите `make copy`.",
    "",
    "## Термины",
    "",
    "| Термин | English | В коде |",
    "|---|---|---|",
    ...TERM_IDS.map((id) => {
      const code = TERMS[id].code;
      return `| [${cell(termName(id, "ru"))}](#${id}) | ${cell(termName(id, "en"))} | ${code === undefined ? "" : `\`${cell(code)}\``} |`;
    }),
    "",
  ];
  for (const id of TERM_IDS) {
    const rules = TERMS[id];
    lines.push(
      `<a id="${id}"></a>`,
      "",
      `### ${termName(id, "ru")} · ${termName(id, "en")}`,
      "",
      definition(id, "ru"),
      "",
      `*${definition(id, "en")}*`,
      "",
    );
    const facts: string[] = [];
    if (rules.code !== undefined) {
      facts.push(`- **В коде:** \`${rules.code}\``);
    }
    const avoid = LOCALES.map((locale) => (rules.avoid?.[locale] ?? []).map(shown).join(", "))
      .map((words, index) => (index === 0 || words === "" ? words : `*${words}*`))
      .filter((words) => words !== "");
    if (avoid.length > 0) {
      facts.push(`- **Не говорим:** ${avoid.join(" · ")}`);
    }
    if (rules.note !== undefined) {
      facts.push(`- **Почему:** ${rules.note}`);
    }
    if (facts.length > 0) {
      lines.push(...facts, "");
    }
  }
  lines.push(
    "## Не говорим никогда",
    "",
    "Обещания, которые Ballast не может выполнить, и просьбы, которых честный интерфейс не делает. Отрицание разрешено: «Ballast не гарантирует доход» — нужная оговорка.",
    "",
    "| Язык | Не говорим | Почему |",
    "|---|---|---|",
    ...LOCALES.flatMap((locale) =>
      NEVER_SAY[locale].map((rule) => `| ${locale} | ${cell(rule.says)} | ${cell(rule.why)} |`),
    ),
    "",
    "## Типографика",
    "",
    "| Язык | Не пишем | Почему |",
    "|---|---|---|",
    ...LOCALES.flatMap((locale) =>
      TYPOGRAPHY[locale].map((rule) => `| ${locale} | ${symbols(rule.says)} | ${cell(rule.why)} |`),
    ),
    "",
  );
  return lines.join("\n");
}

describe("generated files", () => {
  it("shows the glossary in docs/ux/glossary.md", () => {
    expectGenerated(new URL("../../../docs/ux/glossary.md", import.meta.url), glossaryPage());
  });
});
