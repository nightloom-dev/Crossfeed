/**
 * A Ballast account for the overview: read from the chain, then the SDK's model builds what
 * the screen shows (`@ballast/sdk/risk`, `stateOf`). The example is the strategy as the
 * model opens it, at the model's round prices: it reads nothing.
 */
import { loadBallastMath, type Settings } from "@ballast/math";
import { type AccountReading, isKnownSettings, readAccount } from "@ballast/sdk";
import {
  type Account,
  ASSETS,
  type Asset,
  DEFAULT_SETTINGS,
  HEDGED_JLP,
  holdsNothing,
  type Jlp,
  jlpBasket,
  jlpHolds,
  OPENING,
  OPENING_PRICES,
  open,
  type PerAsset,
  type Prices,
  type Rates,
  type Rule,
  type State,
  stateOf,
} from "@ballast/sdk/risk";
import type { I18n } from "@ballast/ui";
import type { Address } from "@solana/kit";
import { useEffect, useReducer, useState, useSyncExternalStore } from "react";
import { jlpToMatch, lotSizes, rebalanceOf, unpinnedIn } from "./hedge.js";
import { type LiveRates, liveRates, ratesFor } from "./rates.js";
import { CHAIN_ONLY, EXAMPLE, rpc } from "./rpc.js";

/** What the overview shows of an account. */
export interface AccountShown {
  /** The wallet that owns the account; `null` for the example. */
  readonly owner: Address | null;
  /** The autopilot's settings in force. */
  readonly settings: Settings;
  /** When settings waiting for the time lock take effect, in milliseconds; `null` if none wait. */
  readonly pendingAt: number | null;
  /** `null` for an account that holds nothing. */
  readonly state: State | null;
  /** Positions the model doesn't cover: other markets, isolated subaccounts. */
  readonly unsupported: readonly string[];
  /** The example's yield at 1×, as the strategy opens today, in basis points a year. */
  readonly atOne?: number;
  /** What can be done about the hedge's drift from JLP's crypto. */
  readonly hedge: HedgeShown;
  /** Today's rates the yield is estimated at, funding weighted for its shorts; `null`: the example's. */
  readonly rates: Rates | null;
  /** Created without Phoenix: its creation stopped before Phoenix was opened for it. */
  readonly unfinished: boolean;
}

/** The hedge beside JLP's crypto, beyond the share the state gives. */
export interface HedgeShown {
  /** Whether new shorts would bring it closer: the hedge's screen places them. */
  readonly rebalance: boolean;
  /** Shorts larger than their asset in the JLP. */
  readonly over: readonly Asset[];
  /** Assets the JLP holds that the account has no market to short. */
  readonly unhedgeable: readonly Asset[];
  /** Each asset the JLP holds or the account shorts: one share hides which is off. */
  readonly assets: readonly HedgeAsset[];
  /** The whole JLP that, added as collateral, evens out the oversized shorts; 0 if none is. */
  readonly toEven: bigint;
}

/** One asset of the hedge, in micro-dollars at the prices read. */
export interface HedgeAsset {
  readonly asset: Asset;
  /** What the JLP holds of it. */
  readonly held: bigint;
  /** The short against it. */
  readonly short: bigint;
  /** Whether the account has a Phoenix market to short it. */
  readonly market: boolean;
}

/** Below this share of JLP's crypto the hedge's drift is a warning, not a note. */
export const HEDGE_WARN_BPS = 9_500;

/** Whether the hedge is off enough to say so beside the account's health. */
export function hedgeWarns(state: State, hedge: HedgeShown): boolean {
  const share = state.account.hedge;
  return (
    share !== null &&
    share !== undefined &&
    ((hedge.rebalance && share < HEDGE_WARN_BPS) || hedge.over.length > 0)
  );
}

export type AccountState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  /** No Ballast account at the address. */
  | { readonly status: "none" }
  | {
      readonly status: "done";
      readonly account: AccountShown;
      /** When the chain was read for it, in Unix milliseconds. */
      readonly readAt: number;
      /** The last reading failed: what is shown is older than it should be. */
      readonly stale: boolean;
    };

/** The capital the example opens with. */
export const EXAMPLE_CAPITAL = OPENING.capital;

