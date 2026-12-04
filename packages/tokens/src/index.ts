/**
 * Ballast design tokens: one palette, color roles for the light and dark themes with the
 * contrast and distinctness they must keep, and the scales for spacing, type and motion.
 *
 * Interfaces use roles, never palette entries or hex values:
 *
 * ```ts
 * import "@ballast/tokens/tokens.css";
 * import { colorVar } from "@ballast/tokens";
 * const style = { color: colorVar("ink.secondary") };
 * ```
 */
export {
  contrastRatio,
  type Deficiency,
  deltaE,
  type Hex,
  isHex,
  type Oklab,
  oklab,
  oklch,
  parseHex,
  type Rgb,
  relativeLuminance,
  simulate,
  toLinear,
} from "./color.js";
export { colorProperty, colorVar, spaceVar, toCss } from "./css.js";
export { type PaletteName, palette } from "./palette.js";
export {
  CONTRAST_MINIMUM,
  CONTRAST_RULES,
  type ContrastKind,
  type ContrastResult,
  type ContrastRule,
  contrastResults,
  DISTINCT_MINIMUM,
  DISTINCT_SETS,
  type DistinctResult,
  type DistinctSet,
  distinctResults,
  GATED_DEFICIENCIES,
} from "./requirements.js";
export {
  type Breakpoint,
  breakpoint,
  focusRing,
  font,
  layer,
  layout,
  motion,
  radius,
  type Space,
  space,
  type TextStep,
  type TextStyle,
  target,
  text,
  weight,
} from "./scale.js";
export {
  COLOR_ROLES,
  type ColorRole,
  color,
  type Effects,
  effects,
  HEALTH_TONES,
  type Health,
  type StatusPart,
  statusRole,
  THEMES,
  type Theme,
  type ThemeName,
  TONES,
  type Tone,
  themes,
} from "./themes.js";
