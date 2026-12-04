/**
 * What the prototype's screens show, as the model generates it
 * (`src/data/scenarios.generated.ts`). Money is micro-dollars (`bigint`), shares and
 * levels are basis points, times are minutes before "now": the screens place them on
 * the reader's own clock, so "yesterday" stays yesterday whenever the prototype runs.
 */
import type { Mode, Settings } from "@ballast/math";
import type { ActionRecord, State } from "@ballast/sdk/risk";

export type { Action, Mode, Settings } from "@ballast/math";
export type {
  AccountView,
  ActionRecord,
  ActionTotal,
  Asset,
  BorrowLimit,
  CloseAllView,
  CloseStep,
  Cost,
  Headroom,
  HealthLevel,
  KaminoView,
  Levels,
  ModeView,
  PhoenixView,
  PositionView,
  Result,
  RiskMap,
  State,
  Venue,
  WhatIf,
  YieldView,
} from "@ballast/sdk/risk";

/** The scenarios the prototype can show. */
export type ScenarioId = "calm" | "rally" | "crash" | "acting" | "warnOnly" | "off" | "empty";

/** Everything the prototype shows. */
export interface PrototypeData {
  readonly scenarios: Readonly<Record<ScenarioId, Scenario>>;
  /**
   * Whether changing the autopilot's mode from one (the outer key) to another increases
   * risk, so that the change waits for the timelock. The decision rule says so
   * (`isRiskIncrease`), not the screens.
   */
  readonly riskIncrease: Readonly<Record<Mode, Readonly<Record<Mode, boolean>>>>;
  /** How long a change that increases risk waits before it takes effect, in minutes. */
  readonly timelock: number;
  /** Solana's fee for one transaction, in micro-dollars. */
  readonly networkFee: bigint;
  /** The most slippage the settings may allow, in basis points. */
  readonly slippageCeiling: number;
}

/** One account in one market situation. */
export interface Scenario {
  readonly id: ScenarioId;
  /** The autopilot's settings, its mode included. */
  readonly settings: Settings;
  /** Minutes since the account opened. */
  readonly age: number;
  /** The account now; `null` for a wallet without a strategy. */
  readonly now: State | null;
  /**
   * In the warn-only mode: the action the autopilot suggests, and the account once the
   * owner has done it. `null` when there is nothing to suggest.
   */
  readonly suggestion: Suggestion | null;
  /** The autopilot's actions, newest first. */
  readonly history: readonly HistoryEntry[];
  /** Hourly samples since the account opened, oldest first, for the autopilot's timeline. */
  readonly series: readonly Sample[];
  /** A large recent move for the crash line (`crash.move`); `null` in a quiet market. */
  readonly headline: Headline | null;
}

/** What the autopilot suggests in the warn-only mode. */
export interface Suggestion {
  /** The action as it executes now. */
  readonly action: ActionRecord;
  /** The account once the owner has done it. */
  readonly after: State;
}

/** One action of the autopilot in the history. */
export interface HistoryEntry extends ActionRecord {
  readonly id: string;
  readonly minutesAgo: number;
  /** Who triggered it: anyone may, the program decides. */
  readonly by: "ballast" | "other";
  /** The transaction's signature. Made up. */
  readonly signature: string;
}

/** One hour of the account's past. */
export interface Sample {
  readonly minutesAgo: number;
  /** Crypto's price level, in millionths of the price at opening. */
  readonly level: number;
  readonly marginLevel: number | null;
  readonly debtLoad: number;
}

/** A large recent move of crypto prices. */
export interface Headline {
  /** The move, in basis points. */
  readonly move: number;
  /** Over how many minutes. */
  readonly minutes: number;
}
