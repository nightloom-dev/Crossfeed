/**
 * The strategy account: a Kamino obligation, a Phoenix trader account and idle USDC,
 * opened as "JLP without SOL price". A port of the backtest's models
 * (`crates/ballast-backtest/src/{account,kamino,phoenix}.rs`) with the same formulas
 * and the same rounding, so the prototype's numbers match the study's.
 *
 * Accounts are immutable values: every operation returns a new account.
 */
import type { Action, LendingHealth, Portfolio, TradingHealth } from "@ballast/math";
import {
  ASSETS,
  type Jlp,
  jlpHolds,
  jlpPrice,
  KAMINO,
  type PerAsset,
  PHOENIX,
  type Prices,
  perAsset,
  TRADE_COST,
} from "./market.js";
import { abs, amountWorth, BPS, bpsOf, div, max, min, NANO, ratioBps, tokenValue } from "./num.js";

/** A perpetual position. */
export interface Position {
  /** Signed size in billionths of a token: negative for a short. */
  readonly size: bigint;
  /** Average entry price, in micro-dollars. */
  readonly entry: bigint;
}

/** An account holding the strategy. */
export interface Account {
  /** JLP deposited in Kamino, in billionths. */
  readonly jlp: bigint;
  /** USDC owed to Kamino, in micro-dollars. */
  readonly debt: bigint;
  /** USDC deposited on Phoenix. It can fall below zero when unrealized profit is withdrawn. */
  readonly margin: bigint;
  /** One position per market. */
  readonly positions: PerAsset<Position>;
  /** USDC outside both venues: proceeds of collateral sales beyond the debt. */
  readonly idle: bigint;
}

/** How the owner opens the strategy. */
export interface Opening {
  /** The owner's own money, in micro-dollars, all of it in JLP. */
  readonly capital: bigint;
  /** Value of JLP held per dollar of capital, in basis points: 20 000 is 2×. */
  readonly jlpLeverage: bigint;
  /** Share of JLP's crypto shorted on Phoenix, in basis points. */
  readonly hedge: bigint;
  /** Phoenix margin at opening as equity / maintenance, in basis points. */
  readonly marginRatio: bigint;
}

/** What liquidators took from the Kamino obligation. */
export interface KaminoLiquidation {
  /** Liquidation calls. */
  readonly calls: number;
  /** Debt they repaid. */
  readonly repaid: bigint;
  /** Value of the collateral they took for it. */
  readonly seized: bigint;
}

/** What closing positions did. */
export interface Closed {
  /** Notional closed. */
  readonly notional: bigint;
  /** Paid for it: fees, spread and price impact. */
  readonly cost: bigint;
}

/** The result of an operation: the account after it and what it cost. */
export interface Executed {
  readonly account: Account;
  /** Paid for closing positions or selling collateral, in micro-dollars. */
  readonly cost: bigint;
}

/** At most this many liquidation calls in one step; liquidators stop well before it. */
const MAX_CALLS = 1_000;

const NO_POSITION: Position = { size: 0n, entry: 0n };

/**
 * Opens the strategy at `prices`. JLP worth the capital times the leverage goes to
 * Kamino as collateral. Kamino lends the difference and the Phoenix margin. The margin
 * goes to Phoenix, which shorts the hedged share of JLP's crypto.
 */
export function open(opening: Opening, jlp: Jlp, prices: Prices): Account {
  if (opening.jlpLeverage < BPS || opening.capital <= 0n) {
    throw new RangeError("the opening needs capital and at least 1× of JLP");
  }
  const value = bpsOf(opening.capital, opening.jlpLeverage, "down");
  const collateral = amountWorth(value, jlpPrice(jlp, prices), "down");
  const held = jlpHolds(jlp, collateral);
  const positions = perAsset((asset) => ({
    size: -bpsOf(held[asset], opening.hedge, "down"),
    entry: prices[asset],
  }));
  const unfunded: Account = { jlp: collateral, debt: 0n, margin: 0n, positions, idle: 0n };
  const needs = trading(unfunded, prices);
  const ratio = bpsOf(needs.maintenance, opening.marginRatio, "up");
  const margin = max(ratio, needs.initial);
  const account: Account = {
    ...unfunded,
    debt: value - opening.capital + margin,
    margin,
  };
  if (account.debt > lending(account, jlp, prices).allowedDebt) {
    throw new RangeError("the loan exceeds Kamino's maximum LTV");
  }
  return account;
}