interface Held {
  readonly address: string;
  readonly owner: Address | null;
  readonly model: Account;
  readonly jlp: Jlp;
  readonly prices: Prices;
  readonly settings: Settings;
  readonly pendingAt: number | null;
  readonly unsupported: readonly string[];
  /** The strategy's assets the account has no market for. */
  readonly unpinned: readonly Asset[];
  /** Phoenix isn't opened for the account: its creation stopped half-way. */
  readonly unfinished?: boolean;
  /** Billionths of each asset in one base lot of its Phoenix market (`lotSizes`). */
  readonly lots?: PerAsset<bigint>;
}

/** What the screen shows of what an account holds. */
export function shown(held: Held, rule: Rule, today: LiveRates | null = null): AccountShown {
  const { model, jlp, prices, settings } = held;
  const rates = today === null ? null : ratesFor(today, model, prices);
  return {
    owner: held.owner,
    settings,
    pendingAt: held.pendingAt,
    // Known limit: the yield counts no fees of the autopilot's past actions. The account's
    // history holds them (`readTransactionEvents`, which the history screen reads); the
    // overview does not read it.
    state: holdsNothing(model)
      ? null
      : stateOf(
          model,
          jlp,
          prices,
          rule,
          settings,
          { address: held.address, spent: 0n, minutes: 1 },
          rates ?? undefined,
        ),
    unsupported: held.unsupported,
    unfinished: held.unfinished === true,
    hedge: hedgeShown(model, jlp, prices, held.unpinned, held.lots),
    rates,
  };
}

function hedgeShown(
  model: Account,
  jlp: Jlp,
  prices: Prices,
  unpinned: readonly Asset[],
  lots?: PerAsset<bigint>,
): HedgeShown {
  const plan = rebalanceOf(model, jlp, unpinned, lots);
  const inJlp = jlpHolds(jlp, model.jlp);
  const usd = (size: bigint, asset: Asset) => (size * prices[asset]) / 1_000_000_000n;
  return {
    rebalance: Object.values(plan.add).some((size) => size > 0n),
    over: plan.over,
    unhedgeable: plan.unhedgeable,
    assets: ASSETS.map((asset) => ({
      asset,
      held: usd(inJlp[asset], asset),
      short: usd(-model.positions[asset].size, asset),
      market: !unpinned.includes(asset),
    })).filter(({ held, short }) => held > 0n || short > 0n),
    // In the JLP's base units (9 places), up to a whole JLP.
    toEven: (jlpToMatch(model, jlp, plan.over) + 999_999_999n) / 1_000_000_000n,
  };
}

export function exampleAccount(): Held {
  const jlp = jlpBasket(OPENING_PRICES);
  return {
    address: EXAMPLE,
    owner: null,
    model: open(OPENING, jlp, OPENING_PRICES),
    jlp,
    prices: OPENING_PRICES,
    settings: DEFAULT_SETTINGS,
    pendingAt: null,
    unsupported: [],
    unpinned: [],
  };
}

/** The example's yield at 1×, at the same rates: what an owner opening it today would see. */
function exampleRateAtOne(rule: Rule): number {
  const jlp = jlpBasket(OPENING_PRICES);
  // Opened as the strategy screen opens it, so both say the same rate.
  const model = open({ ...OPENING, ...HEDGED_JLP.opening }, jlp, OPENING_PRICES);
  return stateOf(model, jlp, OPENING_PRICES, rule, HEDGED_JLP.settings, {
    address: EXAMPLE,
    spent: 0n,
    minutes: 1,
  }).yield.rate;
}

/** How long a reading serves every part of the page that asks: the header, then the screen. */
const READ_FOR = 10_000;
/** How often a page that is looked at reads the chain again (`ballast-plan.md`, 8.5). */
const READ_EVERY = 30_000;
/** How old a reading may be before the page says it is out of date: two missed readings. */
export const STALE_AFTER = 2 * READ_EVERY + READ_FOR;

/** Whether what is shown of an account is out of date: its last reading failed, or is too old. */
export function isStale(read: AccountState, now: number): boolean {
  return read.status === "done" && (read.stale || now - read.readAt > STALE_AFTER);
}

const readings = new Map<
  Address,
  { readonly at: number; readonly reading: Promise<AccountReading | null> }
>();
let version = 0;
const watchers = new Set<() => void>();

/**
 * The account at `address` as the chain has it; `null` if there is none. The header and the
 * screen of one page share a reading, and one that failed is not kept.
 */
