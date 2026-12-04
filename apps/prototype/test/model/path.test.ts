import { describe, expect, it } from "vitest";
import { mulberry32, OPENING_LEVEL, pricePath, type Segment } from "../../src/model/path.js";

const SEGMENTS: readonly Segment[] = [
  { minutes: 600, to: 950_000, noise: 200 },
  { minutes: 300, to: 1_100_000, noise: 300 },
  { minutes: 1, to: 1_050_000, noise: 0 },
];

describe("price paths", () => {
  it("start at the opening and end each segment exactly at its level", () => {
    const path = pricePath(7, SEGMENTS);
    expect(path).toHaveLength(902);
    expect(path[0]).toBe(OPENING_LEVEL);
    expect(path[600]).toBe(950_000);
    expect(path[900]).toBe(1_100_000);
    expect(path[901]).toBe(1_050_000);
  });

  it("wander around the line by the noise asked for", () => {
    const path = pricePath(7, [{ minutes: 10_000, to: OPENING_LEVEL, noise: 100 }]);
    const furthest = Math.max(...path.map((level) => Math.abs(level - OPENING_LEVEL)));
    // A bridge over 10 000 minutes at 100 per √minute strays about 100 × √10 000 / 2.
    expect(furthest).toBeGreaterThan(1_000);
    expect(furthest).toBeLessThan(20_000);
    expect(pricePath(7, [{ minutes: 100, to: 1_010_000, noise: 0 }])[50]).toBe(1_005_000);
  });

  it("are the same for the same seed and differ for another", () => {
    expect(pricePath(7, SEGMENTS)).toEqual(pricePath(7, SEGMENTS));
    expect(pricePath(8, SEGMENTS)).not.toEqual(pricePath(7, SEGMENTS));
  });

  it("refuse segments without whole minutes, and prices at zero", () => {
    expect(() => pricePath(1, [{ minutes: 0, to: OPENING_LEVEL, noise: 1 }])).toThrow(RangeError);
    expect(() => pricePath(1, [{ minutes: 1.5, to: OPENING_LEVEL, noise: 1 }])).toThrow(RangeError);
    expect(() => pricePath(1, [{ minutes: 10, to: 0, noise: 0 }])).toThrow(RangeError);
  });
});

it("draws uniform numbers in [0, 1), reproducibly", () => {
  const random = mulberry32(42);
  const draws = Array.from({ length: 10_000 }, random);
  expect(Math.min(...draws)).toBeGreaterThanOrEqual(0);
  expect(Math.max(...draws)).toBeLessThan(1);
  const mean = draws.reduce((sum, draw) => sum + draw, 0) / draws.length;
  expect(mean).toBeCloseTo(0.5, 1);
  expect(mulberry32(42)()).toBe(draws[0]);
});
