/**
 * «Проверь кошелёк» (`docs/ux/flows.md`, 2): what a wallet holds on Kamino's JLP market
 * and on Phoenix, where each venue liquidates it, and what Ballast's strategy would do
 * with the same capital. Read-only: nothing here needs the Ballast program.
 */
import type { Settings } from "@ballast/math";
import type { Address, GetMultipleAccountsApi, GetProgramAccountsApi, Rpc } from "@solana/kit";
import { getBase64Encoder } from "@solana/kit";
import { FEB_2026_LEVELS } from "./risk/feb2026.generated.js";
import {
  type Account,
  ASSETS,
  type Asset,
  aloneHeadroom,
  bpsOf,
  HEDGED_JLP,
  JLP_WEIGHTS,
  type Jlp,
  jlpBasket,
  jlpPrice,
  min,
  movePrices,
  netValue,
  open,
  type PerAsset,
  type Position,
  type Prices,
  perAsset,
  positionPnl,
  RATES,
  type RiskMap,
  type Rule,
  replay,
  riskMap,
  tokenValue,
  yieldOf,
} from "./risk/index.js";
import {
  decodeKaminoReserve,
  findKaminoObligations,
  JLP_MARKET_ADDRESS,
  JLP_RESERVE_ADDRESS,
  type KaminoObligation,
  type KaminoReserve,
  kaminoOwed,
  kaminoRedeemable,
  kaminoValue,
  sfToMicroUsd,
} from "./venues/kamino.js";
import {
  fetchPhoenixMarkets,
  fetchPhoenixTrader,
  type PhoenixApi,
  type PhoenixMarketInfo,
  type PhoenixTrader,
} from "./venues/phoenix.js";
import { type PhoenixChainApi, readPhoenix } from "./venues/phoenix-chain.js";

/** Phoenix's symbols for the assets JLP holds. */
const SYMBOLS: PerAsset<string> = { sol: "SOL", eth: "ETH", btc: "BTC" };

/** One Kamino obligation in the JLP market, valued now. */
export interface KaminoHolding {
  readonly address: Address;
  /** JLP deposited, in billionths, if every deposit is JLP; `null` otherwise. */
  readonly jlp: bigint | null;
  /** Collateral at today's prices, in micro-dollars. */
  readonly collateralValue: bigint;
  /** Owed now, in micro-dollars. */
  readonly debt: bigint;
}

/** What a wallet holds, with the prices to value it. */
export interface WalletPositions {
  readonly wallet: Address;
  readonly kamino: readonly KaminoHolding[];
  readonly phoenix: PhoenixTrader;
  readonly markets: ReadonlyMap<string, PhoenixMarketInfo>;
  readonly prices: Prices;
  readonly jlp: Jlp;
}

/** Where Phoenix's side of a wallet is read: its API, or the chain (`readPhoenix`). */
export interface PhoenixSource extends PhoenixApi {
  /**
   * A funded system account to simulate Hawkeye's views as; it signs and pays nothing. With
   * it the chain is read when the API fails.
   */
  readonly payer?: Address;
  /**
   * Never ask the API: a fork or a local validator, whose state the API does not know and
   * would answer for with mainnet's. Needs `payer`.
   */
  readonly chainOnly?: boolean;
}

async function readPhoenixSide(
  rpc: PhoenixChainApi,
  wallet: Address,
  { payer, chainOnly, ...api }: PhoenixSource,
) {
  const fromApi = async () => {
    const [trader, markets] = await Promise.all([
      fetchPhoenixTrader(wallet, api),
      fetchPhoenixMarkets(api),
    ]);
    return { trader, markets };
  };
  if (payer === undefined) {
    if (chainOnly === true) {
      throw new TypeError("reading Phoenix from the chain needs a payer");
    }
    return fromApi();
  }
  const fromChain = () => readPhoenix(rpc, payer, wallet);
  return chainOnly === true ? fromChain() : fromApi().catch(fromChain);
}

