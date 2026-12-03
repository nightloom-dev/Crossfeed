/**
 * The golden vectors of `crates/ballast-math/tests/vectors.rs`: inputs and the results
 * of the native Rust code. The WebAssembly build must reproduce every one exactly.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type Action,
  BallastMathError,
  loadBallastMath,
  type Portfolio,
  type Settings,
  type SettingsErrorCode,
} from "../src/index.js";

interface ErrorJson {
  readonly code: string;
  readonly settingsError?: string;
}

type Result<T> = { readonly ok: T } | { readonly error: ErrorJson };

interface Vectors {
  readonly decide: readonly {
    readonly case: string;
    readonly portfolio: Portfolio;
    readonly settings: Settings;
    readonly result: Result<Action>;
  }[];
  readonly simulate: readonly {
    readonly case: string;
    readonly portfolio: Portfolio;
    readonly action: Action;
    readonly settings: Settings;
    readonly result: Result<Portfolio>;
  }[];
  readonly validate: readonly {
    readonly case: string;
    readonly settings: Settings;
    readonly result: SettingsErrorCode | null;
  }[];
  readonly riskIncrease: readonly {
    readonly case: string;
    readonly current: Settings;
    readonly next: Settings;
    readonly result: boolean;
  }[];
}

const file = new URL("../../../crates/ballast-math/vectors/decisions.json", import.meta.url);

// Money is written as decimal strings (JSON numbers lose precision above 2^53), and
// every other string in the file is a name, so digits alone mean micro-dollars.
const vectors = JSON.parse(readFileSync(file, "utf8"), (_key, value: unknown) =>
  typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : value,
) as Vectors;

const math = await loadBallastMath();

/** What a call returned, in the shape of the vectors. */
function outcome<T>(call: () => T): Result<T> {
  try {
    return { ok: call() };
  } catch (error) {
    if (!(error instanceof BallastMathError)) {
      throw error;
    }
    const { code, settingsError } = error;
    return { error: settingsError === undefined ? { code } : { code, settingsError } };
  }
}

describe("golden vectors", () => {
  it.each(vectors.decide)("decide: $case", (v) => {
    expect(outcome(() => math.decide(v.portfolio, v.settings))).toEqual(v.result);
  });

  it.each(vectors.simulate)("simulate: $case", (v) => {
    expect(outcome(() => math.simulate(v.portfolio, v.action, v.settings))).toEqual(v.result);
  });

  it.each(vectors.validate)("validate: $case", (v) => {
    expect(math.validateSettings(v.settings) ?? null).toBe(v.result);
  });

  it.each(vectors.riskIncrease)("risk increase: $case", (v) => {
    expect(math.isRiskIncrease(v.current, v.next)).toBe(v.result);
  });

  it("cover every action and every error", () => {
    const results = [...vectors.decide, ...vectors.simulate].map((v) => v.result);
    const kinds = new Set(
      vectors.decide.flatMap((v) => ("ok" in v.result ? [v.result.ok.kind] : [])),
    );
    const errors = new Set(results.flatMap((r) => ("error" in r ? [r.error.code] : [])));
    const settingsErrors = new Set(vectors.validate.map((v) => v.result));
    expect([...kinds].sort()).toEqual([
      "noRemedy",
      "none",
      "reduceLending",
      "reduceTrading",
      "repayLending",
      "returnExcess",
      "topUpTrading",
    ]);
    expect([...errors].sort()).toEqual([
      "invalidDivisor",
      "invalidSettings",
      "negativeValue",
      "overflow",
    ]);
    expect(settingsErrors.size).toBe(6); // five errors and null
    expect(new Set(vectors.riskIncrease.map((v) => v.result)).size).toBe(2);
  });
});