export function accountReading(address: Address): Promise<AccountReading | null> {
  const kept = readings.get(address);
  if (kept !== undefined && Date.now() - kept.at < READ_FOR) {
    return kept.reading;
  }
  const reading = readAccount(rpc, address, { phoenix: { chainOnly: CHAIN_ONLY } });
  readings.set(address, { at: Date.now(), reading });
  reading.catch(() => {
    if (readings.get(address)?.reading === reading) {
      readings.delete(address);
    }
  });
  return reading;
}

/** Forgets what was read, so every part of the page reads again: after a transaction, or a retry. */
export function forgetAccounts(): void {
  readings.clear();
  version += 1;
  for (const watcher of watchers) {
    watcher();
  }
}

/** Has every part of the page read again, if anyone is looking: a kept reading older than `READ_FOR` is not reused. */
function readAgain(): void {
  if (document.visibilityState === "visible") {
    version += 1;
    for (const watcher of watchers) {
      watcher();
    }
  }
}

let timer: number | undefined;

/**
 * Changes whenever accounts are to be read again: after {@link forgetAccounts}, every
 * `READ_EVERY` while the page is looked at, and when it is looked at again.
 */
export function useReadings(): number {
  return useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      if (watchers.size === 1) {
        timer = window.setInterval(readAgain, READ_EVERY);
        document.addEventListener("visibilitychange", readAgain);
      }
      return () => {
        watchers.delete(watcher);
        if (watchers.size === 0) {
          window.clearInterval(timer);
          document.removeEventListener("visibilitychange", readAgain);
        }
      };
    },
    () => version,
  );
}

async function read(address: Address): Promise<(Held & { readonly readAt: number }) | null> {
  const asked = accountReading(address);
  const readAt = readings.get(address)?.at ?? Date.now();
  const reading = await asked;
  if (reading === null) {
    return null;
  }
  const { account, positions } = reading;
  if (!isKnownSettings(account.settings)) {
    throw new Error(`account ${address} has settings this app does not know`);
  }
  return {
    address,
    owner: account.owner,
    model: reading.model,
    jlp: positions.jlp,
    prices: positions.prices,
    settings: account.settings,
    pendingAt: account.pending === null ? null : Number(account.pending.effectiveAt) * 1_000,
    unsupported: reading.unsupported,
    unpinned: unpinnedIn(account),
    unfinished: account.trading === null,
    lots: lotSizes(positions.markets),
    readAt,
  };
}

/**
 * The account at `address`, or the example. It is read again after {@link forgetAccounts},
 * and what was read stays on the page meanwhile, marked stale if the new reading fails; a
 * component keyed by the address starts over.
 */
export function useAccount(address: Address | typeof EXAMPLE): AccountState {
  const [state, setState] = useState<AccountState>({ status: "loading" });
  const round = useReadings();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new round means "read again", but the example reads nothing
  useEffect(() => {
    let current = true;
    // A reading that failed is tried again in the reader's sight.
    setState((was) => (was.status === "done" ? was : { status: "loading" }));
    // The example reads nothing: its yield is at the example's rates.
    const held = address === EXAMPLE ? { ...exampleAccount(), readAt: Date.now() } : read(address);
    const rates = address === EXAMPLE ? null : liveRates();
    Promise.all([held, loadBallastMath(), rates]).then(
      ([found, math, today]) => {
        if (current) {
          setState(
            found === null
              ? { status: "none" }
              : {
                  status: "done",
                  account:
                    address === EXAMPLE
                      ? { ...shown(found, math), atOne: exampleRateAtOne(math) }
                      : shown(found, math, today),
                  readAt: found.readAt,
                  stale: false,
                },
          );
        }
      },
      (error: unknown) => {
        console.error("reading the account failed", error);
        if (current) {
          setState((was) =>
            was.status === "done" ? { ...was, stale: true } : { status: "error" },
          );
        }
      },
    );
    return () => {
      current = false;
    };
  }, [address, address === EXAMPLE ? 0 : round]);
  return state;
}

/** The time now, in Unix milliseconds, told again every second. */
export function useNow(): number {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return Date.now();
}

/**
 * Why the owner cannot now do what adds risk to the account at `address`, or `null`: its
 * data is out of date, as the header says, and the preview would be of another moment
 * (docs/ux/design-system.md). What lowers risk stays available.
 */
export function useStaleReason(address: Address, i18n: Pick<I18n, "t">): string | null {
  return isStale(useAccount(address), useNow()) ? i18n.t("banner.stale.title") : null;
}