/** The Kamino obligation as Kamino values it at `prices`. */
export function lending(account: Account, jlp: Jlp, prices: Prices): LendingHealth {
  const collateral = tokenValue(account.jlp, jlpPrice(jlp, prices), "down");
  return {
    collateral,
    debt: account.debt,
    allowedDebt: bpsOf(collateral, KAMINO.maxLtv, "down"),
    liquidationDebt: bpsOf(collateral, KAMINO.liquidationLtv, "down"),
  };
}

/**
 * The Phoenix account as Phoenix values it at `prices`: equity counts unrealized PnL
 * in full; initial margin is notional over maximum leverage, maintenance half of it;
 * withdrawals count only part of positive unrealized PnL. Requirements round up,
 * equity down.
 */
export function trading(account: Account, prices: Prices): TradingHealth {
  let equity = account.margin;
  let forWithdrawals = account.margin;
  let initial = 0n;
  let maintenance = 0n;
  let notional = 0n;
  for (const asset of ASSETS) {
    const position = account.positions[asset];
    if (position.size === 0n) {
      continue;
    }
    const mark = prices[asset];
    const pnl = pnlOf(position, position.size, mark);
    const size = notionalOf(position.size, mark);
    const margin = bpsOf(size, PHOENIX.initial[asset], "up");
    equity += pnl;
    forWithdrawals += pnl > 0n ? bpsOf(pnl, PHOENIX.upnlForWithdrawals, "down") : pnl;
    notional += size;
    initial += margin;
    maintenance += bpsOf(margin, PHOENIX.maintenance, "up");
  }
  const withdrawable = forWithdrawals - initial;
  return {
    equity,
    maintenance,
    initial,
    notional,
    withdrawable: withdrawable > 0n ? withdrawable : 0n,
  };
}

/** Both venues as the decision rule sees them, at `prices`. */
export function portfolio(account: Account, jlp: Jlp, prices: Prices): Portfolio {
  return { lending: lending(account, jlp, prices), trading: trading(account, prices) };
}

/** What the account is worth at `prices`: JLP less debt, plus Phoenix equity and idle USDC. */
export function netValue(account: Account, jlp: Jlp, prices: Prices): bigint {
  const { lending, trading } = portfolio(account, jlp, prices);
  return lending.collateral - account.debt + trading.equity + account.idle;
}

/** Total absolute notional of the hedge at `prices`. */
export function hedgeNotional(account: Account, prices: Prices): bigint {
  let total = 0n;
  for (const asset of ASSETS) {
    total += notionalOf(account.positions[asset].size, prices[asset]);
  }
  return total;
}

/** True if the account holds nothing anywhere: no collateral, debt, margin, idle USDC or position. */
export function holdsNothing(account: Account): boolean {
  return (
    account.jlp === 0n &&
    account.debt === 0n &&
    account.margin === 0n &&
    account.idle === 0n &&
    !hasPositions(account)
  );
}

/** True if the account holds any position on Phoenix. */
export function hasPositions(account: Account): boolean {
  return ASSETS.some((asset) => account.positions[asset].size !== 0n);
}

/** Unrealized PnL of each position at `prices`, rounded down. */
export function positionPnl(account: Account, prices: Prices): PerAsset<bigint> {
  return perAsset((asset) => {
    const position = account.positions[asset];
    return position.size === 0n ? 0n : pnlOf(position, position.size, prices[asset]);
  });
}

