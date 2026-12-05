/**
 * "JLP without SOL price" at 1× (`ballast-plan.md`, 9.1) as a template: how the strategy
 * opens from the owner's JLP, and the autopilot's settings for it. The defaults are the
 * backtest's (`docs/research/yield-backtest-results.md`, "Default settings").
 *
 * 2× is not a template yet: it buys JLP with the loan, and no instruction swaps.
 */
import type { Settings } from "@ballast/math";
import { type Account, type Opening, open, type Position } from "./account.js";
import {
  DEFAULT_SETTINGS,
  type Jlp,
  jlpPrice,
  type PerAsset,
  type Prices,
  perAsset,
} from "./market.js";
import { tokenValue } from "./num.js";

/** Phoenix's ids of the assets the strategy shorts, on mainnet. */
export const PHOENIX_ASSET_IDS: PerAsset<number> = { sol: 0, btc: 1, eth: 2 };

export const HEDGED_JLP = {
  /** The owner's JLP as collateral, all of its crypto shorted, the margin at the band's target. */
  opening: {
    jlpLeverage: 10_000n,
    hedge: 10_000n,
    marginRatio: BigInt(DEFAULT_SETTINGS.trading.target),
  } satisfies Omit<Opening, "capital">,
  /**
   * Protect; Phoenix band 600 / 900 / 1500%; Kamino target 70% and trigger 85% of the
   * liquidation debt; borrow cap 50% LTV, the cap of 1×; return threshold $50; slippage
   * 0.5%; the hedge reduced before the collateral.
   */
  settings: {
    ...DEFAULT_SETTINGS,
    lending: { ...DEFAULT_SETTINGS.lending, borrowCapLtv: 5_000 },
    returnThreshold: 50_000_000n,
  } satisfies Settings,
} as const;

/** What opening the strategy does to an empty account. */
export interface OpeningPlan {
  /** The account once it is open. */
  readonly account: Account;
  /** What Kamino lends, in micro-dollars: the Phoenix margin, and nothing else at 1×. */
  readonly loan: bigint;
  /** The short in each asset, in billionths of it: zero for none. */
  readonly shorts: PerAsset<bigint>;
}

/**
 * Plans the strategy on `collateral` JLP (in billionths) at `prices`: all of it goes to
 * Kamino, the loan is the Phoenix margin, and the shorts are the crypto that JLP holds.
 *
 * @throws {RangeError} for no collateral, or a loan above Kamino's maximum LTV.
 */
export function planHedgedJlp(collateral: bigint, jlp: Jlp, prices: Prices): OpeningPlan {
  const capital = tokenValue(collateral, jlpPrice(jlp, prices), "down");
  // The model buys JLP for the capital and rounds down: the owner's JLP is the collateral
  // as it is, and the shorts are of no more than it holds.
  const account: Account = {
    ...open({ ...HEDGED_JLP.opening, capital }, jlp, prices),
    jlp: collateral,
  };
  return {
    account,
    loan: account.debt,
    shorts: perAsset((asset) => -(account.positions[asset] as Position).size),
  };
}
