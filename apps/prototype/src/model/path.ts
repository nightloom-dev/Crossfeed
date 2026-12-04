/**
 * Price paths for the scenarios: where crypto goes, minute by minute, from the day the
 * account opened until now.
 *
 * A path is a list of segments, each a straight line from the previous level to the
 * next with seeded noise around it (a Brownian bridge), so the scenario hits exactly
 * the moves it is written for and still looks like a market. Only integer and
 * floating-point arithmetic is used, no transcendental functions, so the same seed gives
 * the same path on every engine.
 */

/** One stretch of a path. */
export interface Segment {
  /** How long it lasts, in minutes. */
  readonly minutes: number;
  /** The price level it ends at, in millionths of the opening price: 1 050 000 is +5%. */
  readonly to: number;
  /** How much the price wanders around the line, in millionths per √minute. */
  readonly noise: number;
}

/** The opening price level: one million millionths. */
export const OPENING_LEVEL = 1_000_000;

/**
 * Price levels for every minute: element 0 is the opening, element `n` the level after
 * `n` minutes, in millionths of the opening price. Each segment ends exactly at its
 * level.
 */
export function pricePath(seed: number, segments: readonly Segment[]): readonly number[] {
  const random = mulberry32(seed);
  const levels = [OPENING_LEVEL];
  let start = OPENING_LEVEL;
  for (const segment of segments) {
    if (!Number.isSafeInteger(segment.minutes) || segment.minutes <= 0) {
      throw new RangeError(
        `a segment lasts a positive whole number of minutes, got ${segment.minutes}`,
      );
    }
    const walk = [0];
    for (let minute = 1; minute <= segment.minutes; minute += 1) {
      walk.push((walk[minute - 1] ?? 0) + normal(random) * segment.noise);
    }
    const end = walk[segment.minutes] ?? 0;
    for (let minute = 1; minute <= segment.minutes; minute += 1) {
      const progress = minute / segment.minutes;
      const line = start + (segment.to - start) * progress;
      const level = Math.round(line + (walk[minute] ?? 0) - end * progress);
      if (level <= 0) {
        throw new RangeError("a price path went to zero: lower the noise");
      }
      levels.push(level);
    }
    start = segment.to;
  }
  return levels;
}

/** A seeded generator of uniform numbers in [0, 1): mulberry32. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** An approximately standard normal number: the sum of twelve uniforms, less six. */
function normal(random: () => number): number {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += random();
  }
  return sum - 6;
}
