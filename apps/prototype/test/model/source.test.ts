import { describe, expect, it } from "vitest";
import { toSource } from "../../src/model/source.js";

describe("toSource", () => {
  it("writes scalars as TypeScript literals", () => {
    expect(toSource(12n)).toBe("12n");
    expect(toSource(-3)).toBe("-3");
    expect(toSource("a “quote”")).toBe('"a “quote”"');
    expect(toSource(null)).toBe("null");
    expect(toSource(true)).toBe("true");
  });

  it("keeps short values on one line", () => {
    expect(toSource({ a: 1, "b-c": [2n, "x"], d: {} })).toBe('{ a: 1, "b-c": [2n, "x"], d: {} }');
  });

  it("breaks long values over lines, indented by two", () => {
    const long = { first: "x".repeat(60), second: ["y".repeat(40), { z: 1 }] };
    expect(toSource(long)).toBe(
      [
        "{",
        `  first: "${"x".repeat(60)}",`,
        `  second: ["${"y".repeat(40)}", { z: 1 }],`,
        "}",
      ].join("\n"),
    );
  });

  it("counts what comes before a value on its line", () => {
    const value = { name: "n".repeat(80) };
    expect(toSource(value, 0, 0)).toBe(`{ name: "${"n".repeat(80)}" }`);
    expect(toSource(value, 0, 20)).toContain("\n");
  });

  it("refuses what TypeScript can't hold as a literal", () => {
    expect(() => toSource(Number.NaN)).toThrow(RangeError);
    expect(() => toSource(undefined)).toThrow(TypeError);
    expect(() => toSource(() => 1)).toThrow(TypeError);
  });
});
