import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  type Deficiency,
  deltaE,
  isHex,
  oklab,
  oklch,
  parseHex,
  relativeLuminance,
  simulate,
  toLinear,
} from "../src/index.js";

const DEFICIENCIES: readonly Deficiency[] = ["protanopia", "deuteranopia", "tritanopia"];

describe("parseHex", () => {
  it("reads the channels of #rrggbb", () => {
    expect(parseHex("#1b64be")).toEqual([27 / 255, 100 / 255, 190 / 255]);
    expect(parseHex("#000000")).toEqual([0, 0, 0]);
    expect(parseHex("#ffffff")).toEqual([1, 1, 1]);
  });

  it.each(["#fff", "#ffffff0", "ffffff", "#FFFFFF", "#gggggg", "", " #ffffff"])(
    "rejects %j",
    (value) => {
      expect(isHex(value)).toBe(false);
      expect(() => parseHex(value)).toThrow(RangeError);
    },
  );
});

describe("WCAG 2 contrast", () => {
  it("undoes the sRGB curve on both sides of its threshold", () => {
    expect(toLinear(0)).toBe(0);
    expect(toLinear(0.04045)).toBeCloseTo(0.04045 / 12.92, 12);
    expect(toLinear(0.5)).toBeCloseTo(0.214041, 6);
    expect(toLinear(1)).toBeCloseTo(1, 12);
  });

  it("weighs the primaries as WCAG does", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 12);
    expect(relativeLuminance("#ff0000")).toBeCloseTo(0.2126, 12);
    expect(relativeLuminance("#00ff00")).toBeCloseTo(0.7152, 12);
    expect(relativeLuminance("#0000ff")).toBeCloseTo(0.0722, 12);
  });

  it("matches published ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 12);
    // The darkest gray that fails and the lightest that passes 4.5:1 on white.
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  it("is symmetric, and 1 for a color on itself", () => {
    expect(contrastRatio("#1b64be", "#f9f9f9")).toBe(contrastRatio("#f9f9f9", "#1b64be"));
    expect(contrastRatio("#1b64be", "#1b64be")).toBe(1);
  });
});

describe("OKLab", () => {
  it("matches Ottosson's reference values", () => {
    const [l, a, b] = oklab("#ff0000");
    expect(l).toBeCloseTo(0.627955, 5);
    expect(a).toBeCloseTo(0.224863, 5);
    expect(b).toBeCloseTo(0.125846, 5);
    const [l2, a2, b2] = oklab("#0000ff");
    expect(l2).toBeCloseTo(0.452014, 5);
    expect(a2).toBeCloseTo(-0.032457, 5);
    expect(b2).toBeCloseTo(-0.311528, 5);
  });

  it("puts white at L = 1 and grays on the neutral axis", () => {
    const [l, a, b] = oklab("#ffffff");
    expect(l).toBeCloseTo(1, 6);
    expect(a).toBeCloseTo(0, 6);
    expect(b).toBeCloseTo(0, 6);
    expect(oklab("#000000")).toEqual([0, 0, 0]);
    expect(oklch("#757575").chroma).toBeCloseTo(0, 6);
  });
});

describe("color vision deficiency", () => {
  it("applies Machado's matrices to linear RGB", () => {
    // Pure red picks out the first column; the negative third row is clamped to 0.
    const [r, g, b] = simulate("#ff0000", "protanopia");
    expect(r).toBeCloseTo(0.152286, 6);
    expect(g).toBeCloseTo(0.114503, 6);
    expect(b).toBe(0);
    const [r2, g2, b2] = simulate("#0000ff", "tritanopia");
    expect(r2).toBe(0);
    expect(g2).toBeCloseTo(0.147602, 6);
    expect(b2).toBeCloseTo(0.3039, 6);
  });

  it.each(DEFICIENCIES)("leaves grays unchanged under %s", (deficiency) => {
    for (const gray of ["#000000", "#757575", "#c2c2c2", "#ffffff"]) {
      expect(deltaE(gray, gray, deficiency)).toBe(0);
      const seen = simulate(gray, deficiency);
      const level = toLinear(parseHex(gray)[0]);
      for (const channel of seen) {
        expect(channel).toBeCloseTo(level, 5);
      }
    }
  });

  it("measures distance in OKLab × 100", () => {
    expect(deltaE("#000000", "#ffffff")).toBeCloseTo(100, 4);
    expect(deltaE("#1b64be", "#1b64be")).toBe(0);
    expect(deltaE("#1b64be", "#c83841")).toBe(deltaE("#c83841", "#1b64be"));
  });

  it("brings red and green together for a person with deuteranopia", () => {
    const normal = deltaE("#ff0000", "#00ff00");
    const deuteranopia = deltaE("#ff0000", "#00ff00", "deuteranopia");
    expect(deuteranopia).toBeLessThan(normal / 2);
  });
});
