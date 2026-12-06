import { describe, expect, it } from "vitest";
import { buildField, type Field, POLES, STEP, swing, swingFrom } from "../src/flowField.js";

const WIDTH = 1200;
const HEIGHT = 352;
/** How close to a venue a line that carries money starts and ends, in pixels. */
const REACH = 17;

/** How many of a field's lines carry money. */
const carrying = (field: Field): number => field.carries.reduce((sum, mark) => sum + mark, 0);

/** How far a point of a field is from a venue, in pixels. */
function distance(field: Field, point: number, venue: keyof typeof POLES): number {
  const x = field.points[point * 2] ?? Number.NaN;
  const y = field.points[point * 2 + 1] ?? Number.NaN;
  return Math.hypot(x - POLES[venue].x * WIDTH, y - POLES[venue].y * HEIGHT);
}

/** Where each line that crosses `x` does so, top to bottom: a line's height there, in pixels. */
function crossings(field: Field, x: number): number[] {
  const heights: number[] = [];
  for (let line = 0; line < field.lines; line++) {
    const end = field.starts[line + 1] ?? 0;
    for (let point = (field.starts[line] ?? 0) + 1; point < end; point++) {
      const before = field.points[point * 2 - 2] ?? 0;
      const after = field.points[point * 2] ?? 0;
      if (before <= x && after > x) {
        const share = (x - before) / (after - before);
        const from = field.points[point * 2 - 1] ?? 0;
        heights.push(from + ((field.points[point * 2 + 1] ?? 0) - from) * share);
        break;
      }
    }
  }
  return heights.sort((a, b) => a - b);
}

describe("the field of streamlines", () => {
  it("draws the same lines for the same move", () => {
    expect(buildField(WIDTH, HEIGHT, 0.5)).toEqual(buildField(WIDTH, HEIGHT, 0.5));
  });

  it("packs its lines one after another, each point a step from the last", () => {
    const field = buildField(WIDTH, HEIGHT, -0.4);
    expect(field.starts).toHaveLength(field.lines + 1);
    expect(field.carries).toHaveLength(field.lines);
    expect(field.weight).toHaveLength(field.lines);
    expect(field.starts.at(-1)).toBe(field.points.length / 2);
    for (let line = 0; line < field.lines; line++) {
      const first = field.starts[line] ?? 0;
      const end = field.starts[line + 1] ?? 0;
      expect(end - first).toBeGreaterThanOrEqual(5);
      for (let point = first + 1; point < end; point++) {
        const step = Math.hypot(
          (field.points[point * 2] ?? 0) - (field.points[point * 2 - 2] ?? 0),
          (field.points[point * 2 + 1] ?? 0) - (field.points[point * 2 - 1] ?? 0),
        );
        expect(step).toBeCloseTo(STEP, 3);
      }
    }
  });

  it("carries nothing while prices stand still, and keeps its lines evenly spaced", () => {
    const field = buildField(WIDTH, HEIGHT, 0);
    expect(field.short).toBeNull();
    expect(carrying(field)).toBe(0);
    // No bundles and no bare places: across the stage a line stays near a gap from the next.
    for (const x of [0, WIDTH / 2, WIDTH]) {
      const heights = crossings(field, x).filter((y) => y >= 0 && y <= HEIGHT);
      expect(heights.length).toBeGreaterThan(40);
      for (const [index, y] of heights.entries()) {
        const gap = y - (heights[index - 1] ?? Number.NaN);
        if (index > 0) {
          expect(gap).toBeGreaterThan(4);
          expect(gap).toBeLessThan(10);
        }
      }
    }
  });

  it.each([
    ["a fall", -0.6, "phoenix", "kamino"],
    ["a rise", 0.6, "kamino", "phoenix"],
  ] as const)(
    "on %s carries money from the venue with room to the one that runs short",
    (_name, stress, from, short) => {
      const field = buildField(WIDTH, HEIGHT, stress);
      expect(field.short).toBe(short);
      expect(carrying(field)).toBeGreaterThan(20);
      for (let line = 0; line < field.lines; line++) {
        if (field.carries[line] === 1) {
          // From under one venue's mark to a step short of the other's.
          expect(distance(field, field.starts[line] ?? 0, from)).toBeCloseTo(REACH, 3);
          expect(distance(field, (field.starts[line + 1] ?? 0) - 1, short)).toBeLessThan(
            REACH + STEP,
          );
        }
      }
    },
  );

  it("draws only the lines that carry money in the blue's own way, the newest by degrees", () => {
    const field = buildField(WIDTH, HEIGHT, 0.5);
    const shares = [...field.weight].filter((_share, line) => field.carries[line] === 1);
    expect(Math.min(...shares)).toBeGreaterThan(0);
    expect(Math.max(...shares)).toBe(1);
    // Every gray line that crosses the stage is drawn in full.
    expect([...field.weight].slice(0, 20).every((share) => share === 1)).toBe(true);
  });

  it("carries money on more lines the larger the move", () => {
    const lines = (stress: number) => carrying(buildField(WIDTH, HEIGHT, stress));
    expect(lines(0.3)).toBeGreaterThan(lines(0.05));
    expect(lines(1)).toBeGreaterThan(lines(0.3));
  });

  it("keeps the oval inside a low stage at the largest move", () => {
    const field = buildField(WIDTH, HEIGHT, 1);
    for (let line = 0; line < field.lines; line++) {
      if (field.carries[line] === 1) {
        for (let point = field.starts[line] ?? 0; point < (field.starts[line + 1] ?? 0); point++) {
          const y = field.points[point * 2 + 1] ?? Number.NaN;
          expect(y).toBeGreaterThan(HEIGHT * 0.12);
          expect(y).toBeLessThan(HEIGHT * 0.88);
        }
      }
    }
  });
});

describe("the price moving by itself", () => {
  it("starts at the end of a fall and rests there", () => {
    expect(swing(0)).toBe(-1);
    expect(swing(3)).toBe(-1);
  });

  it("goes to the end of a rise and back, resting at each end", () => {
    // A rest of 3.5 s and a crossing of 7.5 s, twice over.
    expect(swing(3.5 + 3.75)).toBeCloseTo(0, 6);
    expect(swing(11)).toBeCloseTo(1, 6);
    expect(swing(14)).toBe(1);
    expect(swing(14.5 + 3.75)).toBeCloseTo(0, 6);
    expect(swing(22)).toBeCloseTo(-1, 6);
    expect(swing(22 + 5)).toBeCloseTo(swing(5), 6);
  });

  it("takes up a price a visitor has left, on its way up", () => {
    for (const value of [-0.99, -0.5, 0, 0.3, 0.99]) {
      const from = swingFrom(value);
      expect(swing(from)).toBeCloseTo(value, 6);
      expect(swing(from + 0.1)).toBeGreaterThan(value);
    }
    // Past an end, from that end's rest.
    expect(swing(swingFrom(-1.6))).toBe(-1);
    expect(swing(swingFrom(1.6))).toBeCloseTo(1, 6);
    expect(swing(swingFrom(1.6) + 3)).toBe(1);
  });

  it("never jumps", () => {
    for (let seconds = 0; seconds < 44; seconds += 1 / 60) {
      expect(Math.abs(swing(seconds + 1 / 60) - swing(seconds))).toBeLessThan(0.008);
    }
  });
});
