import { contrastRatio, type Deficiency, deltaE } from "./color.js";
import { type ColorRole, color, statusRole, type ThemeName, TONES, type Tone } from "./themes.js";

/**
 * What a color pair must clear, by WCAG 2.2 AA:
 * - `text`: 4.5:1 (1.4.3). Holds for all text, so large text needs no exception.
 * - `nonText`: 3:1 (1.4.11) for control outlines, the focus ring and chart marks.
 * - `disabledText`: 3:1. WCAG exempts disabled controls; Ballast does not, because a
 *   disabled action always says why it is unavailable and the label must stay readable.
 */
export type ContrastKind = "text" | "nonText" | "disabledText";

export const CONTRAST_MINIMUM: Readonly<Record<ContrastKind, number>> = {
  text: 4.5,
  nonText: 3,
  disabledText: 3,
};

/** Every foreground must clear the minimum of `kind` on every background. */
export interface ContrastRule {
  readonly kind: ContrastKind;
  readonly foregrounds: readonly ColorRole[];
  readonly backgrounds: readonly ColorRole[];
}

const BACKGROUNDS = ["bg.page", "bg.surface", "bg.raised", "bg.sunken", "bg.hover"] as const;
const TINTS = TONES.map((tone) => statusRole(tone, "tint"));

const statusText = (tone: Tone): ContrastRule => ({
  kind: "text",
  foregrounds: [statusRole(tone, "fg")],
  backgrounds: [...BACKGROUNDS, statusRole(tone, "tint")],
});

/**
 * Where each foreground may appear. A component that puts a foreground on a background
 * not listed here needs a new rule first.
 *
 * Status marks are absent on purpose: they never carry meaning alone. Their check is
 * {@link DISTINCT_SETS}.
 */
export const CONTRAST_RULES: readonly ContrastRule[] = [
  {
    kind: "text",
    foregrounds: ["ink.primary", "ink.secondary"],
    backgrounds: [...BACKGROUNDS, "accent.tint", ...TINTS],
  },
  // Links and quiet buttons also sit on banners, whose background is a status tint.
  {
    kind: "text",
    foregrounds: ["accent.fg"],
    backgrounds: [...BACKGROUNDS, "accent.tint", ...TINTS],
  },
  ...TONES.map(statusText),
  {
    kind: "text",
    foregrounds: ["accent.onFill"],
    backgrounds: ["accent.fill", "accent.fillHover", "accent.fillPressed"],
  },
  {
    kind: "disabledText",
    foregrounds: ["ink.disabled"],
    backgrounds: ["bg.page", "bg.surface", "bg.raised", "bg.sunken"],
  },
  // Secondary buttons sit on banners too, and controls on a selected (accent tint) row.
  {
    kind: "nonText",
    foregrounds: ["border.control"],
    backgrounds: [...BACKGROUNDS, "accent.tint", ...TINTS],
  },
  {
    kind: "nonText",
    foregrounds: ["focus.ring"],
    backgrounds: [...BACKGROUNDS, "accent.tint", ...TINTS],
  },
  {
    kind: "nonText",
    foregrounds: ["accent.fill"],
    backgrounds: ["bg.page", "bg.surface", "bg.raised"],
  },
  {
    kind: "nonText",
    foregrounds: ["chart.subject", "chart.context", "chart.reference"],
    backgrounds: ["bg.page", "bg.surface", "bg.raised"],
  },
  { kind: "nonText", foregrounds: ["chart.subject"], backgrounds: ["chart.band"] },
];

export interface ContrastResult {
  readonly kind: ContrastKind;
  readonly foreground: ColorRole;
  readonly background: ColorRole;
  readonly ratio: number;
  readonly minimum: number;
}

/** Every pair the rules name, measured in `theme`. */
export function contrastResults(theme: ThemeName): readonly ContrastResult[] {
  return CONTRAST_RULES.flatMap(({ kind, foregrounds, backgrounds }) =>
    foregrounds.flatMap((foreground) =>
      backgrounds.map((background) => ({
        kind,
        foreground,
        background,
        ratio: contrastRatio(color(theme, foreground), color(theme, background)),
        minimum: CONTRAST_MINIMUM[kind],
      })),
    ),
  );
}

/**
 * How far apart colors in one set must stay, as ΔE (OKLab × 100): under protanopia and
 * deuteranopia, where most color vision deficiency falls, and under normal vision. The
 * thresholds are those of the data-visualization method the palette follows.
 */
export const DISTINCT_MINIMUM = { deficiency: 8, normal: 15 } as const;

/** The deficiencies the minimum holds under. Tritanopia is reported, not required. */
export const GATED_DEFICIENCIES: readonly Deficiency[] = ["protanopia", "deuteranopia"];

/** Colors that must be told apart, every pair of them. */
export interface DistinctSet {
  readonly name: string;
  readonly colors: readonly ColorRole[];
}

export const DISTINCT_SETS: readonly DistinctSet[] = [
  {
    name: "health",
    colors: [
      "status.good.mark",
      "status.warning.mark",
      "status.serious.mark",
      "status.critical.mark",
    ],
  },
  { name: "chart", colors: ["chart.subject", "chart.context"] },
];

export interface DistinctResult {
  readonly set: string;
  readonly first: ColorRole;
  readonly second: ColorRole;
  readonly normal: number;
  readonly protanopia: number;
  readonly deuteranopia: number;
  readonly tritanopia: number;
}

/** Every pair within every set, measured in `theme`. */
export function distinctResults(theme: ThemeName): readonly DistinctResult[] {
  return DISTINCT_SETS.flatMap(({ name, colors }) =>
    colors.flatMap((first, index) =>
      colors.slice(index + 1).map((second) => {
        const a = color(theme, first);
        const b = color(theme, second);
        return {
          set: name,
          first,
          second,
          normal: deltaE(a, b),
          protanopia: deltaE(a, b, "protanopia"),
          deuteranopia: deltaE(a, b, "deuteranopia"),
          tritanopia: deltaE(a, b, "tritanopia"),
        };
      }),
    ),
  );
}
