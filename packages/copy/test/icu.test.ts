/** The reader of ICU sources that the catalog test relies on. */
import { describe, expect, it } from "vitest";
import { type Arg, describeArg, read, sameArg, variants } from "./icu.js";

describe("read", () => {
  it("finds text, plural and select arguments", () => {
    const { args, problems } = read(
      "{who}: {count, plural, one {# day} other {# days}} {direction, select, up {up} down {down} other {moved}}",
      "en",
    );
    expect(problems).toEqual([]);
    expect([...args]).toEqual([
      ["who", { kind: "text" }],
      ["count", { kind: "plural" }],
      ["direction", { kind: "select", options: ["down", "up"] }],
    ]);
  });

  it("accepts every form a locale needs, exact matches and ordinals", () => {
    expect(
      read("{n, plural, one {# день} few {# дня} many {# дней} other {# дня}}", "ru").problems,
    ).toEqual([]);
    expect(read("{n, plural, =0 {none} one {# day} other {# days}}", "en").problems).toEqual([]);
    expect(
      read("{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}", "en").problems,
    ).toEqual([]);
  });

  it("reports a missing plural form and one the locale never uses", () => {
    expect(read("{n, plural, one {# день} other {# дней}}", "ru").problems).toEqual([
      "{n} lacks the “few” form ru needs",
      "{n} lacks the “many” form ru needs",
    ]);
    expect(read("{n, plural, one {# day} few {# days} other {# days}}", "en").problems).toEqual([
      "{n} has a “few” form en never uses",
    ]);
  });

  it("reports markup, formatting inside the message and offsets", () => {
    expect(read("a <b>bold</b> word", "en").problems).toEqual([
      "<b> is markup: structure belongs to the component",
    ]);
    expect(read("{amount, number} at {when, date, short}", "en").problems).toEqual([
      "{amount, number} formats inside the message: pass text from format.ts",
      "{when, date} formats inside the message: pass text from format.ts",
    ]);
    expect(read("{n, plural, offset:1 one {#} other {#}}", "en").problems).toEqual([
      "{n} has an offset: say the number instead",
    ]);
  });

  it("reports bad names, an argument of two kinds and an empty select", () => {
    expect(read("{Bad_name}", "en").problems).toEqual(["{Bad_name} is not a camelCase name"]);
    expect(read("{n} and {n, plural, one {#} other {#}}", "en").problems).toEqual([
      "{n} is both text and plural",
    ]);
    expect(read("{d, select, other {z}}", "en").problems).toEqual([
      "{d} is a select with nothing to choose",
    ]);
  });

  it("reports a source that does not parse, a missing `other` included", () => {
    expect(read("unclosed {", "en").problems).toEqual([
      "does not parse: EXPECT_ARGUMENT_CLOSING_BRACE",
    ]);
    expect(read("{n, plural, one {#}}", "en").problems).toEqual([
      "does not parse: MISSING_OTHER_CLAUSE",
    ]);
  });
});

describe("variants", () => {
  it("renders every branch, arguments filled and # as one", () => {
    const { elements } = read(
      "{d, select, up {Rose} down {Fell} other {Moved}} {x}, {n, plural, one {# day} other {# days}}.",
      "en",
    );
    expect(variants(elements, (name) => `<${name}>`)).toEqual([
      "Rose <x>, 1 day.",
      "Rose <x>, 1 days.",
      "Fell <x>, 1 day.",
      "Fell <x>, 1 days.",
      "Moved <x>, 1 day.",
      "Moved <x>, 1 days.",
    ]);
  });

  it("renders a message without arguments as itself", () => {
    expect(variants(read("Готово.", "ru").elements, () => "")).toEqual(["Готово."]);
  });
});

describe("arguments", () => {
  const select = (...options: string[]): Arg => ({ kind: "select", options });
  it("are the same when their values are", () => {
    expect(sameArg({ kind: "text" }, { kind: "text" })).toBe(true);
    expect(sameArg({ kind: "text" }, { kind: "plural" })).toBe(false);
    expect(sameArg(select("down", "up"), select("down", "up"))).toBe(true);
    expect(sameArg(select("down", "up"), select("down"))).toBe(false);
  });

  it("describe themselves", () => {
    expect(describeArg({ kind: "plural" })).toBe("plural");
    expect(describeArg(select("down", "up"))).toBe("select (down, up)");
  });
});
