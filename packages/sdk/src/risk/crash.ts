/**
 * The crash test (`ballast-tech.md`, section 9): two accounts opened alike, one left to the
 * venues and one the autopilot protects, on one history of prices. Here the model plays
 * it, minute by minute. A recording from the fork is the same frames and events, filled
 * with what the chain did.
 */
import type { Settings } from "@ballast/math";
import { type Account, type Opening, open } from "./account.js";
import { FEB_2026_LEVELS } from "./feb2026.generated.js";
import {
  DEFAULT_SETTINGS,
  type Jlp,
  jlpBasket,
  OPENING,
  OPENING_PRICES,
  type PerAsset,
  type Prices,
  perAsset,
} from "./market.js";
import { type Rule, replay, type TimedEvent } from "./run.js";

/**
 * `feb2026`: 5 and 6 February 2026 as they were. `rally`: an invented rise of 25% in 12 hours
 * and the way back in 12 more, so that where it ends shows what each account kept, not where
 * prices happened to stop. It strays from the straight path as a price does, by the same
 * turns on every run.
 */
export type CrashScenario = "feb2026" | "rally";

const RALLY_MINUTES = 12 * 60;
const RALLY_TOP = 250_000;

/**
 * How the invented price strays from its straight path: broken lines through turns a fixed
 * time apart, each reaching so many millionths either way. A slow swell, quick turns on it,
 * and a tremble on those.
 */
const STRAY = [
  { every: 90, reach: 16_000 },
  { every: 12, reach: 7_000 },
  { every: 4, reach: 2_500 },
] as const;

/**
 * The same numbers in [-1, 1) on every run and in every engine: integers alone (mulberry32),
 * so the page and the tests play one scenario.
 */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 31 - 1;
  };
}

/**
 * The invented move, minute by minute. It strays most halfway up and halfway down, and not
 * at all at the start, the top and the end: the rise is a quarter and the price comes back to
 * where it began, exactly. The strays are too small to take it past either.
 */
function rallyLine(): readonly number[] {
  const total = 2 * RALLY_MINUTES;
  const next = sequence(2026);
  const lines = STRAY.map(({ every, reach }) => ({
    every,
    reach,
    turns: Array.from({ length: Math.ceil(total / every) + 2 }, next),
  }));
  return Array.from({ length: total + 1 }, (_, minute) => {
    // How far along its leg the price is: 0 at the start and the end, 1 at the top.
    const leg = Math.min(minute, total - minute) / RALLY_MINUTES;
    const stray = lines.reduce((sum, { every, reach, turns }) => {
      const at = minute / every;
      const from = Math.floor(at);
      const here = turns[from] ?? 0;
      return sum + reach * (here + ((turns[from + 1] ?? 0) - here) * (at - from));
    }, 0);
    return 1_000_000 + Math.round(RALLY_TOP * leg + 4 * leg * (1 - leg) * stray);
  });
}

/** A scenario's prices: each asset's level at each minute, in millionths of its opening price. */
export function crashLevels(scenario: CrashScenario): PerAsset<readonly number[]> {
  if (scenario === "feb2026") {
    return FEB_2026_LEVELS;
  }
  const line = rallyLine();
  return perAsset(() => line);
}

/** Both accounts at one minute. */
export interface CrashFrame {
  readonly minute: number;
  readonly prices: Prices;
  /** The account left to the venues: no autopilot. */
  readonly plain: Account;
  /** The account the autopilot protects. */
  readonly guarded: Account;
}

/** Something that happened to one of the two accounts. */
export interface CrashEvent extends TimedEvent {
  readonly account: "plain" | "guarded";
}

export interface CrashTest {
  readonly scenario: CrashScenario;
  /** When minute 0 was, in Unix seconds; `null` for an invented move. */
  readonly start: number | null;
  readonly jlp: Jlp;
  /** The guarded account's settings; the plain one has the same with the autopilot off. */
  readonly settings: Settings;
  /** One frame per minute, from minute 0. */
  readonly frames: readonly CrashFrame[];
  /** In order of time. */
  readonly events: readonly CrashEvent[];
}

/** Plays `scenario` on two accounts opened as `opening` says, at the model's opening prices. */
export function crashTest(
  scenario: CrashScenario,
  rule: Rule,
  opening: Opening = OPENING,
  settings: Settings = DEFAULT_SETTINGS,
): CrashTest {
  const levels = crashLevels(scenario);
  const minutes = levels.sol.length - 1;
  const at = (minute: number): Prices =>
    perAsset((asset) => (OPENING_PRICES[asset] * BigInt(levels[asset][minute] ?? 0)) / 1_000_000n);
  const jlp = jlpBasket(OPENING_PRICES);
  const opened = open(opening, jlp, OPENING_PRICES);
  const play = (account: CrashEvent["account"], mode: Settings["mode"]) => {
    const seen: Account[] = [];
    const { events } = replay(
      opened,
      jlp,
      at,
      minutes,
      rule,
      { ...settings, mode },
      {
        observe: (_, now) => seen.push(now),
      },
    );
    return { seen, events: events.map((event): CrashEvent => ({ ...event, account })) };
  };
  const plain = play("plain", "off");
  const guarded = play("guarded", settings.mode);
  return {
    scenario,
    start: scenario === "feb2026" ? Date.UTC(2026, 1, 5) / 1_000 : null,
    jlp,
    settings,
    frames: plain.seen.map((account, minute) => ({
      minute,
      prices: at(minute),
      plain: account,
      guarded: guarded.seen[minute] ?? opened,
    })),
    // A stable sort: within a minute, the plain account's events come first.
    events: [...plain.events, ...guarded.events].sort((a, b) => a.minute - b.minute),
  };
}
