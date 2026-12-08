/**
 * The glossary: every term is named and defined in every locale, and names never collide or
 * contradict the words a term avoids.
 */
import { describe, expect, it } from "vitest";
import { avoidPattern, TERM_IDS, TERMS, type TermId } from "../src/glossary.js";
import { LOCALES, type Locale } from "../src/locale.js";
import { glossary } from "../src/messages/glossary.js";

type GlossaryKey = keyof typeof glossary;

function termName(id: TermId, locale: Locale): string {
  return glossary[`glossary.${id}.term` as GlossaryKey][locale];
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
