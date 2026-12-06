/**
 * An account as the screens show it: its venues and balances, its health, what the
 * decision rule asks for, the headroom in each mode of the autopilot, the yield and
 * "close everything". Money is micro-dollars (`bigint`), shares and levels are basis
 * points. The prototype builds its scenarios with it, the web app the account it reads
 * from the chain.
 */
import type { Action, LendingHealth, Portfolio, Settings } from "@ballast/math";
import {
  type Account,
  closePositions,
  hasPositions,
  hedgeExtra,
  hedgeRatio,
  kaminoLiquidatable,
  lending,
  netValue,
  phoenixLiquidatable,
  portfolio,
  positionPnl,
  sellCollateral,
  trading,
} from "./account.js";
import { type RiskMap, riskMap } from "./headroom.js";
import {
  ASSETS,
  type Asset,
  type Jlp,
  jlpPrice,
  NETWORK_FEE,
  type Prices,
  RATES,
  type Rates,
  TRADE_COST,
} from "./market.js";
import { abs, BPS, bpsOf, div, min, NANO, ratioBps, toBps } from "./num.js";
import { check, type Event, type Rule } from "./run.js";

/** The account's health, as the header shows it (`health.*`). */
export type HealthLevel = "ok" | "watch" | "danger" | "liquidating";

/** Why Kamino can't lend more: `autopilot.reason.*`. */
export type BorrowLimit = "borrowCap" | "debtTrigger" | "venueLimit";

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

