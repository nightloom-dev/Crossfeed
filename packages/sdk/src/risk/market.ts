/**
 * The market the prototype's account lives in: venue parameters, JLP as a basket, the
 * strategy as the owner opens it, and the autopilot's default settings.
 *
 * Venue parameters and JLP's composition are the ones the backtest uses, measured on
 * mainnet on 2026-12-03 (`crates/ballast-backtest`). Prices and rates are round,
 * illustrative numbers: the prototype shows how Ballast behaves, not today's market.
 */
import type { Settings } from "@ballast/math";
import { BPS, bpsOf, div, tokenValue } from "./num.js";

/** The crypto in JLP that the hedge shorts. */
export type Asset = "sol" | "eth" | "btc";

/** Every asset, in a fixed order. */
export const ASSETS: readonly Asset[] = ["sol", "eth", "btc"];

/** One value per asset. */
export type PerAsset<T> = { readonly [A in Asset]: T };

/** Builds a {@link PerAsset} from a function of the asset. */
export function perAsset<T>(value: (asset: Asset) => T): PerAsset<T> {
  return { sol: value("sol"), eth: value("eth"), btc: value("btc") };
}

/** Prices in micro-dollars per whole token. */
export type Prices = PerAsset<bigint>;

/** Kamino's JLP market: JLP collateral, USDC debt (`kamino.rs`, `JLP_MARKET`). */
export const KAMINO = {
  /** New borrows are allowed up to this loan-to-value. */
  maxLtv: 8_400n,
  /** Liquidation starts at this loan-to-value. */
  liquidationLtv: 8_500n,
  /** Share of the debt one liquidation call repays. */
  closeFactor: 1_000n,
  /** From this loan-to-value on, one liquidation call repays all the debt. */
  insolvencyLtv: 9_500n,
  /** The liquidation bonus is how far the LTV is above the threshold, kept in these bounds. */
  minBonus: 100n,
  maxBonus: 1_000n,
} as const;

/** Phoenix's perpetual markets (`phoenix.rs`, `MAINNET`). */
export const PHOENIX = {
  /** Initial margin as a share of notional. */
  initial: { sol: 400n, eth: 400n, btc: 250n } satisfies PerAsset<bigint>,
  /** Maintenance margin as a share of initial margin. */
  maintenance: 5_000n,
  /** Share of positive unrealized PnL that counts toward withdrawals. */
  upnlForWithdrawals: 7_000n,
} as const;

/**
 * What closing positions or selling collateral costs, as a share of what it trades:
 * fees, spread and price impact. The backtest charges the owner's maximum slippage for
 * every reduction, and so does the prototype.
 */
export const TRADE_COST = 50n;

/** What one transaction costs on Solana, in micro-dollars: a fee with a small priority tip. */
export const NETWORK_FEE = 2_000n;

/** Prices when the account opens. Round numbers for the prototype, not market data. */
export const OPENING_PRICES: Prices = {
  sol: 180_000_000n,
  eth: 3_600_000_000n,
  btc: 95_000_000_000n,
};

/** How the owner opened the strategy: "JLP without SOL price", 2× (`account.rs`, `Opening`). */
export const OPENING = {
  /** The owner's own money, all of it in JLP. */
  capital: 20_000_000_000n,
  /** Value of JLP held per dollar of capital: 2× borrows as much again, as Kamino Multiply does. */
  jlpLeverage: 20_000n,
  /** Share of JLP's SOL, ETH and BTC shorted on Phoenix. */
  hedge: 10_000n,
  /** Phoenix margin at opening, as equity / maintenance. */
  marginRatio: 90_000n,
} as const;

/**
 * The autopilot's default settings for 2× (`docs/research/backtest.md`): Phoenix band
 * 600 / 900 / 1500%, Kamino target 70% and trigger 85% of the liquidation debt, borrow
 * cap 75% LTV, return threshold $50 per $10 000 of capital, slippage 0.5%, hedge first.
 */
/**
 * The most slippage the settings may allow, in basis points: the rule's `MAX_SLIPPAGE`
 * (`crates/ballast-math/src/settings.rs`), which its settings check enforces.
 */
export const SLIPPAGE_CEILING = 1_000;

