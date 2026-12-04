import type { Hex } from "./color.js";

/**
 * Every color Ballast uses. Interfaces never use a color directly: they use roles
 * (`themes.ts`), and each role names one of these entries, so no hex value appears
 * anywhere else.
 *
 * Steps are named so that a higher number is darker within a ramp; a test checks it.
 * Where the values come from:
 *
 * - The blue ramp: the reference palette of the data-visualization method the charts
 *   follow.
 * - Grays: the reference grays at their own lightness, turned a little toward the blue
 *   ramp's hue (OKLCH hue 258, chroma at most 0.026), so that surfaces and text read as
 *   one cool family with the accent. The dark surfaces sit a step closer to the page.
 * - Status marks (green-500, amber-400, orange-400, red-600): the reference status
 *   colors, moved slightly (at most 4.2 ΔE) so that every pair of them stays apart for
 *   people with protanopia or deuteranopia, not only neighbors.
 * - Status foregrounds (green-800, amber-800, orange-800, red-700 on light; green-300,
 *   red-300 on dark): the same hues at a lightness that clears 4.5:1 for text.
 * - Tints (the 50 and 950 steps): each hue at OKLCH lightness 0.955 (light) or 0.27
 *   (dark), so that banners of every tone read equally light or dark.
 */
export const palette = {
  "gray-0": "#ffffff",
  "gray-25": "#f8f9fb",
  "gray-50": "#f0f2f5",
  "gray-75": "#edeff3",
  "gray-100": "#e4e7ed",
  "gray-200": "#bdc3cb",
  "gray-300": "#959da9",
  "gray-400": "#828b98",
  "gray-500": "#6c7683",
  "gray-600": "#5d6775",
  "gray-700": "#3f4854",
  "gray-800": "#28303a",
  "gray-850": "#1f252e",
  "gray-875": "#1a2028",
  "gray-900": "#11161e",
  "gray-950": "#080b11",

  "blue-50": "#e7f1fe",
  "blue-300": "#6aabf1",
  "blue-400": "#338ced",
  "blue-450": "#257de0",
  "blue-550": "#1b64be",
  "blue-950": "#1b2737",

  "green-50": "#e5f6e4",
  "green-300": "#53c556",
  "green-500": "#0aac23",
  "green-800": "#006c10",
  "green-950": "#1c2b1b",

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

/** The name of a palette entry, such as `"blue-550"`. */
export type PaletteName = keyof typeof palette;
