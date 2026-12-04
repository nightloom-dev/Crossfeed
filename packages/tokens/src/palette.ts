import type { Hex } from "./color.js";

/**
 * Every color Ballast uses. Interfaces never use a color directly: they use roles
 * (`themes.ts`), and each role names one of these entries, so no hex value appears
 * anywhere else.
 *
 * Steps are named so that a higher number is darker within a ramp; a test checks it.
 * Where the values come from:
 *
 * - Grays and the blue ramp: the reference palette of the data-visualization method the
 *   charts follow.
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
  "gray-25": "#f9f9f9",
  "gray-50": "#f2f2f2",
  "gray-75": "#efefef",
  "gray-100": "#e7e7e7",
  "gray-200": "#c2c2c2",
  "gray-300": "#9c9c9c",
  "gray-400": "#8a8a8a",
  "gray-500": "#757575",
  "gray-600": "#666666",
  "gray-700": "#474747",
  "gray-800": "#303030",
  "gray-850": "#262626",
  "gray-875": "#222222",
  "gray-900": "#191919",
  "gray-950": "#0b0b0b",

  "blue-50": "#e7f1fe",
  "blue-150": "#b6d5f8",
  "blue-200": "#9dc8f7",
  "blue-250": "#84b9f3",
  "blue-300": "#6aabf1",
  "blue-400": "#338ced",
  "blue-450": "#257de0",
  "blue-550": "#1b64be",
  "blue-600": "#1757ac",
  "blue-650": "#0f4a96",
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
