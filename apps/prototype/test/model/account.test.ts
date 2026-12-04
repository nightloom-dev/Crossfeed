import { type BallastMath, loadBallastMath, type Portfolio, type Settings } from "@ballast/math";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Account,
  closePositions,
  execute,
  hedgeRatio,
  kaminoLiquidatable,
  lending,
  liquidateKamino,
  liquidatePhoenix,
  netValue,
  open,
  phoenixLiquidatable,
  portfolio,
  positionPnl,
  trading,
} from "../../src/model/account.js";
import { aloneHeadroom } from "../../src/model/headroom.js";
import {
  ASSETS,
  DEFAULT_SETTINGS,
  jlpBasket,
  jlpPrice,
  movePrices,
  OPENING,
  OPENING_PRICES,
  PHOENIX,
  type Prices,
} from "../../src/model/market.js";
import { ratioBps } from "../../src/model/num.js";

let math: BallastMath;
beforeAll(async () => {
  math = await loadBallastMath();
});

const jlp = jlpBasket(OPENING_PRICES);
const opened = open(OPENING, jlp, OPENING_PRICES);

describe("opening the strategy", () => {
  it("puts 2× the capital in JLP and borrows the rest and the margin", () => {
    const { lending: l, trading: t } = portfolio(opened, jlp, OPENING_PRICES);
    expect(l.collateral).toBeGreaterThan(OPENING.capital * 2n - 2n);
    expect(l.collateral).toBeLessThanOrEqual(OPENING.capital * 2n);
    expect(opened.debt).toBe(OPENING.capital + opened.margin);
    expect(t.equity).toBe(opened.margin);
  });

  it("opens Phoenix at the margin level asked for", () => {
    const t = trading(opened, OPENING_PRICES);
    const level = ratioBps(t.equity, t.maintenance);
    expect(level).toBeGreaterThanOrEqual(OPENING.marginRatio);
    expect(level).toBeLessThan(OPENING.marginRatio + 10n);
  });

  it("hedges all of JLP's crypto, so it starts worth its capital", () => {
    expect(hedgeRatio(opened, jlp, OPENING_PRICES)).toBe(10_000n);
    const value = netValue(opened, jlp, OPENING_PRICES);
    expect(value).toBeLessThanOrEqual(OPENING.capital);
    expect(value).toBeGreaterThan(OPENING.capital - 10n);
  });

  it("stays worth its capital when crypto moves: the hedge is neutral", () => {
    for (const move of [-5_000, -1_000, 1_000, 5_000]) {
      const value = netValue(opened, jlp, movePrices(OPENING_PRICES, move));
      // JLP's price is whole micro-dollars, so ~11 500 JLP round to a cent or so.
      expect(value - OPENING.capital).toBeGreaterThan(-20_000n);
      expect(value - OPENING.capital).toBeLessThan(20_000n);
    }
  });

  it("refuses a loan above Kamino's maximum LTV", () => {
    expect(() => open({ ...OPENING, jlpLeverage: 60_000n }, jlp, OPENING_PRICES)).toThrow(
      /maximum LTV/u,
    );
  });
});

describe("Phoenix's margin", () => {
  it("requires 4% of SOL and ETH notional, 2.5% of BTC, and half of that to maintain", () => {
    const t = trading(opened, OPENING_PRICES);
    let initial = 0;
    for (const asset of ASSETS) {
      const notional =
        (Number(-opened.positions[asset].size) / 1e9) * (Number(OPENING_PRICES[asset]) / 1e6);
      initial += (notional * Number(PHOENIX.initial[asset])) / 10_000;
    }
    expect(Number(t.initial) / 1e6).toBeCloseTo(initial, 4);
    expect(Number(t.maintenance) / 1e6).toBeCloseTo(initial / 2, 4);
  });

  it("lets withdraw only 70% of unrealized profit above initial margin", () => {
    const down = movePrices(OPENING_PRICES, -1_000);
    const t = trading(opened, down);
    const counted = ASSETS.reduce((sum, asset) => {
      const pnl = positionPnl(opened, down)[asset];
      return sum + (pnl > 0n ? (pnl * 7_000n) / 10_000n : pnl);
    }, 0n);
    expect(t.withdrawable).toBe(opened.margin + counted - t.initial);
    expect(t.withdrawable).toBeLessThan(t.equity - t.initial);
  });
});

/** Both venues after executing what the rule decides, next to the rule's own preview. */
function transition(account: Account, prices: Prices, settings: Settings = DEFAULT_SETTINGS) {
  const before = portfolio(account, jlp, prices);
  const action = math.decide(before, settings);
  const done = execute(account, action, jlp, prices);
  return {
    action,
    model: portfolio(done.account, jlp, prices),
    rule: math.simulate(before, action, settings),
  };
}

/** Every value of two portfolios, side by side. */
function differences(model: Portfolio, rule: Portfolio): bigint[] {
  return [
    model.lending.collateral - rule.lending.collateral,
    model.lending.debt - rule.lending.debt,
    model.lending.allowedDebt - rule.lending.allowedDebt,
    model.lending.liquidationDebt - rule.lending.liquidationDebt,
    model.trading.equity - rule.trading.equity,
    model.trading.maintenance - rule.trading.maintenance,
    model.trading.initial - rule.trading.initial,
    model.trading.notional - rule.trading.notional,
    model.trading.withdrawable - rule.trading.withdrawable,
  ];
}