/** Reads `wallet`'s obligations in the JLP market and its Phoenix account. */
export async function readWallet(
  rpc: Rpc<GetProgramAccountsApi & GetMultipleAccountsApi> & PhoenixChainApi,
  wallet: Address,
  phoenix: PhoenixSource = {},
): Promise<WalletPositions> {
  const [obligations, { trader, markets }] = await Promise.all([
    findKaminoObligations(rpc, wallet, JLP_MARKET_ADDRESS),
    readPhoenixSide(rpc, wallet, phoenix),
  ]);
  const reserves = await fetchReserves(rpc, [
    JLP_RESERVE_ADDRESS,
    ...obligations.flatMap(({ obligation }) => [
      ...obligation.deposits.map((d) => d.reserve),
      ...obligation.borrows.map((b) => b.reserve),
    ]),
  ]);
  const prices = perAsset((asset) => {
    const market = markets.get(SYMBOLS[asset]);
    if (market === undefined) {
      throw new Error(`Phoenix has no ${SYMBOLS[asset]} mark price`);
    }
    return market.markPrice;
  });
  const jlpReserve = reserves.get(JLP_RESERVE_ADDRESS) as KaminoReserve;
  return {
    wallet,
    kamino: obligations
      .map(({ address, obligation }) => holding(address, obligation, reserves))
      .filter((h) => h.collateralValue > 0n || h.debt > 0n),
    phoenix: trader,
    markets,
    prices,
    jlp: jlpBasket(prices, sfToMicroUsd(jlpReserve.marketPriceSf, "down"), JLP_WEIGHTS),
  };
}

async function fetchReserves(
  rpc: Rpc<GetMultipleAccountsApi>,
  addresses: readonly Address[],
): Promise<ReadonlyMap<Address, KaminoReserve>> {
  const unique = [...new Set(addresses)];
  const { value } = await rpc.getMultipleAccounts(unique, { encoding: "base64" }).send();
  const base64 = getBase64Encoder();
  return new Map(
    unique.map((address, i) => {
      const account = value[i];
      if (account === null || account === undefined) {
        throw new Error(`reserve ${address} not found`);
      }
      return [address, decodeKaminoReserve(base64.encode(account.data[0]) as Uint8Array)];
    }),
  );
}

function holding(
  address: Address,
  obligation: KaminoObligation,
  reserves: ReadonlyMap<Address, KaminoReserve>,
): KaminoHolding {
  let jlp: bigint | null = 0n;
  let collateralValue = 0n;
  for (const deposit of obligation.deposits) {
    const reserve = reserves.get(deposit.reserve) as KaminoReserve;
    const amount = kaminoRedeemable(reserve, deposit.amount);
    collateralValue += kaminoValue(reserve, amount, "down");
    jlp =
      jlp !== null && deposit.reserve === JLP_RESERVE_ADDRESS
        ? jlp + amount * 10n ** BigInt(9 - reserve.mintDecimals)
        : null;
  }
  let debt = 0n;
  for (const borrow of obligation.borrows) {
    const reserve = reserves.get(borrow.reserve) as KaminoReserve;
    debt += kaminoValue(reserve, kaminoOwed(borrow, reserve), "up");
  }
  return { address, jlp, collateralValue, debt };
}

/**
 * Ballast's strategy opened with the wallet's capital: JLP as Kamino collateral, its SOL,
 * ETH and BTC shorted on Phoenix, the autopilot on with default settings.
 */
export interface BallastEstimate {
  /**
   * The wallet's own money, in micro-dollars: its JLP obligations' collateral less their debt,
   * and what its hedge on Phoenix holds ({@link walletMargin}).
   */
  readonly capital: bigint;
  /** The JLP the wallet holds as collateral, in micro-dollars. */
  readonly walletJlp: bigint;
  /** What the wallet owes Kamino against that JLP, in micro-dollars. */
  readonly walletDebt: bigint;
  /**
   * The wallet's margin on Phoenix with its positions' profit or loss, in micro-dollars, where
   * it hedges JLP's crypto by hand ({@link hedged}); zero otherwise.
   */
  readonly walletMargin: bigint;
  /**
   * The wallet already shorts JLP's crypto on Phoenix and holds nothing else there: the
   * strategy's hedge is not new to it, the autopilot is.
   */
  readonly hedged: boolean;
  /** The JLP the strategy holds at 1×, in micro-dollars: the capital, no more than the wallet's. */
  readonly jlp: bigint;
  /** The strategy holds less JLP than the wallet: the wallet borrows for JLP, and 1× doesn't. */
  readonly reduced: boolean;
  /** The strategy's Kamino debt, its hedge's margin included, in micro-dollars. */
  readonly debt: bigint;
  /** The strategy's headroom, and what the autopilot does at each move of crypto. */
  readonly risk: RiskMap;
  /**
   * A year's income at the example rates ({@link RATES}), in micro-dollars: the wallet's
   * JLP less its loan's interest today, with its hedge's funding where it has one; the
   * strategy's as the account's yield counts it, its hedge's funding and loan included.
   */
  readonly income: { readonly today: bigint; readonly withBallast: bigint };
  /**
   * Net value after crypto falls by {@link FALL}: the wallet's today, `null` if Kamino
   * liquidates it on the way; the strategy's with the autopilot acting, `null` if a venue
   * does; and the same capital in JLP with no loan and no hedge.
   */
  readonly fall: {
    readonly move: number;
    readonly today: bigint | null;
    readonly withBallast: bigint | null;
    readonly unhedged: bigint;
  };
}

