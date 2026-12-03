/**
 * The Ballast decision rule for TypeScript: the Rust crate `ballast-math` compiled to
 * WebAssembly (ADR 0002), so the keeper, the SDK and the app decide exactly as the
 * program does.
 *
 * ```ts
 * const math = await loadBallastMath();
 * const action = math.decide(portfolio, settings);
 * const after = math.simulate(portfolio, action, settings);
 * ```
 */
export { BallastMathError } from "./errors.js";
export { type BallastMath, loadBallastMath } from "./module.js";
export type {
  Action,
  Bps,
  DeleverageOrder,
  LendingBand,
  LendingHealth,
  MathErrorCode,
  Mode,
  Portfolio,
  Settings,
  SettingsErrorCode,
  TradingBand,
  TradingHealth,
  Usd,
} from "./types.js";
