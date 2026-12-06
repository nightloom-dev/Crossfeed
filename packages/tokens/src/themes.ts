import type { Hex } from "./color.js";
import { type PaletteName, palette } from "./palette.js";

/**
 * The tones of status: the four health levels from best to worst, plus `info` for
 * notices that carry no risk (a pending change, a congested network).
 */
export const TONES = ["good", "warning", "serious", "critical", "info"] as const;
export type Tone = (typeof TONES)[number];

/** The health levels in order of severity, each with its tone. */
export const HEALTH_TONES = {
  ok: "good",
  watch: "warning",
  danger: "serious",
  liquidating: "critical",
} as const satisfies Readonly<Record<string, Tone>>;
export type Health = keyof typeof HEALTH_TONES;

/**
 * Every color role, in the order the documentation lists them.
 *
 * - `bg.*`: backgrounds. On the light theme the page, its sections and what floats over
 *   them are the same white: hairlines separate them, not fills. `raised` is for dialogs,
 *   menus and popovers; `sunken` for what is locked or set apart; `hover` for the hovered
 *   row or quiet button.
 * - `ink.*`: text and icons that carry no status. `disabled` still clears 3:1, because
 *   a disabled action always says why it is unavailable.
 * - `border.subtle` separates (cards, dividers); `border.control` outlines what can be
 *   operated (inputs, checkboxes, secondary buttons) and clears 3:1.
 * - `accent.*`: the primary action, links, selection. `fill` is the ink of its theme (near
 *   black on light, near white on dark), and so are `fg`, the color of links and of what is
 *   chosen, and `tint`, a neutral ground: what can be operated is told by its shape and its
 *   underline, never by a color. `fillHover` and `fillPressed` are the blue: the primary
 *   action takes it under the pointer. `onFill` is text on any of the three fills.
 * - `status.<tone>.mark`: a data mark showing state, such as a meter's risky end. Never alone:
 *   a mark always sits next to the status icon and word, so it has no contrast
 *   requirement, but the marks must stay apart from each other (`requirements.ts`).
 * - `status.<tone>.fg`: the status icon, and text in the status color where a component
 *   needs it. Clears 4.5:1 on every background and on its own tint.
 * - `status.<tone>.tint`: the background of a banner or badge of that tone.
 * - `chart.*`: `subject` is what a chart is about (the portfolio with Ballast, money that
 *   earns, money on its way between the venues), `context` the rest; `reference` marks
 *   thresholds and "now"; `band` shades the autopilot's band.
 *
 * Blue means one thing: money in motion and what the autopilot does about it. It is the
 * color of `chart.subject`, of the `info` tone, of the focus ring and of the primary action
 * under the pointer, and of nothing else. "In order" (`status.good.*`) has no color: a
 * healthy account is drawn in ink and gray, and amber, orange and red appear only when
 * something needs attention.
 */