/** The fall the check values each portfolio at, in basis points: −30%. */
export const FALL = -3_000;

/** What 5 and 6 February 2026 would do to the wallet's JLP, and its hedge if it has one, as they are today. */
export interface CrashReplay {
  /** A venue would liquidate the wallet: Kamino its JLP obligations, taken together, or Phoenix its hedge. */
  readonly alone: boolean;
  /** A venue would liquidate {@link BallastEstimate}'s strategy. */
  readonly withBallast: boolean;
  /** A venue would liquidate the strategy with its hedge but no autopilot acting. */
  readonly hedgeOnly: boolean;
}

/** The check's result. Moves are in signed basis points, `null` where nothing happens. */
export interface WalletCheck {
  readonly positions: WalletPositions;
  /** Where Kamino liquidates each obligation, in `positions.kamino`'s order; `null` for one with collateral other than JLP, which the model doesn't price. */
  readonly kaminoAlone: readonly (number | null)[];
  /**
   * Where Phoenix liquidates the cross-margin account if crypto moves together; `null` if
   * nowhere, or if it holds markets the model doesn't cover (`unsupported`): then each
   * position's own liquidation price is in `positions.phoenix`.
   */
  readonly phoenixAlone: number | null;
  /** Phoenix markets the model doesn't cover, and isolated subaccounts' as `SYMBOL#n`. */
  readonly unsupported: readonly string[];
  /**
   * The estimate with Ballast, and the replay of the crash; `null` without a loan against
   * JLP in Kamino's JLP market: then there is nothing for the strategy to protect.
   */
  readonly withBallast: (BallastEstimate & { readonly replay: CrashReplay }) | null;
}

/** What the model takes of an address's positions. */
export interface ModelPositions {
  /** The obligations whose collateral is JLP alone, as one; `null` without any. */
  readonly lending: KaminoHolding | null;
  /** Phoenix's cross-margin subaccount: its collateral and its positions on JLP's assets. */
  readonly trading: Pick<Account, "margin" | "positions">;
  /** Positions the model doesn't cover: other markets, isolated subaccounts. */
  readonly unsupported: readonly string[];
}

export function modelPositions(positions: WalletPositions): ModelPositions {
  const unsupported: string[] = [];
  const sizes: Record<Asset, Position> = perAsset<Position>(() => ({ size: 0n, entry: 0n }));
  let margin = 0n;
  for (const sub of positions.phoenix.subaccounts) {
    for (const position of sub.positions) {
      const asset = (Object.keys(SYMBOLS) as Asset[]).find((a) => SYMBOLS[a] === position.symbol);
      const market = positions.markets.get(position.symbol);
      if (sub.index !== 0 || asset === undefined || market === undefined) {
        unsupported.push(sub.index === 0 ? position.symbol : `${position.symbol}#${sub.index}`);
        continue;
      }
      sizes[asset] = {
        size: position.baseLots * 10n ** BigInt(9 - market.baseLotsDecimals),
        entry: position.entryPrice,
      };
    }
    if (sub.index === 0) {
      margin = sub.collateral;
    }
  }
  const jlpOnly = positions.kamino.filter((h) => h.jlp !== null);
  return {
    lending:
      jlpOnly.length === 0
        ? null
        : {
            address: jlpOnly[0]?.address as Address,
            jlp: jlpOnly.reduce((sum, h) => sum + (h.jlp ?? 0n), 0n),
            collateralValue: jlpOnly.reduce((sum, h) => sum + h.collateralValue, 0n),
            debt: jlpOnly.reduce((sum, h) => sum + h.debt, 0n),
          },
    trading: { margin, positions: sizes },
    unsupported,
  };
}

/** Runs the check on what {@link readWallet} read. `rule` is `loadBallastMath()`'s result. */
export function checkWallet(positions: WalletPositions, rule: Rule): WalletCheck {
  const { jlp, prices } = positions;
  const none = perAsset<Position>(() => ({ size: 0n, entry: 0n }));
  const empty: Account = { jlp: 0n, debt: 0n, margin: 0n, positions: none, idle: 0n };
  const { lending: merged, trading, unsupported } = modelPositions(positions);

  return {
    positions,
    kaminoAlone: positions.kamino.map((h) =>
      h.jlp === null
        ? null
        : aloneHeadroom({ ...empty, jlp: h.jlp, debt: h.debt }, jlp, prices).kamino,
    ),
    phoenixAlone:
      unsupported.length === 0
        ? aloneHeadroom({ ...empty, ...trading }, jlp, prices).phoenix
        : null,
    unsupported,
    withBallast:
      merged === null || merged.debt === 0n
        ? null
        : estimate(
            merged,
            unsupported.length === 0 && hedges(trading) ? trading : null,
            jlp,
            prices,
            rule,
          ),
  };
}

