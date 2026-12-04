import { describe, expect, it } from "vitest";
import {
  COLOR_ROLES,
  CONTRAST_RULES,
  type ColorRole,
  color,
  contrastResults,
  DISTINCT_MINIMUM,
  DISTINCT_SETS,
  distinctResults,
  GATED_DEFICIENCIES,
  HEALTH_TONES,
  type StatusPart,
  statusRole,
  THEMES,
  TONES,
} from "../src/index.js";

const PARTS: readonly StatusPart[] = ["mark", "fg", "tint"];

/** Roles no contrast rule or distinct set covers, and why that is right. */
const UNCHECKED: Readonly<Partial<Record<ColorRole, string>>> = {
  "border.subtle": "decorative: cards and dividers are told apart by spacing and content",
  "chart.grid": "recessive by design; values are labeled or in the table view",
  "chart.axis": "recessive by design; tick labels are text and checked as ink",
  "status.info.mark": "info carries no risk level, so it is not compared with the health marks",
};

describe.each(THEMES)("the %s theme", (theme) => {
  it.each(contrastResults(theme).map((result) => [result.foreground, result.background, result]))(
    "%s on %s clears its contrast minimum",
    (_foreground, _background, result) => {
      expect(result.ratio).toBeGreaterThanOrEqual(result.minimum);
    },
  );

  it.each(distinctResults(theme).map((result) => [result.first, result.second, result]))(
    "%s and %s stay apart",
    (_first, _second, result) => {
      expect(result.normal).toBeGreaterThanOrEqual(DISTINCT_MINIMUM.normal);
      for (const deficiency of GATED_DEFICIENCIES) {
        expect(result[deficiency], deficiency).toBeGreaterThanOrEqual(DISTINCT_MINIMUM.deficiency);
      }
    },
  );
});

describe("color roles", () => {
  it("exist for every part of every tone", () => {
    for (const tone of TONES) {
      for (const part of PARTS) {
        expect(COLOR_ROLES).toContain(statusRole(tone, part));
      }
    }
  });

  it("are all checked, or exempt for a stated reason", () => {
    const checked = new Set<ColorRole>([
      ...CONTRAST_RULES.flatMap(({ foregrounds, backgrounds }) => [...foregrounds, ...backgrounds]),
      ...DISTINCT_SETS.flatMap(({ colors }) => colors),
    ]);
    const exempt = new Set(Object.keys(UNCHECKED));
    const unaccounted = COLOR_ROLES.filter((role) => !checked.has(role) && !exempt.has(role));
    expect(unaccounted).toEqual([]);
    const needless = [...exempt].filter((role) => checked.has(role as ColorRole));
    expect(needless).toEqual([]);
  });

  it("keep status marks the same in both themes: status never follows the theme", () => {
    for (const tone of TONES) {
      const role = statusRole(tone, "mark");
      if (tone !== "info") {
        expect(color("dark", role), role).toBe(color("light", role));
      }
    }
  });

  it("map health levels to tones in order of severity", () => {
    expect(Object.values(HEALTH_TONES)).toEqual(["good", "warning", "serious", "critical"]);
  });
});
