/**
 * Runs the wallet check: reads the wallet on mainnet and Phoenix's API, then the SDK's
 * model.
 */
import { loadBallastMath } from "@ballast/math";
import { checkWallet, readWallet, type WalletCheck, type WalletPositions } from "@ballast/sdk";
import {
  ASSETS,
  aloneHeadroom,
  HEDGED_JLP,
  jlpBasket,
  movePrices,
  OPENING_PRICES,
  open,
} from "@ballast/sdk/risk";
import { type Address, address } from "@solana/kit";
import { useEffect, useState } from "react";
import { CHAIN_ONLY, EXAMPLE, rpc } from "./rpc.js";

/** The example's JLP on Kamino, in micro-dollars: all of it its owner's own money. */
export const EXAMPLE_JLP = 20_000_000_000n;

const SYMBOLS = { sol: "SOL", eth: "ETH", btc: "BTC" } as const;

/**
 * The example: the position Crossfeed is for, held by hand. JLP on Kamino, its crypto shorted
 * on Phoenix, the margin borrowed against the JLP, as Hedged JLP opens it, so that the check
 * differs from it by the autopilot alone. Made up, at the model's round prices, so it shows
 * the same result whatever the market and the network do. Its addresses are a placeholder
 * nothing displays.
 */
function examplePositions(): WalletPositions {
  const nobody = address("11111111111111111111111111111111");
  const jlp = jlpBasket(OPENING_PRICES);
  const held = open({ ...HEDGED_JLP.opening, capital: EXAMPLE_JLP }, jlp, OPENING_PRICES);
  // Phoenix liquidates the account as a whole: each short's price where it does, if crypto
  // moves together.
  const rise = aloneHeadroom(held, jlp, OPENING_PRICES).phoenix;
  const liquidation = rise === null ? null : movePrices(OPENING_PRICES, rise);
  return {
    wallet: nobody,
    kamino: [{ address: nobody, jlp: held.jlp, collateralValue: EXAMPLE_JLP, debt: held.debt }],
    phoenix: {
      slot: 0n,
      subaccounts: [
        {
          index: 0,
          collateral: held.margin,
          margin: null,
          positions: ASSETS.map((asset) => ({
            symbol: SYMBOLS[asset],
            baseLots: held.positions[asset].size,
            entryPrice: OPENING_PRICES[asset],
            liquidationPrice: liquidation?.[asset] ?? null,
          })),
        },
      ],
    },
    // The model's sizes are in billionths of a token: a lot of the example is one.
    markets: new Map(
      ASSETS.map((asset) => [
        SYMBOLS[asset],
        { symbol: SYMBOLS[asset], baseLotsDecimals: 9, markPrice: OPENING_PRICES[asset] },
      ]),
    ),
    prices: OPENING_PRICES,
    jlp,
  };
}

export type CheckState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "done"; readonly check: WalletCheck };

/** The check of `wallet`, or of the example. A component keyed by the attempt runs it again. */
export function useWalletCheck(wallet: Address | typeof EXAMPLE): CheckState {
  const [state, setState] = useState<CheckState>({ status: "loading" });
  useEffect(() => {
    let current = true;
    setState({ status: "loading" });
    const positions =
      wallet === EXAMPLE
        ? examplePositions()
        : readWallet(rpc, wallet, CHAIN_ONLY ? { payer: wallet, chainOnly: true } : {});
    Promise.all([positions, loadBallastMath()]).then(
      ([read, math]) => {
        if (current) {
          setState({ status: "done", check: checkWallet(read, math) });
        }
      },
      (error: unknown) => {
        console.error("wallet check failed", error);
        if (current) {
          setState({ status: "error" });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [wallet]);
  return state;
}