/** The account's venues and balances now. */
export interface AccountView {
  /** The account's address. */
  readonly address: string;
  readonly netValue: bigint;
  /** Prices now, micro-dollars per token. */
  readonly prices: Prices;
  readonly kamino: KaminoView;
  readonly phoenix: PhoenixView;
  /** USDC outside both venues. */
  readonly idle: bigint;
  /**
   * The share of JLP's crypto the shorts cover, by value, in basis points: 10 000 is fully
   * hedged. Each asset counts up to what the JLP holds of it. `null` without JLP; absent in
   * scenarios recorded before it was read.
   */
  readonly hedge?: number | null;
  /** What the shorts hold beyond the JLP's crypto, in micro-dollars: a bet against it. */
  readonly hedgeExtra?: bigint;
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

/** What the positions don't say about an account. */
export interface About {
  readonly address: string;
  /** What the autopilot's actions have cost since the account opened: fees and slippage. */
  readonly spent: bigint;
  /** Minutes since the account opened. */
  readonly minutes: number;
}

/**
 * The account at `prices` and what each mode makes of it. Headroom starts from the
 * account as it will be once the actions in flight land: in the protect mode the
 * autopilot's, which land whatever mode the owner switches to next.
 */
export function stateOf(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  rule: Rule,
  settings: Settings,
  about: About,
  /** The rates the yield is estimated at: the example's unless today's were read. */
  rates: Rates = RATES,
): State {
  const now = portfolio(account, jlp, prices);
  const decision = rule.decide(now, settings);
  const protect: Settings = { ...settings, mode: "protect" };
  const off: Settings = { ...settings, mode: "off" };
  const protecting = check(account, jlp, prices, rule, protect);
  const landed = settings.mode === "protect" ? protecting.account : account;
  return {
    account: accountView(about.address, account, jlp, prices),
    health: healthOf(account, jlp, prices, decision),
    decision,
    limit: decision.kind === "reduceTrading" ? limitOf(now.lending, settings) : null,
    protect: {
      acting: protecting.events.map((event) => recordOf(event, settings)),
      risk: riskMap(protecting.account, jlp, prices, rule, protect),
    },
    notActing: { acting: [], risk: riskMap(landed, jlp, prices, rule, off) },
    yield: yieldOf(account, jlp, prices, about, rates),
    closeAll: closeAllOf(account, jlp, prices),
  };
}

/**
 * The account's health: liquidating if a venue may liquidate now; at risk if a transfer
 * is not enough; watch while a transfer protects a venue (or, in the other modes, would);
 * otherwise healthy. Returning excess margin is housekeeping, not a risk.
 */
export function healthOf(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  decision: Action,
): HealthLevel {
  if (phoenixLiquidatable(account, prices) || kaminoLiquidatable(account, jlp, prices)) {
    return "liquidating";
  }
  switch (decision.kind) {
    case "reduceTrading":
    case "reduceLending":
    case "noRemedy":
      return "danger";
    case "topUpTrading":
    case "repayLending":
      return "watch";
    case "returnExcess":
    case "none":
      return "ok";
  }
}

/** Why Kamino can't lend more: the limit that binds first (`borrow_capacity` in `ballast-math`). */
export function limitOf(lending: LendingHealth, settings: Settings): BorrowLimit {
  const venue = lending.allowedDebt;
  const cap = bpsOf(lending.collateral, BigInt(settings.lending.borrowCapLtv), "down");
  const trigger = bpsOf(lending.liquidationDebt, BigInt(settings.lending.trigger), "down");
  if (venue <= cap && venue <= trigger) {
    return "venueLimit";
  }
  return cap <= trigger ? "borrowCap" : "debtTrigger";
}

/** Phoenix's margin level and Kamino's debt load. */
export function levelsOf(seen: Portfolio): Levels {
  const { trading: t, lending: l } = seen;
  return {
    marginLevel: t.maintenance > 0n ? toBps(ratioBps(t.equity, t.maintenance)) : null,
    debtLoad: l.liquidationDebt > 0n ? toBps(ratioBps(l.debt, l.liquidationDebt)) : 0,
  };
}

/** An executed action with its reason, result and cost. */
export function recordOf(event: Event, settings: Settings): ActionRecord {
  if (event.kind !== "acted" || event.action.kind === "none" || event.action.kind === "noRemedy") {
    throw new RangeError(
      `not an executed action: ${event.kind === "acted" ? event.action.kind : event.kind}`,
    );
  }
  const seen = levelsOf(event.before);
  const after = levelsOf(event.after);
  const byMargin = seen.marginLevel !== null && seen.marginLevel < settings.trading.min;
  return {
    action: event.action,
    seen,
    limit:
      event.action.kind === "reduceTrading" && byMargin
        ? limitOf(event.before.lending, settings)
        : null,
    result: resultOf(event.action, event.before, event.after, seen, after, byMargin),
    cost: { network: NETWORK_FEE, slippage: event.cost },
  };
}

/** The metric an action is about, before and after it. */
function resultOf(
  action: ActionRecord["action"],
  before: Portfolio,
  after: Portfolio,
  seen: Levels,
  then: Levels,
  byMargin: boolean,
): Result {
  const margin = (): Result => ({
    metric: "marginLevel",
    before: seen.marginLevel ?? 0,
    after: then.marginLevel ?? 0,
  });
  const load: Result = { metric: "debtLoad", before: seen.debtLoad, after: then.debtLoad };
  switch (action.kind) {
    case "topUpTrading":
      return margin();
    case "returnExcess":
      return { metric: "debt", before: before.lending.debt, after: after.lending.debt };
    case "reduceTrading":
      return byMargin ? margin() : load;
    case "repayLending":
    case "reduceLending":
      return load;
  }
}

/** The account as the screens show it. */
function accountView(address: string, account: Account, jlp: Jlp, prices: Prices): AccountView {
  const l = lending(account, jlp, prices);
  const t = trading(account, prices);
  const pnl = positionPnl(account, prices);
  const hedge = hedgeRatio(account, jlp, prices);
  return {
    address,
    netValue: netValue(account, jlp, prices),
    hedge: hedge === null ? null : toBps(hedge),
    hedgeExtra: hedgeExtra(account, jlp, prices),
    prices,
    kamino: {
      jlp: account.jlp,
      jlpPrice: jlpPrice(jlp, prices),
      collateral: l.collateral,
      debt: l.debt,
      allowedDebt: l.allowedDebt,
      liquidationDebt: l.liquidationDebt,
      debtLoad: l.liquidationDebt > 0n ? toBps(ratioBps(l.debt, l.liquidationDebt)) : 0,
      ltv: l.collateral > 0n ? toBps(ratioBps(l.debt, l.collateral)) : 0,
    },
    phoenix: {
      equity: t.equity,
      maintenance: t.maintenance,
      initial: t.initial,
      notional: t.notional,
      withdrawable: t.withdrawable,
      marginLevel: t.maintenance > 0n ? toBps(ratioBps(t.equity, t.maintenance)) : null,
      positions: ASSETS.filter((asset) => account.positions[asset].size !== 0n).map((asset) => {
        const position = account.positions[asset];
        return {
          asset,
          size: position.size,
          entry: position.entry,
          mark: prices[asset],
          notional: div(abs(position.size) * prices[asset], NANO, "up"),
          pnl: pnl[asset],
        };
      }),
    },
    idle: account.idle,
  };
}

/** The yield per year at the current rates, and what the autopilot's actions cost so far. */
export function yieldOf(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  about: About,
  rates: Rates = RATES,
): YieldView {
  const { lending: l, trading: t } = portfolio(account, jlp, prices);
  const jlpYield = bpsOf(l.collateral, rates.jlp, "down");
  const borrowInterest = -bpsOf(l.debt, rates.borrow, "up");
  const funding = bpsOf(t.notional, rates.funding, "down");
  const fees = -div(about.spent * YEAR, BigInt(Math.max(about.minutes, 1)), "up");
  const total = jlpYield + borrowInterest + funding + fees;
  const value = netValue(account, jlp, prices);
  return {
    jlp: jlpYield,
    borrowInterest,
    funding,
    fees,
    total,
    rate: value > 0n ? toBps(div(total * BPS, value, "down")) : 0,
    last30: div(total * 30n, 365n, "down"),
  };
}

/**
 * "Close everything" at current prices: close the hedge, withdraw the margin, repay the
 * debt (selling collateral for what the margin doesn't cover), withdraw the JLP left,
 * sweep the USDC left. Each step is one transaction.
 */
export function closeAllOf(account: Account, jlp: Jlp, prices: Prices): CloseAllView {
  const steps: CloseStep[] = [];
  let current = account;
  let costs = 0n;
  if (hasPositions(current)) {
    const { account: after, closed } = closePositions(current, BPS, prices);
    current = after;
    costs += closed.cost;
    steps.push({ step: "closePositions", notional: closed.notional, cost: closed.cost });
  }
  const margin = current.margin > 0n ? current.margin : 0n;
  steps.push({ step: "withdrawMargin", amount: margin });
  current = { ...current, margin: current.margin - margin, idle: current.idle + margin };

  const debt = current.debt;
  const fromCash = min(current.idle, debt);
  current = { ...current, idle: current.idle - fromCash, debt: debt - fromCash };
  let sold = 0n;
  let saleCost = 0n;
  if (current.debt > 0n) {
    sold = saleCovering(current.debt);
    const sale = sellCollateral(current, sold, jlp, prices);
    current = sale.account;
    saleCost = sale.cost;
    costs += sale.cost;
  }
  steps.push({ step: "repayDebt", amount: debt, sold, cost: saleCost });

  const jlpValue = lending(current, jlp, prices).collateral;
  steps.push({ step: "withdrawCollateral", jlp: current.jlp, value: jlpValue });
  // A sale sized to the debt leaves a few millionths of a dollar: not worth a transaction.
  if (current.idle >= DUST) {
    steps.push({ step: "sweep", amount: current.idle });
  }
  costs += NETWORK_FEE * BigInt(steps.length);
  return { steps, returned: jlpValue + current.idle, costs };
}

/** A year, in minutes. */
const YEAR = BigInt(365 * 24 * 60);

/** Less than a cent stays where it is. */
const DUST = 10_000n;

/** The collateral value to sell so that the proceeds, less the trade cost, cover `debt`. */
function saleCovering(debt: bigint): bigint {
  let value = div(debt * BPS, BPS - TRADE_COST, "up");
  while (value - bpsOf(value, TRADE_COST, "up") < debt) {
    value += 1n;
  }
  return value;
}
