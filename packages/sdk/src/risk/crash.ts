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

/** `feb2026`: 5 and 6 February 2026 as they were. `rally`: an invented rise of 25% in 12 hours. */
export type CrashScenario = "feb2026" | "rally";

const RALLY_MINUTES = 12 * 60;
const RALLY_TOP = 250_000;

/** A scenario's prices: each asset's level at each minute, in millionths of its opening price. */
export function crashLevels(scenario: CrashScenario): PerAsset<readonly number[]> {
  if (scenario === "feb2026") {
    return FEB_2026_LEVELS;
  }
  const line = Array.from(
    { length: RALLY_MINUTES + 1 },
    (_, minute) => 1_000_000 + Math.round((RALLY_TOP * minute) / RALLY_MINUTES),
  );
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
