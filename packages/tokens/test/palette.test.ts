import { describe, expect, it } from "vitest";
import { isHex, oklch, type PaletteName, palette, THEMES, themes } from "../src/index.js";

const NAMES = Object.keys(palette) as PaletteName[];

describe("palette", () => {
  it("holds lowercase #rrggbb values, each once", () => {
    for (const name of NAMES) {
      expect(isHex(palette[name]), name).toBe(true);
    }
    expect(new Set(Object.values(palette)).size).toBe(NAMES.length);
  });

  it("has no entry that no role uses", () => {
    const used = new Set(THEMES.flatMap((theme) => Object.values(themes[theme])));
    expect(NAMES.filter((name) => !used.has(name))).toEqual([]);
  });

  it("names steps so that a higher number is darker within a ramp", () => {
    const ramps = new Map<string, { step: number; lightness: number; name: string }[]>();
    for (const name of NAMES) {
      const match = /^([a-z]+)-(\d+)$/u.exec(name);
      expect(match, `${name} is not <ramp>-<step>`).not.toBeNull();
      const [, ramp = "", step = ""] = match ?? [];
      const steps = ramps.get(ramp) ?? [];
      steps.push({ step: Number(step), lightness: oklch(palette[name]).lightness, name });
      ramps.set(ramp, steps);
    }
    for (const steps of ramps.values()) {
      steps.sort((a, b) => a.step - b.step);
      for (let i = 1; i < steps.length; i++) {
        const [lighter, darker] = [steps[i - 1], steps[i]];
        expect(
          darker?.lightness,
          `${darker?.name} must be darker than ${lighter?.name}`,
        ).toBeLessThan(lighter?.lightness ?? 0);
      }
    }
  });
});
