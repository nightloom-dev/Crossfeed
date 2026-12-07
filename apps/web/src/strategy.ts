/**
 * Opening "JLP without SOL price" (`ballast-plan.md`, 9.1; `docs/ux/flows.md`, 4): the
 * template's shorts as orders on Phoenix. Collateral, loan and margin are the steps the
 * funds and loan screens already send (`funds.ts`).
 *
 * A short is an immediate-or-cancel sell whose worst price is Phoenix's index price less
 * the account's slippage, rounded as the program's own reduction rounds it. Phoenix may
 * fill it in part: what is left is read back from Hawkeye, as the program reads it, and the
 * step asks only for the rest.
 */
import { Chain, freshIndexPrice, reductionLimit } from "@ballast/close-all";
import type { Settings } from "@ballast/math";
import {
  decodeAssetView,
  decodeBboView,
  PHOENIX_HAWKEYE_ADDRESS,
  type PhoenixMarket,
  placeOrderInstruction,
  uncrossCrankInstruction,
  VenueDataError,
  viewAssetInstruction,
  viewBboInstruction,
} from "@ballast/sdk";
import {
  type Asset,
  HEDGED_JLP,
  type OpeningPlan,
  PHOENIX_ASSET_IDS,
  perAsset,
  planHedgedJlp,
} from "@ballast/sdk/risk";
import type { Address, Instruction } from "@solana/kit";
import type { Funds } from "./funds.js";
import { lotSizes, pinnedMarkets, type Rebalance, rebalanceOf, unpinnedIn } from "./hedge.js";
import { rpc } from "./rpc.js";

/** Why a short cannot be placed now; `asset` is the market it is about. */
export class ShortError extends Error {
  constructor(
    readonly problem: "notPinned" | "noMarket" | "notFresh" | "unreadable",
    readonly asset: Asset,
  ) {
    super(`the ${asset} short cannot be placed: ${problem}`);
  }
}

/** The slippage an order allows when the account's own is zero, in basis points. */
const DEFAULT_SLIPPAGE = 100;

/** The slippage a short's order allows, in basis points: the settings', or 1% with none set. */
export const slippageOf = (funds: Funds): number =>
  funds.settings.maxSlippage === 0 ? DEFAULT_SLIPPAGE : funds.settings.maxSlippage;

/** Hawkeye's answer to `instruction`, read by simulation: nothing is sent or signed. */
async function viewed(payer: Address, instruction: Instruction, asset: Asset) {
  const simulated = await new Chain(rpc).simulate(payer, [instruction]);
  if (!simulated.ok || simulated.returnData?.programId !== PHOENIX_HAWKEYE_ADDRESS) {
    throw new ShortError("unreadable", asset);
  }
  return { data: simulated.returnData.data, slot: simulated.slot };
}

/** The markets the account pins on Phoenix. */
const pinnedOf = (funds: Funds): readonly PhoenixMarket[] => pinnedMarkets(funds.reading.account);

/** The assets of the strategy whose market the account does not pin: no order can short them. */
export const unpinned = (funds: Funds): Asset[] => unpinnedIn(funds.reading.account);

/** The strategy on an account: the shorts it cannot place stay unhedged. */
export interface AccountPlan extends OpeningPlan {
  /** For each short the account cannot place, the size it would have had; 0 for the rest. */
  readonly unhedged: Readonly<Record<Asset, bigint>>;
}

/**
 * The strategy on `amount` JLP (in the token's millionths) for this account: without the
 * shorts it cannot place, and each short in whole base lots of its market, rounded down, as
 * the order is placed. `null` for an amount too small to open anything.
 */
export function planFor(funds: Funds, amount: bigint): AccountPlan | null {
  const { jlp, prices } = funds.reading.positions;
  let plan: OpeningPlan;
  try {
    // The model counts JLP in billionths.
    plan = planHedgedJlp(amount * 1_000n, jlp, prices);
  } catch (error) {
    if (error instanceof RangeError) {
      return null;
    }
    throw error;
  }
  const out = new Set(unpinned(funds));
  const lots = lotSizes(funds.reading.positions.markets);
  // Known limit: each short is rounded down to whole lots, so less than a lot of each asset
  // stays unhedged; the preview's share of JLP's crypto shows it.
  const shorts = perAsset((asset) =>
    out.has(asset) ? 0n : (plan.shorts[asset] / lots[asset]) * lots[asset],
  );
  return {
    ...plan,
    shorts,
    unhedged: perAsset((asset) => (out.has(asset) ? plan.shorts[asset] : 0n)),
    account: {
      ...plan.account,
      positions: perAsset((asset) =>
        shorts[asset] === 0n
          ? { size: 0n, entry: 0n }
          : { ...plan.account.positions[asset], size: -shorts[asset] },
      ),
    },
  };
}

