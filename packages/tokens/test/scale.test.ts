import { describe, expect, it } from "vitest";
import {
  breakpoint,
  focusRing,
  layer,
  layout,
  motion,
  type Space,
  space,
  type TextStep,
  target,
  text,
} from "../src/index.js";

const ascending = (values: readonly number[]) =>
  values.every((v, i) => i === 0 || v > (values[i - 1] ?? v));

describe("spacing", () => {
  it("sits on the 4 px grid: step n is n × 4 px", () => {
    for (const [step, px] of Object.entries(space) as [Space, number][]) {
      expect(px, step).toBe(Number(step) * 4);
    }
  });
});

describe("type", () => {
  const steps = Object.entries(text) as [TextStep, { size: number; line: number }][];

  it("grows step by step from caption to hero", () => {
    expect(ascending(steps.map(([, style]) => style.size))).toBe(true);
    expect(ascending(steps.map(([, style]) => style.line))).toBe(true);
  });

  it("keeps body text at 16 px and nothing below 12 px", () => {
    expect(text.body.size).toBe(16);
    for (const [name, { size }] of steps) {
      expect(size, name).toBeGreaterThanOrEqual(12);
    }
  });

  it("puts line heights on the 4 px grid, with room for Cyrillic accents", () => {
    for (const [name, { size, line }] of steps) {
      expect(line % 4, name).toBe(0);
      expect(line / size, name).toBeGreaterThanOrEqual(1.15);
    }
    expect(text.body.line / text.body.size).toBe(1.5);
  });

  it("leads each screen with a hero figure of at least 48 px", () => {
    expect(text.hero.size).toBeGreaterThanOrEqual(48);
  });
});

describe("interaction", () => {
  it("gives targets at least the WCAG 2.2 minimum, and phones more", () => {
    expect(target.min).toBeGreaterThanOrEqual(24);
    expect(target.touch).toBeGreaterThanOrEqual(44);
  });

  it("draws a focus ring at least 2 px wide, off the element", () => {
    expect(focusRing.width).toBeGreaterThanOrEqual(2);
    expect(focusRing.offset).toBeGreaterThan(0);
  });

  it("keeps motion short, so it never holds a reader up", () => {
    const durations = Object.values(motion.duration);
    expect(ascending(durations)).toBe(true);
    for (const ms of durations) {
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(400);
    }
  });

  it("stacks floating layers in a fixed order", () => {
    expect(ascending([layer.sticky, layer.overlay, layer.tooltip])).toBe(true);
  });
});

describe("layout", () => {
  it("reflows down to 320 px, as WCAG 1.4.10 asks", () => {
    expect(layout.minWidth).toBe(320);
    expect(layout.designWidth).toBeGreaterThanOrEqual(layout.minWidth);
  });

  it("orders breakpoints above the design width and below the widest content", () => {
    const widths = [layout.designWidth, breakpoint.sm, breakpoint.md, breakpoint.lg];
    expect(ascending(widths)).toBe(true);
    expect(layout.maxContent).toBeLessThan(breakpoint.lg);
  });

  it("widens the gutter with the screen and keeps content at least 288 px wide", () => {
    const { base, sm, md } = layout.gutter;
    expect(ascending([base, sm, md])).toBe(true);
    expect(layout.minWidth - 2 * base).toBeGreaterThanOrEqual(288);
  });
});
