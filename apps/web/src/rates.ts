/**
 * Today's rates for an account's yield, from the venues' public APIs: JLP's APR as Jupiter
 * quotes it, the interest on USDC in Kamino's JLP market, and Phoenix's funding on each
 * asset. Until all three are read, and when any fails, the page keeps the example's rates
 * (`RATES`) and says they are an example.
 */
import { JLP_MARKET_ADDRESS, PHOENIX_API_URL, USDC_RESERVE_ADDRESS } from "@ballast/sdk";
import {
  type Account,
  ASSETS,
  type PerAsset,
  type Prices,
  perAsset,
  type Rates,
} from "@ballast/sdk/risk";
import { useEffect, useState } from "react";

/** Today's rates, in basis points a year. */
export interface LiveRates {
  /** JLP's APR from Jupiter's fees. */
  readonly jlp: bigint;
  /** Interest on USDC borrowed in Kamino's JLP market. */
  readonly borrow: bigint;
  /** Funding on each asset's perpetual on Phoenix: positive when longs pay shorts. */
  readonly funding: PerAsset<bigint>;
}

export const JUPITER_JLP_URL = "https://perps-api.jup.ag/v1/jlp-info";
export const KAMINO_RESERVES_URL = `https://api.kamino.finance/kamino-market/${JLP_MARKET_ADDRESS}/reserves/metrics?env=mainnet-beta`;
export const PHOENIX_STATS_URL = `${PHOENIX_API_URL}/v1/markets/stats/latest`;

/** How long rates that were read serve: they change by the hour, not the second. */
const KEEP_FOR = 5 * 60_000;
/** Beyond this, in either direction, a rate is a mistake in the answer, not a rate. */
const MOST_BPS = 100_000n;

let kept: { readonly at: number; readonly rates: Promise<LiveRates | null> } | null = null;

/** Today's rates, or `null` if a venue didn't answer or answered something else. */
export function liveRates(): Promise<LiveRates | null> {
  if (kept !== null && Date.now() - kept.at < KEEP_FOR) {
    return kept.rates;
  }
  const rates = Promise.all([JUPITER_JLP_URL, KAMINO_RESERVES_URL, PHOENIX_STATS_URL].map(get))
    .then(([jupiter, kamino, phoenix]) => ratesOf(jupiter, kamino, phoenix))
    .catch(() => null);
  const reading = { at: Date.now(), rates };
  kept = reading;
  // A failed reading isn't kept: the next page that asks tries again.
  void rates.then((read) => {
    if (read === null && kept === reading) {
      kept = null;
    }
  });
  return rates;
}

/** Today's rates once read; `null` until then, and if they couldn't be. */
export function useLiveRates(): LiveRates | null {
  const [rates, setRates] = useState<LiveRates | null>(null);
  useEffect(() => {
    let current = true;
    void liveRates().then((read) => {
      if (current) {
        setRates(read);
      }
    });
    return () => {
      current = false;
    };
  }, []);
  return rates;
}

async function get(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`);
  }
  return response.json();
}

/** The three answers as rates, or `null` if any lacks its rate. */
export function ratesOf(jupiter: unknown, kamino: unknown, phoenix: unknown): LiveRates | null {
  const jlp = bps((jupiter as { jlpAprPct?: unknown } | null)?.jlpAprPct, 100);
  const usdc = Array.isArray(kamino)
    ? (kamino as { reserve?: unknown; borrowApy?: unknown }[]).find(
        (reserve) => reserve?.reserve === USDC_RESERVE_ADDRESS,
      )
    : undefined;
  const borrow = bps(usdc?.borrowApy, 10_000);
  const markets = (phoenix as { markets?: unknown } | null)?.markets;
  const funding = ASSETS.map((asset) =>
    bps(
      (Array.isArray(markets)
        ? (markets as { symbol?: unknown; annualized_funding_rate?: unknown }[]).find(
            (market) => market?.symbol === asset.toUpperCase(),
          )
        : undefined
      )?.annualized_funding_rate,
      100,
    ),
  );
  if (jlp === null || borrow === null || funding.some((rate) => rate === null)) {
    return null;
  }
  return {
    jlp,
    borrow,
    funding: perAsset((asset) => funding[ASSETS.indexOf(asset)] as bigint),
  };
}

/** `value`, a number or its text, times `scale` in basis points; `null` if it's no rate. */
function bps(value: unknown, scale: number): bigint | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) {
    return null;
  }
  const rate = BigInt(Math.round(number * scale));
  return rate > MOST_BPS || rate < -MOST_BPS ? null : rate;
}

/**
 * The rates the model takes for `account`: one funding rate, each asset's weighted by its
 * position. A short receives its asset's rate, a long pays it.
 */
export function ratesFor(rates: LiveRates, account: Account, prices: Prices): Rates {
  let notional = 0n;
  let received = 0n;
  for (const asset of ASSETS) {
    const { size } = account.positions[asset];
    const value = ((size < 0n ? -size : size) * prices[asset]) / 1_000_000_000n;
    notional += value;
    received += size < 0n ? value * rates.funding[asset] : -value * rates.funding[asset];
  }
  return {
    jlp: rates.jlp,
    borrow: rates.borrow,
    funding: notional === 0n ? 0n : received / notional,
  };
}