/** The hedge brought back to JLP's crypto, for the assets this account can short. */
export function rebalanceFor(funds: Funds): Rebalance {
  const { model, positions } = funds.reading;
  return rebalanceOf(model, positions.jlp, unpinned(funds), lotSizes(positions.markets));
}

/**
 * What is left to short of `size` (in billionths of `asset`) in base lots of its market,
 * given the position Phoenix holds now, and the market the account pins for it.
 */
export async function shortLeft(
  funds: Funds,
  wallet: Address,
  asset: Asset,
  size: bigint,
): Promise<{ readonly left: bigint; readonly market: PhoenixMarket }> {
  const market = pinnedOf(funds).find(({ assetId }) => assetId === PHOENIX_ASSET_IDS[asset]);
  if (funds.phoenix === null || market === undefined) {
    throw new ShortError("notPinned", asset);
  }
  const info = funds.reading.positions.markets.get(asset.toUpperCase());
  if (info === undefined) {
    throw new ShortError("noMarket", asset);
  }
  const wanted = size / 10n ** BigInt(9 - info.baseLotsDecimals);
  const answer = await viewed(
    wallet,
    viewAssetInstruction(funds.phoenix.traderAccount, market.assetId),
    asset,
  );
  try {
    // A short is a position below zero.
    const { baseLots } = decodeAssetView(answer.data, market.assetId, true);
    const left = wanted + (baseLots < 0n ? baseLots : 0n);
    return { left: left > 0n ? left : 0n, market };
  } catch (error) {
    throw error instanceof VenueDataError ? new ShortError("unreadable", asset) : error;
  }
}

/**
 * The order that shorts what is left of `size` in `asset`; `null` when Phoenix already
 * holds the whole short.
 *
 * @throws {ShortError}
 */
export async function shortInstructions(
  funds: Funds,
  wallet: Address,
  asset: Asset,
  size: bigint,
): Promise<Instruction[] | null> {
  const { left, market } = await shortLeft(funds, wallet, asset, size);
  if (left === 0n || funds.phoenix === null) {
    return null;
  }
  const answer = await viewed(wallet, viewBboInstruction(market), asset);
  let index: bigint | null;
  try {
    index = freshIndexPrice(decodeBboView(answer.data, true), answer.slot);
  } catch (error) {
    throw error instanceof VenueDataError ? new ShortError("unreadable", asset) : error;
  }
  if (index === null) {
    throw new ShortError("notFresh", asset);
  }
  return [
    placeOrderInstruction({
      owner: wallet,
      account: funds.reading.address,
      phoenix: funds.phoenix,
      market,
      order: {
        side: "sell",
        baseLots: left,
        priceLimit: reductionLimit("sell", index, slippageOf(funds)),
      },
    }),
  ];
}

/**
 * Phoenix's uncross crank for the market the account pins for `asset`: anyone may send it. A
 * short that runs out of compute units meets a book crossed deeper than a transaction pays to
 * match (T-87); the crank matches a part of it, and the short is asked for again.
 *
 * @throws {ShortError}
 */
export function uncrossInstructions(funds: Funds, asset: Asset): Instruction[] {
  const market = pinnedOf(funds).find(({ assetId }) => assetId === PHOENIX_ASSET_IDS[asset]);
  if (market === undefined) {
    throw new ShortError("notPinned", asset);
  }
  return [uncrossCrankInstruction(market)];
}

/**
 * The template's settings, if the account's differ and putting them in force needs no
 * delay; `null` otherwise. A change that would weaken the owner's own settings is left to
 * the owner, and so is one that would replace a change that waits.
 */
export function templateSettings(funds: Funds): Settings | null {
  const { settings } = funds;
  const next = HEDGED_JLP.settings;
  const same =
    settings.mode === next.mode &&
    settings.trading.min === next.trading.min &&
    settings.trading.target === next.trading.target &&
    settings.trading.max === next.trading.max &&
    settings.lending.target === next.lending.target &&
    settings.lending.trigger === next.lending.trigger &&
    settings.lending.borrowCapLtv === next.lending.borrowCapLtv &&
    settings.returnThreshold === next.returnThreshold &&
    settings.maxSlippage === next.maxSlippage &&
    settings.deleverageOrder === next.deleverageOrder;
  return same || funds.reading.account.pending !== null || funds.rule.isRiskIncrease(settings, next)
    ? null
    : next;
}
