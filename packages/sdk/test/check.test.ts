/**
 * The wallet check: Phoenix's API read through a fake `fetch`, Kamino's valuation
 * helpers, and the check on positions built by hand. Nothing here touches the network.
 */
import { loadBallastMath } from "@ballast/math";
import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  checkWallet,
  decimalToMicros,
  fetchPhoenixTrader,
  type KaminoReserve,
  kaminoOwed,
  kaminoRedeemable,
  type PhoenixMarketInfo,
  type PhoenixTrader,
  type WalletPositions,
} from "../src/index.js";
import { FEB_2026_LEVELS } from "../src/risk/feb2026.generated.js";
import {
  ASSETS,
  HEDGED_JLP,
  JLP_PRICE,
  jlpBasket,
  NANO,
  OPENING_PRICES,
  open,
} from "../src/risk/index.js";

const WALLET = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const SF = 1n << 60n;
const math = await loadBallastMath();

describe("decimalToMicros", () => {
  it.each([
    ["89.66", 89_660_000n],
    ["0.1396", 139_600n],
    ["-1.5", -1_500_000n],
    ["1.1234567", 1_123_456n],
    ["52183", 52_183_000_000n],
  ])("%s is %s millionths", (decimal, micros) => {
    expect(decimalToMicros(decimal)).toBe(micros);
  });

  it("refuses what is not a decimal", () => {
    expect(() => decimalToMicros("1e5")).toThrow(TypeError);
  });
});

describe("fetchPhoenixTrader", () => {
  const amount = (value: number, decimals = 6) => ({ value, decimals });
  const state = {
    authority: WALLET,
    traderPdaIndex: 0,
    slot: 477_000_000,
    snapshot: {
      subaccounts: [
        {
          subaccountIndex: 0,
          collateral: "1500000000",
          positions: [
            { symbol: "SOL", basePositionLots: "-1250", entryPriceUsd: "66.4" },
            { symbol: "BTC", basePositionLots: "3", entryPriceUsd: "52000" },
          ],
          margin: {
            effectiveCollateral: amount(1_480_000_000),
            maintenanceMargin: amount(40_000_000),
            riskTier: "safe",
            positions: {
              SOL: { liquidationPrice: amount(9_012, 2) },
              BTC: { liquidationPrice: amount(-1, 0) },
            },
          },
        },
        { subaccountIndex: 2, collateral: "0", positions: [], marginError: "stale" },
      ],
    },
  };
  const fetch = (async (url: string) => {
    expect(url).toBe(`https://example.test/v1/trader/state/${WALLET}`);
    return new Response(JSON.stringify(state));
  }) as typeof globalThis.fetch;

  it("reads positions, collateral and Phoenix's margin view in micro-dollars", async () => {
    const trader = await fetchPhoenixTrader(WALLET, { url: "https://example.test", fetch });
    expect(trader).toEqual({
      slot: 477_000_000n,
      subaccounts: [
        {
          index: 0,
          collateral: 1_500_000_000n,
          positions: [
            {
              symbol: "SOL",
              baseLots: -1250n,
              entryPrice: 66_400_000n,
              liquidationPrice: 90_120_000n,
            },
            { symbol: "BTC", baseLots: 3n, entryPrice: 52_000_000_000n, liquidationPrice: null },
          ],
          margin: {
            effectiveCollateral: 1_480_000_000n,
            maintenance: 40_000_000n,
            riskTier: "safe",
          },
        },
        { index: 2, collateral: 0n, positions: [], margin: null },
      ],
    });
  });

  it("fails on an HTTP error", async () => {
    const failing = (async () => new Response("", { status: 503 })) as typeof globalThis.fetch;
    await expect(fetchPhoenixTrader(WALLET, { fetch: failing })).rejects.toThrow("HTTP 503");
  });
});

