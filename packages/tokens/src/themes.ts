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
 * - `bg.*`: backgrounds. `raised` is for dialogs, menus and popovers; `sunken` for
 *   inputs and table headers; `hover` for the hovered row or quiet button.
 * - `ink.*`: text and icons that carry no status. `disabled` still clears 3:1, because
 *   a disabled action always says why it is unavailable.
 * - `border.subtle` separates (cards, dividers); `border.control` outlines what can be
 *   operated (inputs, checkboxes, secondary buttons) and clears 3:1.
 * - `accent.*`: the primary action, links, selection. `fill` is the strongest neutral of
 *   its theme (near black on light, near white on dark), so the one primary action of a
 *   screen stands out by contrast and color stays free for links, data and status;
 *   `onFill` is text on `fill`; `fg` and `tint` are the blue of links and selection.
 * - `status.<tone>.mark`: a data mark showing state, such as a meter fill. Never alone:
 *   a mark always sits next to the status icon and word, so it has no contrast
 *   requirement, but the marks must stay apart from each other (`requirements.ts`).
 * - `status.<tone>.fg`: the status icon, and text in the status color where a component
 *   needs it. Clears 4.5:1 on every background and on its own tint.
 * - `status.<tone>.tint`: the background of a banner or badge of that tone.
 * - `chart.*`: `subject` is what a chart is about (the portfolio with Ballast, money that
 *   earns), `context` the rest; `reference` marks thresholds and "now"; `band` shades
 *   the autopilot's band.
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
  "bg.page": "gray-25",
  "bg.surface": "gray-0",
  "bg.raised": "gray-0",
  "bg.sunken": "gray-50",
  "bg.hover": "gray-50",
  "ink.primary": "gray-900",
  "ink.secondary": "gray-600",
  "ink.disabled": "gray-400",
  "border.subtle": "gray-100",
  "border.control": "gray-400",
  "accent.fill": "gray-900",
  "accent.fillHover": "gray-800",
  "accent.fillPressed": "gray-700",
  "accent.onFill": "gray-0",
  "accent.fg": "blue-550",
  "accent.tint": "blue-50",
  "focus.ring": "blue-550",
  "status.good.mark": "green-500",
  "status.good.fg": "green-800",
  "status.good.tint": "green-50",
  "status.warning.mark": "amber-400",
  "status.warning.fg": "amber-800",
  "status.warning.tint": "amber-50",
  "status.serious.mark": "orange-400",
  "status.serious.fg": "orange-800",
  "status.serious.tint": "orange-50",
  "status.critical.mark": "red-600",
  "status.critical.fg": "red-700",
  "status.critical.tint": "red-50",
  "status.info.mark": "blue-450",
  "status.info.fg": "blue-550",
  "status.info.tint": "blue-50",
  "chart.subject": "blue-450",
  "chart.context": "gray-400",
  "chart.reference": "gray-600",
  "chart.grid": "gray-100",
  "chart.axis": "gray-200",
  "chart.band": "blue-50",
};

/**
 * Dark is chosen, not inverted: surfaces get lighter as they rise, the primary button
 * is light with dark text, and status marks stay the same (status never follows
 * the theme) while their foregrounds get lighter.
 */
const dark: Theme = {
  "bg.page": "gray-950",
  "bg.surface": "gray-900",
  "bg.raised": "gray-875",
  "bg.sunken": "gray-950",
  "bg.hover": "gray-850",
  "ink.primary": "gray-75",
  "ink.secondary": "gray-300",
  "ink.disabled": "gray-500",
  "border.subtle": "gray-800",
  "border.control": "gray-500",
  "accent.fill": "gray-75",
  "accent.fillHover": "gray-0",
  "accent.fillPressed": "gray-200",
  "accent.onFill": "gray-950",
  "accent.fg": "blue-300",
  "accent.tint": "blue-950",
  "focus.ring": "blue-300",
  "status.good.mark": "green-500",
  "status.good.fg": "green-300",
  "status.good.tint": "green-950",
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
  /** A card's edge: a soft drop on light, a lit upper edge on dark. */
  readonly shadowCard: string;
  /** Cards that lift off the page: menus, popovers. */
  readonly shadowRaised: string;
  /** Dialogs and sheets. */
  readonly shadowOverlay: string;
  /** The layer behind a dialog. */
  readonly scrim: string;
}

export const effects: Readonly<Record<ThemeName, Effects>> = {
  light: {
    shadowCard: "0 1px 2px rgb(8 11 17 / 0.04), 0 1px 1px rgb(8 11 17 / 0.03)",
    shadowRaised: "0 1px 2px rgb(0 0 0 / 0.06), 0 2px 8px rgb(0 0 0 / 0.06)",
    shadowOverlay: "0 8px 32px rgb(0 0 0 / 0.16)",
    scrim: "rgb(11 11 11 / 0.4)",
  },
  dark: {
    shadowCard: "inset 0 1px 0 rgb(255 255 255 / 0.04)",
    shadowRaised: "0 1px 2px rgb(0 0 0 / 0.5)",
    shadowOverlay: "0 8px 32px rgb(0 0 0 / 0.6)",
    scrim: "rgb(0 0 0 / 0.6)",
  },
};