describe("executing the rule's actions", () => {
  it("tops up Phoenix from Kamino exactly as the rule previews", () => {
    const { action, model, rule } = transition(opened, movePrices(OPENING_PRICES, 700));
    expect(action.kind).toBe("topUpTrading");
    expect(model).toEqual(rule);
  });

  it("returns excess margin exactly as the rule previews", () => {
    const { action, model, rule } = transition(opened, movePrices(OPENING_PRICES, -1_000));
    expect(action.kind).toBe("returnExcess");
    expect(model).toEqual(rule);
  });

  it("repays Kamino from free margin exactly as the rule previews", () => {
    const { action, model, rule } = transition(opened, movePrices(OPENING_PRICES, -3_000));
    expect(action.kind).toBe("repayLending");
    expect(model).toEqual(rule);
  });

  it("closes part of the hedge as the rule previews, to rounding", () => {
    // Phoenix below its minimum while Kamino is at the trigger: nothing left to borrow.
    const prices = movePrices(OPENING_PRICES, 700);
    const atTrigger = (lending(opened, jlp, prices).liquidationDebt * 8_500n) / 10_000n;
    const { action, model, rule } = transition({ ...opened, debt: atTrigger }, prices);
    expect(action.kind).toBe("reduceTrading");
    // Phoenix closes whole billionths of a token in each market, and a billionth of a
    // BTC is worth about 100 micro-dollars; the rule scales the whole account at once.
    for (const difference of differences(model, rule)) {
      expect(difference < 0n ? -difference : difference).toBeLessThanOrEqual(200n);
    }
  });

  it("sells collateral as the rule previews, to rounding", () => {
    // Kamino above its trigger with no free margin, and collateral first.
    const prices = OPENING_PRICES;
    const above = (lending(opened, jlp, prices).liquidationDebt * 9_000n) / 10_000n;
    const settings: Settings = { ...DEFAULT_SETTINGS, deleverageOrder: "lendingFirst" };
    const { action, model, rule } = transition({ ...opened, debt: above }, prices, settings);
    expect(action.kind).toBe("reduceLending");
    for (const difference of differences(model, rule)) {
      expect(difference < 0n ? -difference : difference).toBeLessThanOrEqual(5n);
    }
  });

  it("refuses to withdraw more than Phoenix allows", () => {
    const limit = trading(opened, OPENING_PRICES).withdrawable;
    expect(() =>
      execute(opened, { kind: "returnExcess", amount: limit + 1n }, jlp, OPENING_PRICES),
    ).toThrow(RangeError);
  });
});

describe("liquidations", () => {
  it("start where the closed-form thresholds put them", () => {
    const { kamino, phoenix } = aloneHeadroom(opened, jlp, OPENING_PRICES);

    // Kamino: debt = 85% of collateral, with JLP's price linear in the move.
    const price = Number(jlpPrice(jlp, OPENING_PRICES));
    const stable = Number(jlp.stable);
    const atLiquidation = (Number(opened.debt) * 1e9) / (0.85 * Number(opened.jlp));
    const kaminoMove = ((atLiquidation - stable) / (price - stable) - 1) * 10_000;
    expect(kamino).not.toBeNull();
    expect(Math.abs((kamino ?? 0) - kaminoMove)).toBeLessThanOrEqual(1);

    // Phoenix: equity, linear in the move, meets maintenance, proportional to it.
    const t = trading(opened, OPENING_PRICES);
    const slope = ASSETS.reduce(
      (sum, asset) =>
        sum + (Number(opened.positions[asset].size) * Number(OPENING_PRICES[asset])) / 1e15,
      0,
    );
    const equity = Number(t.equity) / 1e6;
    const maintenance = Number(t.maintenance) / 1e6;
    const phoenixMove = ((equity - maintenance) / (maintenance - slope)) * 10_000;
    expect(phoenix).not.toBeNull();
    expect(Math.abs((phoenix ?? 0) - phoenixMove)).toBeLessThanOrEqual(1);
  });

  it("let Kamino's liquidators repay debt with a bonus until the loan is healthy", () => {
    const prices = movePrices(OPENING_PRICES, -5_000);
    expect(kaminoLiquidatable(opened, jlp, prices)).toBe(true);
    const { account, liquidation } = liquidateKamino(opened, jlp, prices);
    expect(kaminoLiquidatable(account, jlp, prices)).toBe(false);
    expect(liquidation.calls).toBeGreaterThan(0);
    expect(liquidation.seized).toBeGreaterThan(liquidation.repaid);
    expect(opened.debt - account.debt).toBe(liquidation.repaid);
  });

  it("let Phoenix close every position below maintenance", () => {
    const prices = movePrices(OPENING_PRICES, 2_000);
    expect(phoenixLiquidatable(opened, prices)).toBe(true);
    const { account, closed } = liquidatePhoenix(opened, prices);
    expect(trading(account, prices).notional).toBe(0n);
    expect(closed.notional).toBe(trading(opened, prices).notional);
    // The loss leaves equity below zero, but nothing is left to liquidate.
    expect(trading(account, prices).equity).toBeLessThan(0n);
    expect(phoenixLiquidatable(account, prices)).toBe(false);
  });

  it("closing positions realizes their PnL into the margin, less the trade cost", () => {
    const prices = movePrices(OPENING_PRICES, -1_000);
    const before = trading(opened, prices);
    const { account, closed } = closePositions(opened, 10_000n, prices);
    expect(account.margin).toBe(before.equity - closed.cost);
    expect(closed.cost).toBe((closed.notional * 50n + 9_999n) / 10_000n);
  });
});