export const DEFAULT_SETTINGS: Settings = {
  mode: "protect",
  trading: { min: 60_000, target: 90_000, max: 150_000 },
  lending: { target: 7_000, trigger: 8_500, borrowCapLtv: 7_500 },
  returnThreshold: div(OPENING.capital * 50n, 10_000n, "down"),
  maxSlippage: Number(TRADE_COST),
  deleverageOrder: "tradingFirst",
};

/** Annual rates for the yield, in basis points. */
export interface Rates {
  /** JLP's yield from Jupiter's fees. */
  readonly jlp: bigint;
  /** Interest on the USDC borrowed from Kamino. */
  readonly borrow: bigint;
  /** Funding the shorts receive from longs; negative when they pay it. */
  readonly funding: bigint;
}

/** The example's annual rates for the yield estimate, in basis points. Illustrative. */
export const RATES: Rates = {
  /** JLP's yield from Jupiter's fees. */
  jlp: 1_500n,
  /** Interest on the USDC borrowed from Kamino. */
  borrow: 850n,
  /** Funding the shorts receive from longs. */
  funding: 400n,
};

/** JLP's share of each asset at its price, measured on 2026-12-03 (`jlp.rs`, `WEIGHTS`). */
export const JLP_WEIGHTS: PerAsset<bigint> = { sol: 4_558n, eth: 756n, btc: 916n };

/** JLP's price at that measurement: $3.4720. */
export const JLP_PRICE = 3_472_000n;

/** 10^-18 of a token per JLP: one JLP holds too little BTC to count it in billionths. */
const FINE = 10n ** 18n;

/**
 * JLP as a basket: a stable part plus fixed amounts of SOL, ETH and BTC per JLP, as in
 * the backtest (`jlp.rs`). Fee income and traders' PnL also move JLP's price; the
 * model leaves them out.
 */
export interface Jlp {
  /** Micro-dollars of stablecoins in one JLP. */
  readonly stable: bigint;
  /** Each asset in one JLP, in 10^-18 of a token. */
  readonly tokens: PerAsset<bigint>;
}

/** A basket worth `price` at `prices`, holding `weights` of that value in each asset. */
export function jlpBasket(
  prices: Prices,
  price: bigint = JLP_PRICE,
  weights: PerAsset<bigint> = JLP_WEIGHTS,
): Jlp {
  const crypto = weights.sol + weights.eth + weights.btc;
  if (crypto > BPS) {
    throw new RangeError("JLP weights add up to more than 100%");
  }
  return {
    stable: bpsOf(price, BPS - crypto, "down"),
    tokens: perAsset((asset) => div(price * weights[asset] * (FINE / BPS), prices[asset], "down")),
  };
}

/** The price of one JLP at `prices`, rounded down. */
export function jlpPrice(jlp: Jlp, prices: Prices): bigint {
  let crypto = 0n;
  for (const asset of ASSETS) {
    crypto += jlp.tokens[asset] * prices[asset];
  }
  return jlp.stable + div(crypto, FINE, "down");
}

/** The SOL, ETH and BTC that `amount` billionths of JLP hold, in billionths, rounded down. */
export function jlpHolds(jlp: Jlp, amount: bigint): PerAsset<bigint> {
  return perAsset((asset) => div(jlp.tokens[asset] * amount, FINE, "down"));
}

/** Every price moved by `move` basis points (`+1 500` is 15% up), rounded down. */
export function movePrices(prices: Prices, move: number): Prices {
  const factor = BPS + BigInt(move);
  if (factor < 0n) {
    throw new RangeError(`a price can't fall by more than 100%, got ${move} bps`);
  }
  return perAsset((asset) => bpsOf(prices[asset], factor, "down"));
}

/** Prices at `ppm` millionths of `base`: the scenarios' price paths. */
export function scalePrices(base: Prices, ppm: number): Prices {
  if (!Number.isSafeInteger(ppm) || ppm <= 0) {
    throw new RangeError(`a price factor must be a positive integer of millionths, got ${ppm}`);
  }
  return perAsset((asset) => div(base[asset] * BigInt(ppm), 1_000_000n, "down"));
}

/** The value of each asset in `amounts` (billionths) at `prices`, rounded down. */
export function valuesAt(amounts: PerAsset<bigint>, prices: Prices): PerAsset<bigint> {
  return perAsset((asset) => tokenValue(amounts[asset], prices[asset], "down"));
}
