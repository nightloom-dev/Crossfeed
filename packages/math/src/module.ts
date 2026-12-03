import {
  ABI_VERSION,
  check,
  readAction,
  readPortfolio,
  SLOT,
  validation,
  writeAction,
  writePortfolio,
  writeSettings,
} from "./abi.js";
import { WASM_BASE64 } from "./generated/wasm.js";
import type { Action, Portfolio, Settings, SettingsErrorCode } from "./types.js";

/** The decision rule, exactly as the program runs it. */
export interface BallastMath {
  /**
   * Decides the next action for a portfolio.
   * @throws {BallastMathError} if the portfolio or settings are invalid, or a value is extreme.
   * @throws {RangeError | TypeError} if a value cannot be represented (see `Usd`, `Bps`).
   */
  decide(portfolio: Portfolio, settings: Settings): Action;
  /**
   * The expected effect of an action: the "before → after" preview. An estimate with
   * conservative rounding; the program checks real venue state after acting.
   * @throws {BallastMathError} if the action is larger than what it moves, or a value is invalid.
   */
  simulate(portfolio: Portfolio, action: Action, settings: Settings): Portfolio;
  /** The first inconsistency in the settings, or `undefined` if they are valid. */
  validateSettings(settings: Settings): SettingsErrorCode | undefined;
  /**
   * Whether moving from `current` to `next` increases risk in any respect, so the
   * change waits for the timelock. Deliberately conservative.
   */
  isRiskIncrease(current: Settings, next: Settings): boolean;
}

/** What the module exports (`crates/ballast-math-wasm`). */
interface Exports {
  readonly memory: { readonly buffer: ArrayBuffer };
  ballast_abi_version(): number;
  ballast_slots(): number;
  ballast_decide(): number;
  ballast_simulate(): number;
  ballast_validate(): number;
  ballast_is_risk_increase(): number;
}

const FUNCTIONS = [
  "ballast_abi_version",
  "ballast_slots",
  "ballast_decide",
  "ballast_simulate",
  "ballast_validate",
  "ballast_is_risk_increase",
] as const;

/**
 * The globals this package uses. Node, browsers, Deno and Bun all provide them, but
 * TypeScript's ES libraries do not declare them, and this package must not depend on
 * the DOM or Node typings.
 */
interface Host {
  readonly WebAssembly: {
    instantiate(
      bytes: Uint8Array,
      imports: object,
    ): Promise<{ readonly instance: { readonly exports: Readonly<Record<string, unknown>> } }>;
  };
  atob(base64: string): string;
}

const host = globalThis as unknown as Host;

let loading: Promise<BallastMath> | undefined;

/**
 * Loads the decision rule. The module is compiled once per realm (main thread or
 * worker), and every call returns the same instance.
 */
export function loadBallastMath(): Promise<BallastMath> {
  loading ??= instantiate().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

async function instantiate(): Promise<BallastMath> {
  const bytes = Uint8Array.from(host.atob(WASM_BASE64), (char) => char.charCodeAt(0));
  const { instance } = await host.WebAssembly.instantiate(bytes, {});
  const exports = exportsOf(instance.exports);
  const version = exports.ballast_abi_version();
  if (version !== ABI_VERSION) {
    throw new Error(
      `the WebAssembly module speaks ABI ${version}, @ballast/math speaks ${ABI_VERSION}: run \`make wasm\``,
    );
  }
  return bind(exports);
}

function exportsOf(raw: Readonly<Record<string, unknown>>): Exports {
  for (const name of FUNCTIONS) {
    if (typeof raw[name] !== "function") {
      throw new Error(`the WebAssembly module does not export ${name}`);
    }
  }
  const { memory } = raw;
  if (typeof memory !== "object" || memory === null || !("buffer" in memory)) {
    throw new Error("the WebAssembly module does not export its memory");
  }
  return raw as unknown as Exports;
}

/**
 * The rule over one instance. Each method writes its inputs, calls the module and
 * reads the outputs synchronously, so calls never interleave. The methods do not use
 * `this` and may be passed around on their own.
 */
function bind(exports: Exports): BallastMath {
  const address = exports.ballast_slots();
  // A fresh view per call: cheap, and correct even if the memory were ever replaced.
  const slots = () => new BigInt64Array(exports.memory.buffer, address, SLOT.count);

  return Object.freeze({
    decide(portfolio: Portfolio, settings: Settings): Action {
      const io = slots();
      writePortfolio(io, SLOT.portfolio, portfolio);
      writeSettings(io, SLOT.settings, settings);
      check(exports.ballast_decide());
      return readAction(io, SLOT.action);
    },

    simulate(portfolio: Portfolio, action: Action, settings: Settings): Portfolio {
      const io = slots();
      writePortfolio(io, SLOT.portfolio, portfolio);
      writeAction(io, SLOT.action, action);
      writeSettings(io, SLOT.settings, settings);
      check(exports.ballast_simulate());
      return readPortfolio(io, SLOT.portfolioAfter);
    },

    validateSettings(settings: Settings): SettingsErrorCode | undefined {
      writeSettings(slots(), SLOT.settings, settings);
      return validation(exports.ballast_validate());
    },

    isRiskIncrease(current: Settings, next: Settings): boolean {
      const io = slots();
      writeSettings(io, SLOT.settings, current);
      writeSettings(io, SLOT.nextSettings, next);
      return check(exports.ballast_is_risk_increase()) === 1;
    },
  });
}
