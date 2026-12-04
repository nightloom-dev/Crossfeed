/**
 * The account over time: the venues and the autopilot, minute by minute, as in the
 * backtest's engine (`crates/ballast-backtest/src/engine.rs`).
 *
 * Every minute the venues come first: Phoenix liquidates below maintenance margin,
 * Kamino at its liquidation threshold. Then, in the protect mode, the autopilot runs the
 * decision rule and executes what it says, a few times in a row if needed. The venues
 * and the autopilot see the same prices: the minute's close.
 */
import type { Action, Portfolio, Settings } from "@ballast/math";
import {
  type Account,
  type Closed,
  execute,
  type KaminoLiquidation,
  kaminoLiquidatable,
  liquidateKamino,
  liquidatePhoenix,
  phoenixLiquidatable,
  portfolio,
} from "./account.js";
import type { Jlp, Prices } from "./market.js";

/** The decision rule. `BallastMath` from `@ballast/math` is one. */
export interface Rule {
  decide(portfolio: Portfolio, settings: Settings): Action;
}

/** Something that happened to the account. */
export type Event =
  /** The autopilot executed an action. */
  | {
      readonly kind: "acted";
      readonly action: Action;
      /** Both venues as the rule saw them. */
      readonly before: Portfolio;
      /** Both venues right after the action. */
      readonly after: Portfolio;
      /** Paid for closing positions or selling collateral. */
      readonly cost: bigint;
    }
  /** The rule saw danger it could not remedy and would alert the owner. */
  | { readonly kind: "alert"; readonly seen: Portfolio }
  /** Phoenix liquidated every position. */
  | { readonly kind: "phoenixLiquidation"; readonly closed: Closed }
  /** Kamino's liquidators repaid debt for collateral. */
  | { readonly kind: "kaminoLiquidation"; readonly liquidation: KaminoLiquidation };

/** One minute's outcome. */
export interface Step {
  readonly account: Account;
  readonly events: readonly Event[];
}

/** At most this many actions follow one check; the rule asks for one or two in a row. */
const MAX_ACTIONS_PER_CHECK = 8;

/** The venues' liquidations at `prices`. */
export function venues(account: Account, jlp: Jlp, prices: Prices): Step {
  const events: Event[] = [];
  let current = account;
  if (phoenixLiquidatable(current, prices)) {
    const liquidated = liquidatePhoenix(current, prices);
    current = liquidated.account;
    events.push({ kind: "phoenixLiquidation", closed: liquidated.closed });
  }
  if (kaminoLiquidatable(current, jlp, prices)) {
    const liquidated = liquidateKamino(current, jlp, prices);
    current = liquidated.account;
    events.push({ kind: "kaminoLiquidation", liquidation: liquidated.liquidation });
  }
  return { account: current, events };
}

/**
 * One check of the autopilot at `prices`: in the protect mode, decide and execute until
 * the rule asks for nothing more. In the other modes the autopilot never acts.
 */
export function check(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  rule: Rule,
  settings: Settings,
): Step {
  if (settings.mode !== "protect") {
    return { account, events: [] };
  }
  const events: Event[] = [];
  let current = account;
  for (let i = 0; i < MAX_ACTIONS_PER_CHECK; i += 1) {
    const before = portfolio(current, jlp, prices);
    const action = rule.decide(before, settings);
    if (action.kind === "none") {
      break;
    }
    if (action.kind === "noRemedy") {
      events.push({ kind: "alert", seen: before });
      break;
    }
    const done = execute(current, action, jlp, prices);
    current = done.account;
    events.push({
      kind: "acted",
      action,
      before,
      after: portfolio(current, jlp, prices),
      cost: done.cost,
    });
  }
  return { account: current, events };
}

/** One minute at `prices`: the venues, then the autopilot's check. */
export function step(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  rule: Rule,
  settings: Settings,
): Step {
  const risk = venues(account, jlp, prices);
  const checked = check(risk.account, jlp, prices, rule, settings);
  return { account: checked.account, events: [...risk.events, ...checked.events] };
}

/** True for an event that means the portfolio is at risk: anything but a transfer. */
export function isDanger(event: Event): boolean {
  if (event.kind !== "acted") {
    return true;
  }
  return event.action.kind === "reduceTrading" || event.action.kind === "reduceLending";
}

/** An event with the minute it happened at. */
export interface TimedEvent {
  /** Minutes since the account opened. */
  readonly minute: number;
  readonly event: Event;
}

/** The account after a replay and everything that happened on the way. */
export interface Replay {
  readonly account: Account;
  readonly events: readonly TimedEvent[];
}

/** Options of {@link replay}. */
export interface ReplayOptions {
  /**
   * False to skip the autopilot's check in the last minute: the account as a screen
   * shows it while the autopilot's transaction is on its way. Default true.
   */
  readonly checkLast?: boolean;
  /** Called after every minute, and once for minute 0 before the first. */
  readonly observe?: (minute: number, account: Account, prices: Prices) => void;
}

/** Replays `prices(minute)` for minutes 1 to `minutes` on `account`. */
export function replay(
  account: Account,
  jlp: Jlp,
  prices: (minute: number) => Prices,
  minutes: number,
  rule: Rule,
  settings: Settings,
  options: ReplayOptions = {},
): Replay {
  const { checkLast = true, observe } = options;
  const events: TimedEvent[] = [];
  let current = account;
  observe?.(0, current, prices(0));
  for (let minute = 1; minute <= minutes; minute += 1) {
    const now = prices(minute);
    const risk = venues(current, jlp, now);
    const checked =
      checkLast || minute < minutes
        ? check(risk.account, jlp, now, rule, settings)
        : { account: risk.account, events: [] };
    current = checked.account;
    for (const event of [...risk.events, ...checked.events]) {
      events.push({ minute, event });
    }
    observe?.(minute, current, now);
  }
  return { account: current, events };
}
