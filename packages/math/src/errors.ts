import type { MathErrorCode, SettingsErrorCode } from "./types.js";

// The messages of the Rust crate, so logs read the same on every side.
const MESSAGES: Readonly<Record<MathErrorCode, string>> = {
  overflow: "arithmetic overflow",
  invalidDivisor: "division by a non-positive value",
  negativeValue: "negative value where only non-negative is allowed",
  invalidSettings: "invalid settings",
};

const SETTINGS_MESSAGES: Readonly<Record<SettingsErrorCode, string>> = {
  tradingBand: "trading band must satisfy 100% < min < target < max",
  lendingBand: "lending band must satisfy 0 < target < trigger < 100%",
  borrowCap: "borrow cap LTV must be between 0% and 100%",
  slippage: "maximum slippage is too high",
  returnThreshold: "return threshold must not be negative",
};

/** The rule could not compute a result (the Rust `MathError`). */
export class BallastMathError extends Error {
  override readonly name = "BallastMathError";
  /** What went wrong. */
  readonly code: MathErrorCode;
  /** Which inconsistency, when `code` is `invalidSettings`. */
  readonly settingsError: SettingsErrorCode | undefined;

  constructor(code: MathErrorCode, settingsError?: SettingsErrorCode) {
    const detail = settingsError === undefined ? "" : `: ${SETTINGS_MESSAGES[settingsError]}`;
    super(`${MESSAGES[code]}${detail}`);
    this.code = code;
    this.settingsError = settingsError;
  }
}
