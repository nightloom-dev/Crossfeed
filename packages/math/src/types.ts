/**
 * The values the decision rule works with, mirroring the Rust crate `ballast-math`.
 *
 * Money is integer micro-dollars as `bigint` (1 USD = `1_000_000n`), which must fit a
 * signed 64-bit integer. Fractions are whole basis points (10 000 = 100%) in `[0, 2^32)`.
 */

/** Money in integer micro-dollars. */
export type Usd = bigint;

/** A fraction in whole basis points: 10 000 is 100%. */
export type Bps = number;

/** A position on the lending venue (for example, a Kamino obligation), as the venue values it. */
export interface LendingHealth {
  /** Market value of the deposits. */
  readonly collateral: Usd;
  /** Debt value as the venue weighs it for risk (borrow-factor adjusted). */
  readonly debt: Usd;
  /** The debt limit for new borrows (deposits × maximum LTV). */
  readonly allowedDebt: Usd;
  /** The debt at which liquidation becomes possible (deposits × liquidation threshold). */
  readonly liquidationDebt: Usd;
}

/** The account on the trading venue (for example, Phoenix), as the venue values it. */
export interface TradingHealth {
  /** Collateral plus unrealized profit and loss. May be negative. */
  readonly equity: Usd;
  /** Margin below which the venue starts liquidating. */
  readonly maintenance: Usd;
  /** Margin required to open positions. */
  readonly initial: Usd;
  /** Total absolute notional of open positions. */
  readonly notional: Usd;
  /** What the venue lets withdraw right now. */
  readonly withdrawable: Usd;
}

/** Both venues of one Ballast account. */
export interface Portfolio {
  readonly lending: LendingHealth;
  readonly trading: TradingHealth;
}

/**
 * Whether the autopilot may act: `off` (no actions, no warnings), `warnOnly` (the keeper
 * only warns the owner), `protect` (permissionless protection instructions may act).
 */
export type Mode = "off" | "warnOnly" | "protect";

/**
 * What to reduce first when a transfer between venues cannot fix the lending venue:
 * close part of the trading positions to free margin for repaying (`tradingFirst`), or
 * sell part of the lending collateral (`lendingFirst`).
 */
export type DeleverageOrder = "tradingFirst" | "lendingFirst";

/** The band for the trading venue, as equity / maintenance. */
export interface TradingBand {
  /** Below this the account tops up margin (or reduces positions). */
  readonly min: Bps;
  /** Top-ups and reductions aim here; transfers out never go below it. */
  readonly target: Bps;
  /** Above this, excess margin may return to the lending venue. */
  readonly max: Bps;
}

/** The band for the lending venue, as debt / liquidation debt, plus the borrow cap. */
export interface LendingBand {
  /** Repayments aim here. */
  readonly target: Bps;
  /** Above this the account repays debt (or reduces). */
  readonly trigger: Bps;
  /** Hard cap on debt as LTV of collateral; never borrow above it, even to protect. */
  readonly borrowCapLtv: Bps;
}

/** Owner settings that drive every automatic decision. */
export interface Settings {
  readonly mode: Mode;
  readonly trading: TradingBand;
  readonly lending: LendingBand;
  /** The smallest excess worth moving back from the trading venue (withdrawals cost a fee). */
  readonly returnThreshold: Usd;
  /** Slippage assumed and allowed for automatic reductions and swaps. */
  readonly maxSlippage: Bps;
  readonly deleverageOrder: DeleverageOrder;
}

/** What the account should do now. */
export type Action =
  /** Everything is within its band. */
  | { readonly kind: "none" }
  /** Borrow `amount` on the lending venue and deposit it as trading margin. */
  | { readonly kind: "topUpTrading"; readonly amount: Usd }
  /** Withdraw `amount` of free trading margin and repay lending debt. */
  | { readonly kind: "repayLending"; readonly amount: Usd }
  /** Withdraw `amount` of excess trading margin and repay lending debt. */
  | { readonly kind: "returnExcess"; readonly amount: Usd }
  /** Close `fraction` of every trading position (reduce-only). */
  | { readonly kind: "reduceTrading"; readonly fraction: Bps }
  /** Sell collateral worth `collateral` and repay debt with the proceeds. */
  | { readonly kind: "reduceLending"; readonly collateral: Usd }
  /** A venue is in danger and nothing the account can do helps: alert the owner. */
  | { readonly kind: "noRemedy" };

/** Why the rule could not compute a result. */
export type MathErrorCode = "overflow" | "invalidDivisor" | "negativeValue" | "invalidSettings";

/** Why settings are inconsistent. */
export type SettingsErrorCode =
  /** The trading band must satisfy 100% < min < target < max. */
  | "tradingBand"
  /** The lending band must satisfy 0 < target < trigger < 100%. */
  | "lendingBand"
  /** The borrow cap LTV must be in (0, 100%). */
  | "borrowCap"
  /** The maximum slippage is above the allowed ceiling. */
  | "slippage"
  /** The return threshold must not be negative. */
  | "returnThreshold";
