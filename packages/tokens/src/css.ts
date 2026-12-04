import {
  breakpoint,
  focusRing,
  font,
  layer,
  layout,
  motion,
  radius,
  type Space,
  space,
  target,
  text,
  weight,
} from "./scale.js";
import { COLOR_ROLES, type ColorRole, color, effects, type ThemeName } from "./themes.js";

const kebab = (name: string) =>
  name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`).replace(/\./gu, "-");

/** The custom property of a color role: `accent.fillHover` → `--color-accent-fill-hover`. */
export function colorProperty(role: ColorRole): string {
  return `--color-${kebab(role)}`;
}

/** A reference to a color role for CSS values and inline styles: `var(--color-…)`. */
export function colorVar(role: ColorRole): string {
  return `var(${colorProperty(role)})`;
}

const spaceProperty = (step: string) => `--space-${step.replace(".", "-")}`;

/** A reference to a spacing step: `0.5` → `var(--space-0-5)`. */
export function spaceVar(step: Space): string {
  return `var(${spaceProperty(step)})`;
}

const rem = (px: number) => (px === 0 ? "0" : `${px / 16}rem`);
const em = (px: number) => `${px / 16}em`;

type Declarations = readonly (readonly [string, string | number])[];

function themeDeclarations(theme: ThemeName): Declarations {
  const { shadowCard, shadowRaised, shadowOverlay, scrim } = effects[theme];
  return [
    ["color-scheme", theme],
    ...COLOR_ROLES.map((role) => [colorProperty(role), color(theme, role)] as const),
    ["--shadow-card", shadowCard],
    ["--shadow-raised", shadowRaised],
    ["--shadow-overlay", shadowOverlay],
    ["--scrim", scrim],
  ];
}

function scaleDeclarations(): Declarations {
  return [
    // Integer-like keys come first in an object, so "0.5" needs sorting into place.
    ...Object.entries(space)
      .sort(([, a], [, b]) => a - b)
      .map(([step, px]) => [spaceProperty(step), rem(px)] as const),
    ...Object.entries(radius).map(([name, px]) => [`--radius-${name}`, `${px}px`] as const),
    ["--font-sans", font.sans],
    ["--font-mono", font.mono],
    ...Object.entries(weight).map(([name, value]) => [`--weight-${name}`, value] as const),
    ...Object.entries(text).flatMap(([name, { size, line }]) => [
      [`--text-${name}-size`, rem(size)] as const,
      [`--text-${name}-line`, rem(line)] as const,
    ]),
    ...Object.entries(motion.duration).map(
      ([name, ms]) => [`--duration-${name}`, `${ms}ms`] as const,
    ),
    ...Object.entries(motion.easing).map(([name, curve]) => [`--ease-${name}`, curve] as const),
    ["--layout-max-content", rem(layout.maxContent)],
    ["--layout-gutter", rem(layout.gutter.base)],
    ["--target-min", rem(target.min)],
    ["--target-touch", rem(target.touch)],
    ["--focus-width", `${focusRing.width}px`],
    ["--focus-offset", `${focusRing.offset}px`],
    ...Object.entries(layer).map(([name, z]) => [`--layer-${name}`, z] as const),
  ];
}

function rule(selector: string, declarations: Declarations, indent = ""): string {
  const body = declarations.map(([name, value]) => `${indent}  ${name}: ${value};`).join("\n");
  return `${indent}${selector} {\n${body}\n${indent}}`;
}

function media(query: string, inner: string): string {
  return `@media ${query} {\n${inner}\n}`;
}

/**
 * The tokens as CSS custom properties on `:root`: light by default; dark when the system
 * asks for it, unless the page sets `data-theme="light"` on `<html>`; dark when the page
 * sets `data-theme="dark"`. Durations become 0 when the reader asks for reduced motion.
 */
export function toCss(): string {
  const gutters = (["sm", "md"] as const).map((name) =>
    media(
      `(min-width: ${em(breakpoint[name])})`,
      rule(":root", [["--layout-gutter", rem(layout.gutter[name])]], "  "),
    ),
  );
  const still = Object.keys(motion.duration).map((name) => [`--duration-${name}`, "0ms"] as const);
  return `${[
    "/* Generated from packages/tokens/src by `make tokens`. Do not edit. */",
    rule(":root", [...themeDeclarations("light"), ...scaleDeclarations()]),
    media(
      "(prefers-color-scheme: dark)",
      rule(':root:where(:not([data-theme="light"]))', themeDeclarations("dark"), "  "),
    ),
    rule(':root[data-theme="dark"]', themeDeclarations("dark")),
    ...gutters,
    media("(prefers-reduced-motion: reduce)", rule(":root", still, "  ")),
  ].join("\n\n")}\n`;
}
