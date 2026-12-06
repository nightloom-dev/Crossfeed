/**
 * The hedge against JLP's crypto (`ballast-plan.md`, 9.1): which of the strategy's assets the
 * account can short at all, and what its shorts lack of the crypto its JLP holds. JLP's mix
 * changes, so the hedge drifts; the owner brings it back from the strategy's screen.
 */
import type { BallastAccount, PhoenixMarket, PhoenixMarketInfo } from "@ballast/sdk";
import {
  type Account,
  ASSETS,
  type Asset,
  type Jlp,
  jlpHolds,
  type PerAsset,
  PHOENIX_ASSET_IDS,
  type Prices,
  perAsset,
} from "@ballast/sdk/risk";

/** The markets the account pins on Phoenix. */
export function pinnedMarkets(account: BallastAccount): readonly PhoenixMarket[] {
  const { trading } = account;
  return trading === null || trading.venue !== "phoenix" || trading.config instanceof Uint8Array
    ? []
    : trading.config.markets;
}

/** The strategy's assets whose market the account does not pin: no order can short them. */
export function unpinnedIn(account: BallastAccount): Asset[] {
  const pinned = new Set(pinnedMarkets(account).map(({ assetId }) => assetId));
  return ASSETS.filter((asset) => !pinned.has(PHOENIX_ASSET_IDS[asset]));
}

/** A short this close to its asset in the JLP, half a percent, is whole. */
const SLACK_BPS = 50n;

/**
 * Billionths of each asset in one base lot of its Phoenix market, the least an order shorts:
 * 1 where the market was not read.
 */
export function lotSizes(markets: ReadonlyMap<string, PhoenixMarketInfo>): PerAsset<bigint> {
  return perAsset((asset) => {
    const info = markets.get(asset.toUpperCase());
    return info === undefined ? 1n : 10n ** BigInt(9 - info.baseLotsDecimals);
  });
}

/**
 * The hedge brought back to JLP's crypto, for the assets the account can short: the whole
 * short each should be (in billionths of the asset), and what it lacks of that.
 */
export interface Rebalance {
  readonly target: PerAsset<bigint>;
  readonly add: PerAsset<bigint>;
  /** Shorts larger than their asset in the JLP: the app doesn't reduce a short yet. */
  readonly over: readonly Asset[];
  /** Assets the JLP holds that the account can't short. */
  readonly unhedgeable: readonly Asset[];
}

/**
 * What a short lacks of less than one base lot (`lots`, from {@link lotSizes}) can't be
 * ordered, so the short counts as whole.
 */
export function rebalanceOf(
  model: Account,
  jlp: Jlp,
  unpinned: readonly Asset[],
  lots: PerAsset<bigint> = perAsset(() => 1n),
): Rebalance {
  const held = jlpHolds(jlp, model.jlp);
  const out = new Set(unpinned);
  const slack = (size: bigint) => (size * SLACK_BPS) / 10_000n;
  const target = perAsset((asset) => (out.has(asset) ? 0n : held[asset]));
  const short = (asset: Asset) => -model.positions[asset].size;
  return {
    target,
    add: perAsset((asset) => {
      const lack = target[asset] - short(asset);
      return lack > slack(target[asset]) && lack >= lots[asset] ? lack : 0n;
    }),
    over: ASSETS.filter(
      (asset) => !out.has(asset) && short(asset) - target[asset] > slack(target[asset]),
    ),
    unhedgeable: ASSETS.filter((asset) => out.has(asset) && held[asset] > 0n),
  };
}

/**
 * The account with its shorts grown to `plan`'s targets, where they lack something: the part
 * added enters at `prices`, so the new shorts carry no profit or loss of their own.
 */
export function rebalanced(model: Account, plan: Rebalance, prices: Prices): Account {
  return {
    ...model,
    positions: perAsset((asset) => {
      const { size, entry } = model.positions[asset];
      if (plan.add[asset] <= 0n) {
        return model.positions[asset];
      }
      const held = -size;
      const whole = plan.target[asset];
      return {
        size: -whole,
        entry: (held * entry + (whole - held) * prices[asset]) / whole,
      };
    }),
  };
}

/**
 * The JLP to add so that the JLP holds as much of each `over` asset as its short: the app can't
 * reduce a short, but more JLP grows what it hedges. In the JLP's base units (9 places, as the
 * account holds it, not the forms' 6), rounded up.
 */
export function jlpToMatch(model: Account, jlp: Jlp, over: readonly Asset[]): bigint {
  const held = jlpHolds(jlp, model.jlp);
  let most = 0n;
  for (const asset of over) {
    const inJlp = held[asset];
    const short = -model.positions[asset].size;
    if (inJlp > 0n && short > inJlp) {
      const need = (model.jlp * (short - inJlp) + inJlp - 1n) / inJlp;
      most = need > most ? need : most;
    }
  }
  return most;
}
