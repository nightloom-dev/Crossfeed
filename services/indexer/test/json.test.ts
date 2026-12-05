/** Values as JSON (ADR 0005, "Vectors"): u64s as decimal strings, bytes as hex, order kept. */
import { decodeEvent } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import { fromHex, sortable, toHex, toJson, unsortable } from "../src/json.js";
import { VECTORS } from "./vectors.js";

describe("toJson", () => {
  it("writes bigints as decimal strings and bytes as hex, deep, and leaves the rest", () => {
    expect(
      toJson({
        a: 18_446_744_073_709_551_615n,
        b: new Uint8Array([0, 255]),
        c: [{ d: -1n }],
        e: "text",
        f: 1,
        g: true,
        h: null,
      }),
    ).toEqual({
      a: "18446744073709551615",
      b: "00ff",
      c: [{ d: "-1" }],
      e: "text",
      f: 1,
      g: true,
      h: null,
    });
  });

  it("gives every event vector in the vectors' own JSON form", () => {
    for (const one of [...VECTORS.events, ...VECTORS.newer]) {
      expect(toJson(decodeEvent(fromHex(one.data))), one.case).toEqual(one.event);
    }
    for (const one of VECTORS.unknown) {
      expect(toJson(decodeEvent(fromHex(one.data))), one.case).toMatchObject({
        name: "Unknown",
        ...one.unknown,
      });
    }
  });
});

describe("hex", () => {
  it("goes both ways", () => {
    const bytes = new Uint8Array([0, 1, 127, 128, 255]);
    expect(toHex(bytes)).toBe("00017f80ff");
    expect(fromHex("00017f80ff")).toEqual(bytes);
    expect(fromHex("")).toEqual(new Uint8Array());
  });

  it("refuses what is not lowercase hex of whole bytes", () => {
    expect(() => fromHex("abc")).toThrow(RangeError);
    expect(() => fromHex("AB")).toThrow(RangeError);
    expect(() => fromHex("zz")).toThrow(RangeError);
  });
});

describe("sortable", () => {
  it("orders u64s as text as they order as numbers", () => {
    const values = [0n, 9n, 10n, 1_000n, 2n ** 53n + 1n, 2n ** 63n, 2n ** 64n - 1n];
    const texts = values.map(sortable);
    expect([...texts].sort()).toEqual(texts);
    expect(texts.every((text) => text.length === 20)).toBe(true);
    expect(texts.map(unsortable)).toEqual(values.map(String));
  });

  it("refuses what is not a u64", () => {
    expect(() => sortable(-1n)).toThrow(RangeError);
    expect(() => sortable(2n ** 64n)).toThrow(RangeError);
  });
});
