import { describe, expect, it } from "vitest";
import {
  type Action,
  BallastMathError,
  loadBallastMath,
  type Portfolio,
  type Settings,
} from "../src/index.js";

const math = await loadBallastMath();

/** Dollars and cents to micro-dollars. */
const usd = (dollars: number, cents = 0) => BigInt(dollars * 100 + cents) * 10_000n;

/** The settings of the scenario tests in `ballast-math`. */
const settings: Settings = {
  mode: "protect",
  trading: { min: 13_000, target: 15_000, max: 20_000 },
  lending: { target: 7_000, trigger: 8_500, borrowCapLtv: 5_000 },
  returnThreshold: usd(500),
  maxSlippage: 50,
  deleverageOrder: "tradingFirst",
};

/** Scenario S4: SOL rallied, the short lost, Phoenix margin is at 124% (below 130%). */
const rally: Portfolio = {
  lending: {
    collateral: usd(10_650),
    debt: usd(1_000),
    allowedDebt: usd(7_135, 50),
    liquidationDebt: usd(8_520),
  },
  trading: {
    equity: usd(350),
    maintenance: usd(282, 50),
    initial: usd(565),
    notional: usd(5_650),
    withdrawable: 0n,
  },
};

describe("loadBallastMath", () => {
  it("returns one shared instance", async () => {
    expect(await loadBallastMath()).toBe(math);
  });

  it("gives methods that work on their own", () => {
    const { decide } = math;
    expect(decide(rally, settings).kind).toBe("topUpTrading");
  });
});

describe("decide and simulate", () => {
  it("top up the hedge to the target in scenario S4", () => {
    const action = math.decide(rally, settings);
    // 150% × 282.50 = 423.75; 423.75 − 350.00 = 73.75
    expect(action).toEqual({ kind: "topUpTrading", amount: usd(73, 75) });

    const after = math.simulate(rally, action, settings);
    expect(after.lending.debt).toBe(usd(1_073, 75));
    expect(after.trading.equity).toBe(usd(423, 75));
    expect(after.trading.withdrawable).toBe(usd(73, 75));
    expect(math.decide(after, settings)).toEqual({ kind: "none" });
  });

  it("carry money above 2^53 exactly", () => {
    const huge = 2n ** 62n + 1n;
    const big: Portfolio = {
      lending: { ...rally.lending, collateral: huge },
      trading: rally.trading,
    };
    const after = math.simulate(big, { kind: "none" }, settings);
    expect(after.lending.collateral).toBe(huge);
  });

  it("are deterministic", () => {
    const first = math.decide(rally, settings);
    for (let i = 0; i < 1_000; i++) {
      expect(math.decide(rally, settings)).toEqual(first);
    }
  });
});

describe("errors", () => {
  it("are BallastMathError with the code of the Rust error", () => {
    const negative = { ...rally, lending: { ...rally.lending, debt: -1n } };
    const error = catchError(() => math.decide(negative, settings));
    expect(error).toBeInstanceOf(BallastMathError);
    expect(error).toMatchObject({
      name: "BallastMathError",
      code: "negativeValue",
      settingsError: undefined,
      message: "negative value where only non-negative is allowed",
    });
  });

  it("name the inconsistency in settings", () => {
    const bad: Settings = { ...settings, trading: { ...settings.trading, target: 13_000 } };
    expect(catchError(() => math.decide(rally, bad))).toMatchObject({
      code: "invalidSettings",
      settingsError: "tradingBand",
      message: "invalid settings: trading band must satisfy 100% < min < target < max",
    });
    expect(math.validateSettings(bad)).toBe("tradingBand");
    expect(math.validateSettings(settings)).toBeUndefined();
  });

  it("come from simulate when an action is larger than what it moves", () => {
    const repay: Action = { kind: "repayLending", amount: usd(1_000, 1) };
    expect(catchError(() => math.simulate(rally, repay, settings))).toMatchObject({
      code: "negativeValue",
    });
  });
});

describe("values that cannot be represented", () => {
  const withCollateral = (collateral: unknown): Portfolio =>
    ({ ...rally, lending: { ...rally.lending, collateral } }) as Portfolio;

  it.each([
    ["above 64 bits", 2n ** 63n],
    ["below 64 bits", -(2n ** 63n) - 1n],
    ["a number", 1_000_000],
    ["a string", "1000000"],
  ])("money %s is a RangeError", (_, value) => {
    expect(() => math.decide(withCollateral(value), settings)).toThrow(
      new RangeError(
        `lending.collateral must be a bigint of micro-dollars within 64 bits, got ${String(value)}`,
      ),
    );
  });

  it("money at the 64-bit limits is accepted", () => {
    for (const value of [2n ** 63n - 1n, -(2n ** 63n)]) {
      expect(() => math.simulate(withCollateral(value), { kind: "none" }, settings)).not.toThrow(
        RangeError,
      );
    }
  });

  it.each([-1, 0.5, 2 ** 32, Number.NaN, Number.POSITIVE_INFINITY])(
    "basis points %s are a RangeError",
    (value) => {
      const bad = { ...settings, maxSlippage: value };
      expect(() => math.validateSettings(bad)).toThrow(RangeError);
      const cut: Action = { kind: "reduceTrading", fraction: value };
      expect(() => math.simulate(rally, cut, settings)).toThrow(RangeError);
    },
  );

  it("an unknown mode, order or action kind is a TypeError", () => {
    const mode = { ...settings, mode: "auto" } as unknown as Settings;
    const order = { ...settings, deleverageOrder: "both" } as unknown as Settings;
    const action = { kind: "hedge" } as unknown as Action;
    expect(() => math.validateSettings(mode)).toThrow(
      new TypeError("mode must be one of off, warnOnly, protect, got auto"),
    );
    expect(() => math.isRiskIncrease(settings, order)).toThrow(TypeError);
    expect(() => math.simulate(rally, action, settings)).toThrow(
      new TypeError("unknown action kind hedge"),
    );
  });
});

describe("isRiskIncrease", () => {
  it("is true only for changes that loosen protection", () => {
    expect(math.isRiskIncrease(settings, settings)).toBe(false);
    const looser = { ...settings, lending: { ...settings.lending, trigger: 9_000 } };
    expect(math.isRiskIncrease(settings, looser)).toBe(true);
    expect(math.isRiskIncrease(looser, settings)).toBe(false);
  });
});

function catchError(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}