export const COLOR_ROLES = [
  "bg.page",
  "bg.surface",
  "bg.raised",
  "bg.sunken",
  "bg.hover",
  "ink.primary",
  "ink.secondary",
  "ink.disabled",
  "border.subtle",
  "border.control",
  "accent.fill",
  "accent.fillHover",
  "accent.fillPressed",
  "accent.onFill",
  "accent.fg",
  "accent.tint",
  "focus.ring",
  "status.good.mark",
  "status.good.fg",
  "status.good.tint",
  "status.warning.mark",
  "status.warning.fg",
  "status.warning.tint",
  "status.serious.mark",
  "status.serious.fg",
  "status.serious.tint",
  "status.critical.mark",
  "status.critical.fg",
  "status.critical.tint",
  "status.info.mark",
  "status.info.fg",
  "status.info.tint",
  "chart.subject",
  "chart.context",
  "chart.reference",
  "chart.grid",
  "chart.axis",
  "chart.band",
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

export type StatusPart = "mark" | "fg" | "tint";

/** The role of one part of a tone, such as `status.warning.tint`. */
export function statusRole(tone: Tone, part: StatusPart): ColorRole {
  return `status.${tone}.${part}`;
}

export const THEMES = ["light", "dark"] as const;
export type ThemeName = (typeof THEMES)[number];

/** A theme names a palette entry for every role, so no role can use an undocumented color. */
export type Theme = Readonly<Record<ColorRole, PaletteName>>;

const light: Theme = {
  "bg.page": "gray-0",
  "bg.surface": "gray-0",
  "bg.raised": "gray-0",
  "bg.sunken": "gray-50",
  "bg.hover": "gray-50",
  "ink.primary": "gray-950",
  "ink.secondary": "gray-600",
  "ink.disabled": "gray-400",
  "border.subtle": "gray-100",
  "border.control": "gray-500",
  "accent.fill": "gray-950",
  "accent.fillHover": "blue-600",
  "accent.fillPressed": "blue-700",
  "accent.onFill": "gray-0",
  "accent.fg": "gray-950",
  "accent.tint": "gray-50",
  "focus.ring": "blue-600",
  "status.good.mark": "gray-500",
  "status.good.fg": "gray-950",
  "status.good.tint": "gray-50",
  "status.warning.mark": "amber-400",
  "status.warning.fg": "amber-800",
  "status.warning.tint": "amber-50",
  "status.serious.mark": "orange-400",
  "status.serious.fg": "orange-800",
  "status.serious.tint": "orange-50",
  "status.critical.mark": "red-600",
  "status.critical.fg": "red-700",
  "status.critical.tint": "red-50",
  "status.info.mark": "blue-600",
  "status.info.fg": "blue-600",
  "status.info.tint": "blue-50",
  "chart.subject": "blue-600",
  "chart.context": "gray-400",
  "chart.reference": "gray-600",
  "chart.grid": "gray-100",
  "chart.axis": "gray-200",
  "chart.band": "blue-50",
};

/**
 * Dark is chosen, not inverted: the page is the light theme's ink, surfaces get lighter as
 * they rise, the primary button is light with dark text, and status marks stay the same
 * (status never follows the theme) while their foregrounds get lighter.
 */
const dark: Theme = {
  "bg.page": "gray-950",
  "bg.surface": "gray-900",
  "bg.raised": "gray-875",
  "bg.sunken": "gray-950",
  "bg.hover": "gray-850",
  "ink.primary": "gray-50",
  "ink.secondary": "gray-300",
  "ink.disabled": "gray-500",
  "border.subtle": "gray-800",
  "border.control": "gray-500",
  "accent.fill": "gray-50",
  "accent.fillHover": "blue-300",
  "accent.fillPressed": "blue-400",
  "accent.onFill": "gray-950",
  "accent.fg": "gray-50",
  "accent.tint": "gray-850",
  "focus.ring": "blue-300",
  "status.good.mark": "gray-500",
  "status.good.fg": "gray-50",
  "status.good.tint": "gray-850",
  "status.warning.mark": "amber-400",
  "status.warning.fg": "amber-400",
  "status.warning.tint": "amber-950",
  "status.serious.mark": "orange-400",
  "status.serious.fg": "orange-400",
  "status.serious.tint": "orange-950",
  "status.critical.mark": "red-600",
  "status.critical.fg": "red-300",
  "status.critical.tint": "red-950",
  "status.info.mark": "blue-400",
  "status.info.fg": "blue-300",
  "status.info.tint": "blue-950",
  "chart.subject": "blue-400",
  "chart.context": "gray-500",
  "chart.reference": "gray-300",
  "chart.grid": "gray-800",
  "chart.axis": "gray-700",
  "chart.band": "blue-950",
};

export const themes: Readonly<Record<ThemeName, Theme>> = { light, dark };

/** The color of a role in a theme. */
export function color(theme: ThemeName, role: ColorRole): Hex {
  return palette[themes[theme][role]];
}

/** Values that are not palette colors: shadows and the dialog scrim. */
export interface Effects {
  /** A card's edge. Cards are drawn with a hairline, so there is none. */
  readonly shadowCard: string;
  /** What lifts off the page a little: the chosen part of a segmented control, a menu. */
  readonly shadowRaised: string;
  /** Dialogs, sheets and popovers: under their own hairline, a soft drop. */
  readonly shadowOverlay: string;
  /** The layer behind a dialog. */
  readonly scrim: string;
}

export const effects: Readonly<Record<ThemeName, Effects>> = {
  light: {
    shadowCard: "none",
    shadowRaised: "0 1px 2px rgb(13 18 32 / 0.08)",
    shadowOverlay: "0 16px 40px -16px rgb(13 18 32 / 0.28)",
    scrim: "rgb(13 18 32 / 0.36)",
  },
  dark: {
    shadowCard: "none",
    shadowRaised: "0 1px 2px rgb(0 0 0 / 0.5)",
    shadowOverlay: "0 16px 40px -16px rgb(0 0 0 / 0.7)",
    scrim: "rgb(0 0 0 / 0.6)",
  },
};
