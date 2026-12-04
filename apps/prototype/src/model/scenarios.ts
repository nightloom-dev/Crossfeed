/**
 * The market situations the prototype shows. Each is a price path from the day the
 * account opened until now; the decision rule acts along it, so the history, the
 * venues and the headroom all follow from the path.
 *
 * Paths are written for what each scenario has to show: a quiet fortnight with one
 * action yesterday, a rally, a crash, the autopilot reducing positions, and the modes
 * in which it does not act.
 */
import type { Mode } from "@ballast/math";
import type { ScenarioId } from "./data.js";
import type { Segment } from "./path.js";

/** Minutes in an hour and in a day. */
export const HOUR = 60;
export const DAY = 24 * HOUR;

/** How a scenario is generated. */
export interface ScenarioDefinition {
  readonly id: ScenarioId;
  readonly mode: Mode;
  /** Seeds the path's noise and the made-up addresses and signatures. */
  readonly seed: number;
  /** The path from the opening, which ends now; empty for an account without a strategy. */
  readonly path: readonly Segment[];
  /**
   * End at the first minute the autopilot must reduce positions, before its transaction
   * lands: the account as a screen shows it while the autopilot is acting.
   */
  readonly untilDanger?: boolean;
  /** The crash line's move starts where this segment starts. */
  readonly headlineFrom?: number;
  /** The action, counted from the newest, that a third-party bot triggered. */
  readonly otherBot?: number;
}

/** A segment of `minutes` ending `percent` away from the opening price. */
function segment(minutes: number, percent: number, noise: number): Segment {
  return { minutes, to: Math.round(1_000_000 + percent * 10_000), noise };
}

/** Noise of a quiet market and of a moving one, in millionths per √minute. */
const QUIET = 110;
const MOVING = 260;

export const SCENARIOS: readonly ScenarioDefinition[] = [
  {
    // A fortnight of small moves. A dip lets excess margin return to Kamino, the
    // recovery and yesterday's rise take margin back to Phoenix. The default scenario
    // and the one the usability test starts from.
    id: "calm",
    mode: "protect",
    seed: 11,
    path: [
      segment(5 * DAY, -1.5, QUIET),
      segment(2 * DAY + 12 * HOUR, -9.5, MOVING),
      segment(3 * DAY, -3, MOVING),
      segment(2 * DAY + 10 * HOUR, -1.5, QUIET),
      // A quick rise that ends a day ago: the top-up lands "yesterday" at any hour
      // a usability session is likely to run.
      segment(2 * HOUR, 2, MOVING),
      segment(1 * DAY, 1.2, QUIET),
    ],
    otherBot: 1,
  },
  {
    // Crypto rises 30% in three days: the autopilot keeps topping up Phoenix's margin
    // from Kamino, and the headroom up shrinks.
    id: "rally",
    mode: "protect",
    seed: 23,
    path: [
      segment(11 * DAY, 1, QUIET),
      segment(1 * DAY, 12, MOVING),
      segment(1 * DAY, 19, MOVING),
      segment(1 * DAY, 30, MOVING),
    ],
    headlineFrom: 1,
  },
  {
    // Crypto falls 25% in two days: the hedge's profit repays Kamino's debt.
    id: "crash",
    mode: "protect",
    seed: 37,
    path: [
      segment(12 * DAY, 0.5, QUIET),
      segment(1 * DAY, -12, MOVING),
      segment(1 * DAY, -25, MOVING),
    ],
    headlineFrom: 1,
  },
  {
    // A steep rally today: Kamino can't lend more, and the autopilot is closing part of
    // the hedge right now.
    id: "acting",
    mode: "protect",
    seed: 41,
    path: [segment(13 * DAY, 0.8, QUIET), segment(12 * HOUR, 75, MOVING)],
    untilDanger: true,
    headlineFrom: 1,
  },
  {
    // The autopilot only warns: yesterday's rise took Phoenix's margin below the
    // minimum, and it suggests a top-up.
    id: "warnOnly",
    mode: "warnOnly",
    seed: 53,
    path: [segment(13 * DAY, 0.5, QUIET), segment(1 * DAY, 6.5, MOVING)],
  },
  {
    // The autopilot is off: the headroom is each venue's own.
    id: "off",
    mode: "off",
    seed: 61,
    path: [segment(14 * DAY, 2, QUIET)],
  },
  {
    // A connected wallet without a strategy yet.
    id: "empty",
    mode: "protect",
    seed: 71,
    path: [],
  },
];