/** Whether the Phoenix side is a hedge alone: shorts of JLP's assets, and no long. */
function hedges(trading: ModelPositions["trading"]): boolean {
  const sizes = ASSETS.map((asset) => trading.positions[asset].size);
  return sizes.some((size) => size < 0n) && sizes.every((size) => size <= 0n);
}

/**
 * What Crossfeed opens today on the wallet's own money: Hedged JLP at 1×, at its default
 * settings ({@link HEDGED_JLP}). Kamino lends only the hedge's margin, so the strategy holds
 * less JLP than a leveraged wallet does: 2× is not a template yet.
 */
function estimate(
  kamino: KaminoHolding,
  /** The wallet's hedge on Phoenix, if what it holds there is one. */
  hedge: ModelPositions["trading"] | null,
  jlp: Jlp,
  prices: Prices,
  rule: Rule,
): WalletCheck["withBallast"] {
  const walletJlp = kamino.collateralValue;
  // The wallet as it is: its JLP and loan, and its hedge if it has one.
  const alone: Account = {
    jlp: kamino.jlp ?? 0n,
    debt: kamino.debt,
    margin: hedge?.margin ?? 0n,
    positions: hedge?.positions ?? perAsset<Position>(() => ({ size: 0n, entry: 0n })),
    idle: 0n,
  };
  const pnl = positionPnl(alone, prices);
  const walletMargin = alone.margin + ASSETS.reduce((sum, asset) => sum + pnl[asset], 0n);
  const capital = walletJlp - kamino.debt + walletMargin;
  if (capital <= 0n) {
    return null;
  }
  const { settings } = HEDGED_JLP;
  let account: Account;
  try {
    account = open({ ...HEDGED_JLP.opening, capital }, jlp, prices);
  } catch (error) {
    if (error instanceof RangeError) {
      return null;
    }
    throw error;
  }
  const price = jlpPrice(jlp, prices);
  const held = min(tokenValue(account.jlp, price, "down"), walletJlp);
  const about = { address: "", spent: 0n, minutes: 1 };
  const risk = riskMap(account, jlp, prices, rule, settings);
  const fallen = movePrices(prices, FALL);
  const fallenPrice = jlpPrice(jlp, fallen);
  const atFall = risk.whatIf.find((point) => point.move === FALL);
  const kaminoAt = aloneHeadroom(alone, jlp, prices).kamino;
  return {
    capital,
    walletJlp,
    walletDebt: kamino.debt,
    walletMargin,
    hedged: hedge !== null,
    jlp: held,
    // By more than rounding: JLP worth the capital is a few millionths short of it.
    reduced: held * 100n < walletJlp * 99n,
    debt: account.debt,
    risk,
    income: {
      today:
        hedge === null
          ? bpsOf(walletJlp, RATES.jlp, "down") - bpsOf(kamino.debt, RATES.borrow, "up")
          : yieldOf(alone, jlp, prices, about).total,
      withBallast: yieldOf(account, jlp, prices, about).total,
    },
    fall: {
      move: FALL,
      today: kaminoAt !== null && kaminoAt >= FALL ? null : netValue(alone, jlp, fallen),
      withBallast: atFall === undefined || atFall.liquidated.length > 0 ? null : atFall.netValue,
      unhedged: (capital * fallenPrice) / price,
    },
    replay: {
      alone: liquidated(alone, jlp, prices, rule, { ...settings, mode: "off" }),
      withBallast: liquidated(account, jlp, prices, rule, settings),
      hedgeOnly: liquidated(account, jlp, prices, rule, { ...settings, mode: "off" }),
    },
  };
}

const CRASH_MINUTES = FEB_2026_LEVELS.sol.length - 1;

/** Whether a venue liquidates `account` if crypto moves from `prices` as on 5 and 6 February 2026. */
function liquidated(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  rule: Rule,
  settings: Settings,
): boolean {
  const at = (minute: number): Prices =>
    perAsset((asset) => (prices[asset] * BigInt(FEB_2026_LEVELS[asset][minute] ?? 0)) / 1_000_000n);
  return replay(account, jlp, at, CRASH_MINUTES, rule, settings).events.some(
    ({ event }) => event.kind === "kaminoLiquidation" || event.kind === "phoenixLiquidation",
  );
}
