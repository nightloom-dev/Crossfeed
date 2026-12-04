/**
 * A Ballast account for the overview: read from the chain, then the SDK's model builds what
 * the screen shows (`@ballast/sdk/risk`, `stateOf`). The example is the strategy as the
 * model opens it, at the model's round prices: it reads nothing.
 */
import { loadBallastMath, type Settings } from "@ballast/math";
import { isKnownSettings, readAccount } from "@ballast/sdk";
import {
  type Account,
  DEFAULT_SETTINGS,
  hasPositions,
  type Jlp,
  jlpBasket,
  OPENING,
  OPENING_PRICES,
  open,
  type Prices,
  type Rule,
  type State,
  stateOf,
} from "@ballast/sdk/risk";
import type { Address } from "@solana/kit";
import { useEffect, useState } from "react";
import { EXAMPLE, rpc } from "./rpc.js";

/** What the overview shows of an account. */
export interface AccountShown {
  /** The autopilot's settings in force. */
  readonly settings: Settings;
  /** When settings waiting for the time lock take effect, in milliseconds; `null` if none wait. */
  readonly pendingAt: number | null;
  /** `null` for an account that holds nothing. */
  readonly state: State | null;
  /** Positions the model doesn't cover: other markets, isolated subaccounts. */
  readonly unsupported: readonly string[];
}

export type AccountState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  /** No Ballast account at the address. */
  | { readonly status: "none" }
  | { readonly status: "done"; readonly account: AccountShown };

/** The capital the example opens with. */
export const EXAMPLE_CAPITAL = OPENING.capital;

interface Held {
  readonly address: string;
  readonly model: Account;
  readonly jlp: Jlp;
  readonly prices: Prices;
  readonly settings: Settings;
  readonly pendingAt: number | null;
  readonly unsupported: readonly string[];
}

/** What the screen shows of what an account holds. */
export function shown(held: Held, rule: Rule): AccountShown {
  const { model, jlp, prices, settings } = held;
  const empty =
    model.jlp === 0n &&
    model.debt === 0n &&
    model.margin === 0n &&
    model.idle === 0n &&
    !hasPositions(model);
  return {
    settings,
    pendingAt: held.pendingAt,
    // ponytail: no history yet, so the yield counts no fees of the autopilot's past actions.
    // The events' reader (`readTransactionEvents`) gives them once the account screen has a history.
    state: empty
      ? null
      : stateOf(model, jlp, prices, rule, settings, {
          address: held.address,
          spent: 0n,
          minutes: 1,
        }),
    unsupported: held.unsupported,
  };
}

export function exampleAccount(): Held {
  const jlp = jlpBasket(OPENING_PRICES);
  return {
    address: EXAMPLE,
    model: open(OPENING, jlp, OPENING_PRICES),
    jlp,
    prices: OPENING_PRICES,
    settings: DEFAULT_SETTINGS,
    pendingAt: null,
    unsupported: [],
  };
}

async function read(address: Address): Promise<Held | null> {
  const reading = await readAccount(rpc, address);
  if (reading === null) {
    return null;
  }
  const { account, positions } = reading;
  if (!isKnownSettings(account.settings)) {
    throw new Error(`account ${address} has settings this app does not know`);
  }
  return {
    address,
    model: reading.model,
    jlp: positions.jlp,
    prices: positions.prices,
    settings: account.settings,
    pendingAt: account.pending === null ? null : Number(account.pending.effectiveAt) * 1_000,
    unsupported: reading.unsupported,
  };
}

/** The account at `address`, or the example. A component keyed by the attempt reads it again. */
export function useAccount(address: Address | typeof EXAMPLE): AccountState {
  const [state, setState] = useState<AccountState>({ status: "loading" });
  useEffect(() => {
    let current = true;
    setState({ status: "loading" });
    const held = address === EXAMPLE ? exampleAccount() : read(address);
    Promise.all([held, loadBallastMath()]).then(
      ([found, math]) => {
        if (current) {
          setState(
            found === null ? { status: "none" } : { status: "done", account: shown(found, math) },
          );
        }
      },
      (error: unknown) => {
        console.error("reading the account failed", error);
        if (current) {
          setState({ status: "error" });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [address]);
  return state;
}
