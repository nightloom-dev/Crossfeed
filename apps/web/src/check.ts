/**
 * Runs the wallet check: reads the wallet on mainnet and Phoenix's API, then the SDK's
 * model.
 */
import { loadBallastMath } from "@ballast/math";
import { checkWallet, readWallet, type WalletCheck, type WalletPositions } from "@ballast/sdk";
import { JLP_PRICE, jlpBasket, NANO, OPENING_PRICES } from "@ballast/sdk/risk";
import { type Address, address } from "@solana/kit";
import { useEffect, useState } from "react";
import { CHAIN_ONLY, EXAMPLE, rpc } from "./rpc.js";

/** The example's JLP on Kamino and the loan against it, in micro-dollars. */
export const EXAMPLE_JLP = 20_000_000_000n;
export const EXAMPLE_DEBT = 15_000_000_000n;

/**
 * The example: made up, at the model's round prices, so it shows the same result whatever
 * the market and the network do. Its addresses are a placeholder nothing displays.
 */
function examplePositions(): WalletPositions {
  const nobody = address("11111111111111111111111111111111");
  return {
    wallet: nobody,
    kamino: [
      {
        address: nobody,
        jlp: (EXAMPLE_JLP * NANO) / JLP_PRICE,
        collateralValue: EXAMPLE_JLP,
        debt: EXAMPLE_DEBT,
      },
    ],
    phoenix: { slot: 0n, subaccounts: [] },
    markets: new Map(),
    prices: OPENING_PRICES,
    jlp: jlpBasket(OPENING_PRICES),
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
