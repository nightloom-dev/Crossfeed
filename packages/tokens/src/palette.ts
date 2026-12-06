import type { Hex } from "./color.js";

/**
 * Every color Ballast uses. Interfaces never use a color directly: they use roles
 * (`themes.ts`), and each role names one of these entries, so no hex value appears
 * anywhere else.
 *
 * Steps are named so that a higher number is darker within a ramp; a test checks it.
 * Where the values come from:
 *
 * - Grays: one cool family from the paper to the ink, all turned toward the ink's hue
 *   (gray-950, OKLCH hue 267), so that lines, text and surfaces read as one drawing. The
 *   page is white: structure is drawn with hairlines (gray-100) and never with a fill.
 * - Blue: the one color of the interface, kept for money in motion and for what the
 *   autopilot does (`themes.ts`). blue-600 is that blue on white; 300 and 400 are the same
 *   hue for a dark page; 50 and 950 are its tints.
 * - Status marks (amber-400, orange-400, red-600): the reference status colors of the
 *   data-visualization method the charts follow, moved slightly (at most 4.2 ΔE) so that
 *   every pair of them stays apart for people with protanopia or deuteranopia, not only
 *   neighbors. "In order" has no color of its own: it is gray-500, which stays apart from
 *   all three, so color appears on a screen only when something needs attention.
 * - Status foregrounds (amber-800, orange-800, red-700 on light; red-300 on dark): the same
 *   hues at a lightness that clears 4.5:1 for text.
 * - Tints (the 50 and 950 steps): each hue at OKLCH lightness near 0.96 (light) or 0.27
 *   (dark), so that banners of every tone read equally light or dark.
 */
export const palette = {
  "gray-0": "#ffffff",
  "gray-50": "#f4f5f8",
  "gray-100": "#dfe1e7",
  "gray-200": "#c4c7d1",
  "gray-300": "#a2a6b3",
  "gray-400": "#8a8d98",
  "gray-500": "#777b88",
  "gray-600": "#646874",
  "gray-700": "#3a4154",
  "gray-800": "#2a3145",
  "gray-850": "#20273a",
  "gray-875": "#1a2032",
  "gray-900": "#131929",
  "gray-950": "#0d1220",

  "blue-50": "#eef1ff",
  "blue-300": "#a3b3ff",
  "blue-400": "#7e93ff",
  "blue-600": "#3f5bf6",
  "blue-700": "#2f47d1",
  "blue-950": "#171f45",

  "amber-50": "#feefcf",
  "amber-400": "#f3ba25",
  "amber-800": "#8a5d00",
  "amber-950": "#2f250e",

  "orange-50": "#feece6",
  "orange-400": "#e4896c",
  "orange-800": "#a34e2a",
  "orange-950": "#35201a",

  "red-50": "#ffebe9",
  "red-300": "#ee7378",
  "red-600": "#c83841",
  "red-700": "#b52f39",
  "red-950": "#361f1f",
} as const satisfies Readonly<Record<string, Hex>>;

/** The name of a palette entry, such as `"blue-600"`. */
export type PaletteName = keyof typeof palette;