describe("Kamino valuation", () => {
  const reserve = (fields: Partial<KaminoReserve>) => fields as KaminoReserve;

  it("redeems collateral at the reserve's exchange rate, rounding down", () => {
    expect(kaminoRedeemable(reserve({ collateralMintTotalSupply: 0n }), 7n)).toBe(7n);
    const rate = reserve({ collateralMintTotalSupply: 200n, totalSupplySf: 301n * SF });
    expect(kaminoRedeemable(rate, 100n)).toBe(150n);
  });

  it("grows a borrow by the interest accrued since the obligation's refresh, rounding up", () => {
    const borrow = { reserve: WALLET, amountSf: 1_000n * SF, cumulativeBorrowRateBsf: 10n * SF };
    expect(kaminoOwed(borrow, reserve({ cumulativeBorrowRateBsf: 11n * SF }))).toBe(1_100n);
    expect(kaminoOwed(borrow, reserve({ cumulativeBorrowRateBsf: 10n * SF + 1n }))).toBe(1_001n);
  });
});

describe("checkWallet", () => {
  const prices = OPENING_PRICES;
  const jlp = jlpBasket(prices);
  const markets: ReadonlyMap<string, PhoenixMarketInfo> = new Map<string, PhoenixMarketInfo>(
    (
      [
        ["SOL", 2],
        ["ETH", 3],
        ["BTC", 4],
        ["AAVE", 2],
      ] as const
    ).map(([symbol, baseLotsDecimals]) => [symbol, { symbol, baseLotsDecimals, markPrice: 0n }]),
  );
  /** `dollars` of JLP against `debt` dollars of USDC. */
  const kamino = (dollars: bigint, debt: bigint, jlpOnly = true) => ({
    address: WALLET,
    jlp: jlpOnly ? (dollars * 1_000_000n * NANO) / JLP_PRICE : null,
    collateralValue: dollars * 1_000_000n,
    debt: debt * 1_000_000n,
  });
  const noTrader: PhoenixTrader = { slot: 0n, subaccounts: [] };
  const wallet = ({
    kamino = [],
    phoenix = noTrader,
  }: {
    readonly kamino?: WalletPositions["kamino"];
    readonly phoenix?: PhoenixTrader;
  }): WalletPositions => ({ wallet: WALLET, kamino, phoenix, markets, prices, jlp });

  it("finds where Kamino liquidates leveraged JLP and estimates the hedged strategy", () => {
    const check = checkWallet(wallet({ kamino: [kamino(20_000n, 10_000n)] }), math);
    // 50% LTV reaches 85% when JLP loses 41%; crypto is 62% of JLP, so crypto falls ~66%.
    expect(check.kaminoAlone[0]).toBeLessThan(-6_000);
    expect(check.kaminoAlone[0]).toBeGreaterThan(-7_000);
    expect(check.phoenixAlone).toBeNull();
    // What Crossfeed opens today: Hedged JLP at 1× on the same capital, hedged, and no move
    // within the search puts it at risk.
    expect(check.withBallast).toMatchObject({
      capital: 10_000_000_000n,
      reduced: true,
      risk: { headroom: { down: null, up: null } },
    });
    expect(check.withBallast?.jlp).toBeLessThanOrEqual(10_000_000_000n);
    expect(check.withBallast?.jlp).toBeGreaterThan(9_990_000_000n);
  });

  it("prices each obligation alone and merges them for the estimate", () => {
    const check = checkWallet(
      wallet({
        kamino: [kamino(20_000n, 10_000n), kamino(5_000n, 4_000n), kamino(1_000n, 0n, false)],
      }),
      math,
    );
    expect(check.kaminoAlone).toHaveLength(3);
    expect(check.kaminoAlone[1]).toBeGreaterThan(check.kaminoAlone[0] as number);
    expect(check.kaminoAlone[2]).toBeNull();
    // $25 000 of JLP against $14 000: the obligation of other collateral is left out.
    expect(check.withBallast?.capital).toBe(11_000_000_000n);
  });

  it("gives no estimate without a loan against JLP", () => {
    expect(checkWallet(wallet({}), math).withBallast).toBeNull();
    expect(checkWallet(wallet({ kamino: [kamino(20_000n, 0n)] }), math).withBallast).toBeNull();
  });

  it("estimates Hedged JLP at 1× with its own settings, whatever the wallet's leverage", () => {
    const estimate = checkWallet(wallet({ kamino: [kamino(20_000n, 16_500n)] }), math).withBallast;
    expect(estimate).toMatchObject({ capital: 3_500_000_000n, reduced: true });
    // The capital in JLP, where the wallet holds 5.7×; Kamino lends only the hedge's margin.
    expect(estimate?.jlp).toBeGreaterThan(3_490_000_000n);
    expect(estimate?.jlp).toBeLessThanOrEqual(3_500_000_000n);
    expect(estimate?.debt).toBeLessThan(1_000_000_000n);
    expect(estimate?.risk.headroom.up ?? 10_000).toBeGreaterThan(5_000);
  });

  it("values the wallet, the strategy and unhedged JLP after a 30% fall", () => {
    const at = (debt: bigint) =>
      checkWallet(wallet({ kamino: [kamino(20_000n, debt)] }), math).withBallast;
    // 5.7×: Kamino liquidates the wallet before crypto has fallen 30%.
    const leveraged = at(16_500n);
    expect(leveraged?.fall.today).toBeNull();
    // Hedged, the account keeps its value; unhedged, JLP falls with its crypto (62% of it).
    const capital = leveraged?.capital ?? 0n;
    expect(leveraged?.fall.withBallast).toBeGreaterThan((capital * 95n) / 100n);
    expect(leveraged?.fall.unhedged).toBeLessThan((capital * 85n) / 100n);
    expect(leveraged?.fall.unhedged).toBeGreaterThan((capital * 78n) / 100n);
    // 2×: the wallet survives the fall, and loses more than its JLP does.
    const two = at(10_000n);
    expect(two?.fall.today).toBeGreaterThan(0n);
    expect(two?.fall.today).toBeLessThan(two?.fall.unhedged ?? 0n);
    // A year at the example rates: the hedge's funding makes up for the loan's interest.
    expect(two?.income.today).toBe(
      (20_000_000_000n * 15n) / 100n - (10_000_000_000n * 85n) / 1000n,
    );
    expect(two?.income.withBallast).toBeGreaterThan(((two?.capital ?? 0n) * 15n) / 100n);
  });

  it("counts a hedge held by hand as the wallet's own: what changes is the autopilot alone", () => {
    const capital = 20_000_000_000n;
    const opened = open({ ...HEDGED_JLP.opening, capital }, jlp, prices);
    const symbols = { sol: "SOL", eth: "ETH", btc: "BTC" } as const;
    const lots = (asset: (typeof ASSETS)[number]) =>
      opened.positions[asset].size /
      10n ** BigInt(9 - (markets.get(symbols[asset])?.baseLotsDecimals ?? 0));
    const hedged = (positions: PhoenixTrader["subaccounts"][number]["positions"]) =>
      checkWallet(
        wallet({
          kamino: [
            { address: WALLET, jlp: opened.jlp, collateralValue: capital, debt: opened.debt },
          ],
          phoenix: {
            slot: 0n,
            subaccounts: [{ index: 0, collateral: opened.margin, margin: null, positions }],
          },
        }),
        math,
      );
    const shorts = ASSETS.map((asset) => ({
      symbol: symbols[asset],
      baseLots: lots(asset),
      entryPrice: prices[asset],
      liquidationPrice: null,
    }));
    const check = hedged(shorts);
    // Alone, Phoenix liquidates the hedge on a rise that Kamino's collateral would cover.
    expect(check.phoenixAlone).toBeGreaterThan(1_000);
    expect(check.phoenixAlone).toBeLessThan(2_000);
    expect(check.withBallast).toMatchObject({
      capital,
      hedged: true,
      reduced: false,
      walletDebt: opened.debt,
      walletMargin: opened.margin,
    });
    const estimate = check.withBallast;
    expect(estimate?.risk.headroom.up ?? 10_000).toBeGreaterThan(check.phoenixAlone ?? 0);
    // The same JLP, loan and shorts either way: about the same income, and the fall held.
    const income = estimate?.income ?? { today: 0n, withBallast: 1n };
    expect(Number(income.today - income.withBallast)).toBeCloseTo(0, -7);
    expect(estimate?.fall.today).toBeGreaterThan((capital * 95n) / 100n);

    // A long among them is a trade, not a hedge: the wallet's Kamino side alone, as before.
    const [first, ...rest] = shorts;
    const traded = hedged([{ ...first, baseLots: 100n } as (typeof shorts)[number], ...rest]);
    expect(traded.withBallast).toMatchObject({
      capital: capital - opened.debt,
      hedged: false,
      walletMargin: 0n,
    });
  });

  it("replays 5 and 6 February 2026 on the wallet's JLP and on the strategy", () => {
    // JLP fell 15% at the bottom: Kamino liquidates what was above 72% of its value in debt.
    const replay = (debt: bigint) =>
      checkWallet(wallet({ kamino: [kamino(20_000n, debt)] }), math).withBallast?.replay;
    expect(replay(10_000n)).toMatchObject({ alone: false, withBallast: false });
    expect(replay(14_000n)).toMatchObject({ alone: false, withBallast: false });
    expect(replay(15_000n)).toMatchObject({ alone: true, withBallast: false });
    expect(replay(16_500n)).toMatchObject({ alone: true, withBallast: false });
  });

  it("has every minute of the two days, as levels of their opening price", () => {
    for (const levels of Object.values(FEB_2026_LEVELS)) {
      expect(levels).toHaveLength(2 * 24 * 60 + 1);
      expect(levels[0]).toBe(1_000_000);
    }
    // The bottom, at 00:19 UTC on the 6th: SOL −26%, ETH and BTC −18%.
    expect(Math.min(...FEB_2026_LEVELS.sol)).toBe(FEB_2026_LEVELS.sol[1460]);
    expect(FEB_2026_LEVELS.sol[1460]).toBe(737_299);
    expect(FEB_2026_LEVELS.eth[1460]).toBe(815_590);
    expect(FEB_2026_LEVELS.btc[1460]).toBe(821_172);
  });

  it("finds where Phoenix liquidates shorts on the assets JLP holds", () => {
    const trader: PhoenixTrader = {
      slot: 0n,
      subaccounts: [
        {
          index: 0,
          collateral: 1_000_000_000n,
          positions: [
            { symbol: "SOL", baseLots: -10_000n, entryPrice: prices.sol, liquidationPrice: null },
          ],
          margin: null,
        },
      ],
    };
    const check = checkWallet(wallet({ phoenix: trader }), math);
    expect(check.unsupported).toEqual([]);
    // $18 000 short on $1 000 of margin, maintenance 2% of notional: liquidated after a
    // rise of about 3.5% (equity $1 000 − $18 000·m meets $360·(1 + m)).
    expect(check.phoenixAlone).toBeGreaterThan(340);
    expect(check.phoenixAlone).toBeLessThan(360);
  });

  it("names markets and isolated subaccounts the model doesn't cover", () => {
    const position = (symbol: string) => ({
      symbol,
      baseLots: 1n,
      entryPrice: 1n,
      liquidationPrice: null,
    });
    const trader: PhoenixTrader = {
      slot: 0n,
      subaccounts: [
        { index: 0, collateral: 1n, positions: [position("SOL"), position("AAVE")], margin: null },
        { index: 3, collateral: 1n, positions: [position("SOL")], margin: null },
      ],
    };
    const check = checkWallet(wallet({ phoenix: trader }), math);
    expect(check.unsupported).toEqual(["AAVE", "SOL#3"]);
    expect(check.phoenixAlone).toBeNull();
  });
});