/**
 * Executes `action` at `prices`, as the program would: a top-up borrows on Kamino and
 * deposits on Phoenix; a repayment withdraws from Phoenix and repays Kamino; a
 * reduction closes positions or sells collateral at the trade cost.
 *
 * @throws {RangeError} if a venue would refuse the action.
 */
export function execute(account: Account, action: Action, jlp: Jlp, prices: Prices): Executed {
  switch (action.kind) {
    case "none":
    case "noRemedy":
      return { account, cost: 0n };
    case "topUpTrading":
      return {
        account: {
          ...account,
          debt: account.debt + action.amount,
          margin: account.margin + action.amount,
        },
        cost: 0n,
      };
    case "repayLending":
    case "returnExcess": {
      if (action.amount > trading(account, prices).withdrawable) {
        throw new RangeError("withdrawal above the withdrawable amount");
      }
      const repaid = min(action.amount, account.debt);
      return {
        account: {
          ...account,
          margin: account.margin - action.amount,
          debt: account.debt - repaid,
          idle: account.idle + action.amount - repaid,
        },
        cost: 0n,
      };
    }
    case "reduceTrading": {
      const { account: after, closed } = closePositions(account, BigInt(action.fraction), prices);
      return { account: after, cost: closed.cost };
    }
    case "reduceLending":
      return sellCollateral(account, action.collateral, jlp, prices);
  }
}

/**
 * Closes `fraction` (basis points) of every position at `prices`, paying the trade cost
 * of the notional closed. The amount closed rounds up, so at least `fraction` closes.
 */
export function closePositions(
  account: Account,
  fraction: bigint,
  prices: Prices,
): { readonly account: Account; readonly closed: Closed } {
  let margin = account.margin;
  let notional = 0n;
  let cost = 0n;
  const positions = perAsset((asset): Position => {
    const position = account.positions[asset];
    const size = position.size;
    const whole = abs(size);
    const closing = bpsOf(whole, fraction, "up");
    const part = min(closing, whole);
    if (part === 0n) {
      return position;
    }
    const signed = size < 0n ? -part : part;
    const closedNotional = notionalOf(signed, prices[asset]);
    const fee = bpsOf(closedNotional, TRADE_COST, "up");
    margin += pnlOf(position, signed, prices[asset]) - fee;
    notional += closedNotional;
    cost += fee;
    const left = size - signed;
    return left === 0n ? NO_POSITION : { size: left, entry: position.entry };
  });
  return { account: { ...account, margin, positions }, closed: { notional, cost } };
}

/** Sells JLP worth `value` at its price, paying the trade cost, and repays debt with the proceeds. */
export function sellCollateral(
  account: Account,
  value: bigint,
  jlp: Jlp,
  prices: Prices,
): Executed {
  const amount = amountWorth(value, jlpPrice(jlp, prices), "up");
  if (amount > account.jlp) {
    throw new RangeError("selling more collateral than deposited");
  }
  const fee = bpsOf(value, TRADE_COST, "up");
  const proceeds = value - fee;
  const repaid = min(proceeds, account.debt);
  return {
    account: {
      ...account,
      jlp: account.jlp - amount,
      debt: account.debt - repaid,
      idle: account.idle + proceeds - repaid,
    },
    cost: fee,
  };
}

/**
 * True if Phoenix may liquidate: positions open and equity below maintenance margin.
 * Without positions there is nothing to liquidate, even if a loss left equity negative.
 */
export function phoenixLiquidatable(account: Account, prices: Prices): boolean {
  if (!hasPositions(account)) {
    return false;
  }
  const health = trading(account, prices);
  return health.equity < health.maintenance;
}

/** True if Kamino may liquidate: debt at or above the liquidation threshold. */
export function kaminoLiquidatable(account: Account, jlp: Jlp, prices: Prices): boolean {
  return account.debt > 0n && account.debt >= lending(account, jlp, prices).liquidationDebt;
}

