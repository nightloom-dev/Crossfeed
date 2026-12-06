/**
 * Everything but color: spacing, shape, type, motion, layout. Lengths are CSS pixels at
 * the default font size; the CSS states them in rem, so they follow the reader's font
 * size setting (WCAG 1.4.4).
 */

/** Spacing on a 4 px grid: step `n` is `n × 4` px. Step 0.5 is the 2 px gap between marks. */
export const space = {
  "0": 0,
  "0.5": 2,
  "1": 4,
  "2": 8,
  "3": 12,
  "4": 16,
  "5": 20,
  "6": 24,
  "8": 32,
  "10": 40,
  "12": 48,
  "16": 64,
} as const satisfies Readonly<Record<string, number>>;
export type Space = keyof typeof space;

/**
 * Corner radii in px. Two shapes carry the interface: what holds content (a section, a
 * dialog, a notice) is drawn with straight lines and square corners, `none`; what is
 * operated (a button, a segment, a round mark) is a capsule, `full`. `sm` only softens the
 * focus ring around a heading and the small marks of a legend.
 */
export const radius = {
  none: 0,
  sm: 2,
  full: 9999,
} as const satisfies Readonly<Record<string, number>>;

/**
 * One sans everywhere, the hero figure included: Geologica, a variable face with Latin and
 * Cyrillic whose light weights stay even at large sizes, served by the app itself
 * (`@ballast/ui/fonts.css`); the system sans until it loads, and where it is not served.
 * Monospace, Martian Mono, for what is read character by character (addresses, signatures,
 * codes) and for the small labels over figures.
 */
export const font = {
  sans: '"Geologica Variable", system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif',
  mono: '"Martian Mono Variable", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
} as const;

/**
 * Weight falls as size grows, so a line of type stays as thin as the lines of a chart:
 * `thin` for the figures a screen leads with, `light` for running text and the large
 * headings, `regular` for small text, for what is operated and for the headings of
 * sections, `medium` for a total and for the few words a sentence leans on.
 */
export const weight = { thin: 200, light: 300, regular: 400, medium: 500 } as const;

/** One step of the type scale: size and line height in px. */
export interface TextStyle {
  readonly size: number;
  readonly line: number;
}

/**
 * The type scale. `hero` is the one number a screen leads with (headroom on the account
 * screen); `caption` is the smallest text anywhere and is reserved for chart ticks and
 * timestamps. Figures are proportional by default; tables and columns of numbers set
 * `font-variant-numeric: tabular-nums`.
 */
export const text = {
  caption: { size: 12, line: 16 },
  small: { size: 14, line: 20 },
  body: { size: 16, line: 24 },
  title: { size: 20, line: 28 },
  heading: { size: 24, line: 32 },
  display: { size: 32, line: 40 },
  hero: { size: 72, line: 84 },
} as const satisfies Readonly<Record<string, TextStyle>>;
export type TextStep = keyof typeof text;

/**
 * Motion. Durations in ms; with `prefers-reduced-motion: reduce` they all become 0, and
 * components replace movement (a spinning indicator, a sliding panel) with a static
 * state.
 */
export const motion = {
  duration: { fast: 120, base: 200, slow: 320 },
  easing: {
    standard: "cubic-bezier(0.2, 0, 0, 1)",
    enter: "cubic-bezier(0, 0, 0, 1)",
    exit: "cubic-bezier(0.3, 0, 1, 1)",
  },
} as const;

/**
 * Layout widths in px. Ballast is designed at 360 px (a small phone) and must reflow down
 * to 320 px without horizontal scrolling (WCAG 1.4.10). Breakpoints are minimum widths;
 * media queries state them in em, so they follow the reader's font size.
 */
export const breakpoint = { sm: 600, md: 960, lg: 1280 } as const;
export type Breakpoint = keyof typeof breakpoint;

interface Layout {
  readonly minWidth: number;
  readonly designWidth: number;
  /** The widest the content column grows. */
  readonly maxContent: number;
  /** Space between the screen edge and content: `base` below `sm`, then per breakpoint. */
  readonly gutter: Readonly<{ base: number } & Partial<Record<Breakpoint, number>>>;
}

export const layout = {
  minWidth: 320,
  designWidth: 360,
  maxContent: 1200,
  gutter: { base: 16, sm: 24, md: 32 },
} as const satisfies Layout;

/**
 * Hit areas in px. `min` is the WCAG 2.2 floor (2.5.8); `touch` is what primary actions
 * get on a phone.
 */
export const target = { min: 24, touch: 44 } as const;

/** The focus ring: a solid outline of `focus.ring` color, outside the element. */
export const focusRing = { width: 2, offset: 2 } as const;

/** Stacking order of what floats over the page. */
export const layer = { sticky: 10, overlay: 20, tooltip: 30 } as const;
