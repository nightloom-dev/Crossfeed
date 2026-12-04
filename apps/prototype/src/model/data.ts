/**
 * What the prototype's screens show, as the model generates it
 * (`src/data/scenarios.generated.ts`). Money is micro-dollars (`bigint`), shares and
 * levels are basis points, times are minutes before "now": the screens place them on
 * the reader's own clock, so "yesterday" stays yesterday whenever the prototype runs.
 */
import type { Action, Mode, Settings } from "@ballast/math";
import type { RiskMap } from "./headroom.js";
import type { Asset, Prices } from "./market.js";

export type { Action, Mode, Settings } from "@ballast/math";
export type { ActionTotal, Headroom, RiskMap, Venue, WhatIf } from "./headroom.js";
export type { Asset } from "./market.js";

/** The scenarios the prototype can show. */
export type ScenarioId = "calm" | "rally" | "crash" | "acting" | "warnOnly" | "off" | "empty";

/** The account's health, as the header shows it (`health.*`). */
export type HealthLevel = "ok" | "watch" | "danger" | "liquidating";

/** Why Kamino can't lend more: `autopilot.reason.*`. */
export type BorrowLimit = "borrowCap" | "debtTrigger" | "venueLimit";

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

/** The account at one moment, and what each mode of the autopilot makes of it. */
export interface State {
  readonly account: AccountView;
  readonly health: HealthLevel;
  /** What the decision rule asks for. In the protect mode the autopilot is executing it. */
  readonly decision: Action;
  /** For a hedge reduction because Kamino can't lend: why it can't. */
  readonly limit: BorrowLimit | null;
  /** In the protect mode. */
  readonly protect: ModeView;
  /** In the warn-only and off modes, in which the autopilot doesn't act. */
  readonly notActing: ModeView;
  readonly yield: YieldView;
  readonly closeAll: CloseAllView;
}

/** What one mode makes of the account. */
export interface ModeView {
  /**
   * The autopilot's actions now, on their way to the chain: what it does the moment the
   * mode is on. None in the modes in which it doesn't act.
   */
  readonly acting: readonly ActionRecord[];
  /**
   * Headroom and "what if", from the account as it will be once the actions in flight
   * land: these, or in the other modes those of the scenario's own mode.
   */
  readonly risk: RiskMap;
}

/** What the autopilot suggests in the warn-only mode. */
export interface Suggestion {
  /** The action as it executes now. */
  readonly action: ActionRecord;
  /** The account once the owner has done it. */
  readonly after: State;
}

/** The account's venues and balances now. */
export interface AccountView {
  /** The account's address. Made up. */
  readonly address: string;
  /** The capital the owner opened with. */
  readonly capital: bigint;
  readonly netValue: bigint;
  /** Prices now, micro-dollars per token. */
  readonly prices: Prices;
  readonly kamino: KaminoView;
  readonly phoenix: PhoenixView;
  /** USDC outside both venues. */
  readonly idle: bigint;
}

/** The Kamino obligation. */
export interface KaminoView {
  /** JLP deposited, in billionths. */
  readonly jlp: bigint;
  /** JLP's price. */
  readonly jlpPrice: bigint;
  /** The collateral's value. */
  readonly collateral: bigint;
  readonly debt: bigint;
  readonly allowedDebt: bigint;
  readonly liquidationDebt: bigint;
  /** Debt / liquidation debt. */
  readonly debtLoad: number;
  /** Debt / collateral. */
  readonly ltv: number;
}

/** The Phoenix trader account. */
export interface PhoenixView {
  readonly equity: bigint;
  readonly maintenance: bigint;
  readonly initial: bigint;
  readonly notional: bigint;
  readonly withdrawable: bigint;
  /** Equity / maintenance; `null` without positions. */
  readonly marginLevel: number | null;
  readonly positions: readonly PositionView[];
}

/** A perpetual position. */
export interface PositionView {
  readonly asset: Asset;
  /** Signed size in billionths of a token: negative for a short. */
  readonly size: bigint;
  readonly entry: bigint;
  readonly mark: bigint;
  readonly notional: bigint;
  /** Unrealized PnL. */
  readonly pnl: bigint;
}

/** An action as executed: what, why, what it changed and what it cost. */
export interface ActionRecord {
  /** What the program executed. */
  readonly action: Exclude<Action, { readonly kind: "none" | "noRemedy" }>;
  /** What the rule saw: the reason. */
  readonly seen: Levels;
  /** For a hedge reduction because Kamino can't lend: why it can't. */
  readonly limit: BorrowLimit | null;
  /** What it changed. */
  readonly result: Result;
  /** What it cost. */
  readonly cost: Cost;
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

/** Both venues' key metrics. */
export interface Levels {
  /** Phoenix equity / maintenance; `null` without positions. */
  readonly marginLevel: number | null;
  /** Kamino debt / liquidation debt. */
  readonly debtLoad: number;
}

/** An action's effect on one metric. */
export type Result =
  | { readonly metric: "marginLevel" | "debtLoad"; readonly before: number; readonly after: number }
  | { readonly metric: "debt"; readonly before: bigint; readonly after: bigint };

/** What an action cost. */
export interface Cost {
  /** Solana's fee. */
  readonly network: bigint;
  /** Lost to fees, spread and price impact when closing positions or selling collateral. */
  readonly slippage: bigint;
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

/** The yield estimate per year, at the current rates (`yield.*`). */
export interface YieldView {
  readonly jlp: bigint;
  /** Negative: interest paid. */
  readonly borrowInterest: bigint;
  readonly funding: bigint;
  /** Negative: what the autopilot's actions cost, per year at the pace so far. */
  readonly fees: bigint;
  readonly total: bigint;
  /** Total / net value, in basis points. */
  readonly rate: number;
  /** The estimate for 30 days. */
  readonly last30: bigint;
}

/** "Close everything" as the preview estimates it. */
export interface CloseAllView {
  readonly steps: readonly CloseStep[];
  /** What returns to the wallet: USDC and the JLP left, at current prices. */
  readonly returned: bigint;
  /** Fees and slippage in all. */
  readonly costs: bigint;
}

/** One step of "close everything". */
export type CloseStep =
  | { readonly step: "closePositions"; readonly notional: bigint; readonly cost: bigint }
  | { readonly step: "withdrawMargin"; readonly amount: bigint }
  | {
      readonly step: "repayDebt";
      readonly amount: bigint;
      /** Collateral sold to repay, by value; zero if the margin covered the debt. */
      readonly sold: bigint;
      readonly cost: bigint;
    }
  | { readonly step: "withdrawCollateral"; readonly jlp: bigint; readonly value: bigint }
  | { readonly step: "sweep"; readonly amount: bigint };