/** Phoenix liquidates: it closes every position at `prices`. */
export function liquidatePhoenix(
  account: Account,
  prices: Prices,
): { readonly account: Account; readonly closed: Closed } {
  return closePositions(account, BPS, prices);
}

/**
 * Kamino's liquidators, as in the backtest: call after call, each repaying the close
 * factor of the debt (all of it from the insolvency LTV) for collateral worth the
 * repayment plus the bonus, until the obligation is healthy or has no collateral.
 */
export function liquidateKamino(
  account: Account,
  jlp: Jlp,
  prices: Prices,
): { readonly account: Account; readonly liquidation: KaminoLiquidation } {
  const price = jlpPrice(jlp, prices);
  let current = account;
  let calls = 0;
  let repaid = 0n;
  let seized = 0n;
  while (calls < MAX_CALLS && current.jlp > 0n && kaminoLiquidatable(current, jlp, prices)) {
    const value = tokenValue(current.jlp, price, "down");
    const debt = current.debt;
    const ltv = value > 0n ? ratioBps(debt, value) : BigInt(Number.MAX_SAFE_INTEGER);
    let repay =
      ltv >= KAMINO.insolvencyLtv ? debt : min(bpsOf(debt, KAMINO.closeFactor, "up"), debt);
    // The bonus is how far the LTV is past the threshold, within the market's bounds.
    const bonus = min(max(ltv - KAMINO.liquidationLtv, KAMINO.minBonus), KAMINO.maxBonus);
    let taken = repay + div(repay * bonus, BPS, "up");
    if (taken > value) {
      // Not enough collateral for the bonus: the rest of the debt is bad debt.
      taken = value;
      repay = div(value * BPS, BPS + bonus, "down");
    }
    const amount = amountWorth(taken, price, "up");
    current = {
      ...current,
      jlp: current.jlp - min(amount, current.jlp),
      debt: debt - repay,
    };
    calls += 1;
    repaid += repay;
    seized += taken;
  }
  return { account: current, liquidation: { calls, repaid, seized } };
}

/** `size × (mark − entry)` for `size` of `position`, rounded down. */
function pnlOf(position: Position, size: bigint, mark: bigint): bigint {
  return div(size * (mark - position.entry), NANO, "down");
}

/** Absolute notional of `size` at `mark`, rounded up. */
function notionalOf(size: bigint, mark: bigint): bigint {
  return div(abs(size) * mark, NANO, "up");
}

/**
 * The share of JLP's crypto the hedge covers, by value, in basis points; `null` without crypto.
 * Each asset counts up to what the JLP holds of it: a short larger than its asset is a bet of
 * its own (`hedgeExtra`), not cover for another asset.
 */
export function hedgeRatio(account: Account, jlp: Jlp, prices: Prices): bigint | null {
  const held = jlpHolds(jlp, account.jlp);
  let crypto = 0n;
  let covered = 0n;
  for (const asset of ASSETS) {
    const inJlp = tokenValue(held[asset], prices[asset], "down");
    const short = -tokenValue(account.positions[asset].size, prices[asset], "down");
    crypto += inJlp;
    covered += short < inJlp ? (short > 0n ? short : 0n) : inJlp;
  }
  return crypto > 0n ? ratioBps(covered, crypto) : null;
}

/** What the shorts hold beyond the JLP's crypto, asset by asset, in micro-dollars. */
export function hedgeExtra(account: Account, jlp: Jlp, prices: Prices): bigint {
  const held = jlpHolds(jlp, account.jlp);
  let extra = 0n;
  for (const asset of ASSETS) {
    const inJlp = tokenValue(held[asset], prices[asset], "down");
    const short = -tokenValue(account.positions[asset].size, prices[asset], "down");
    extra += short > inJlp ? short - inJlp : 0n;
  }
  return extra;
}
