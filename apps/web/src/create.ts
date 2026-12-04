/**
 * What creating an account takes (`/new`): the owner's first account and its Kamino
 * position, in one transaction, and what that costs by simulation.
 */
import {
  BALLAST_PROGRAM_ADDRESS,
  createAccountInstruction,
  decodeKaminoReserve,
  findBallastAccountAddress,
  JLP_RESERVE_ADDRESS,
  openKaminoInstruction,
  resolveKaminoAccounts,
  type Simulation,
  simulate,
  USDC_RESERVE_ADDRESS,
} from "@ballast/sdk";
import { DEFAULT_SETTINGS } from "@ballast/sdk/risk";
import { type Address, getBase64Encoder, type Instruction } from "@solana/kit";
import { useEffect, useState } from "react";
import { rpc } from "./rpc.js";

/** The fee of a transaction one wallet signs, in lamports. */
export const SIGNATURE_FEE = 5_000n;

export interface Creation {
  /** The address the account will have. */
  readonly account: Address;
  /** Whether it is there already. */
  readonly exists: boolean;
  readonly instructions: readonly Instruction[];
  /** What a simulation of them found, on the chain as it is now. */
  readonly preview: Simulation;
  /** What the owner pays in all, in lamports: rent and the fee. `null` if the preview failed. */
  readonly cost: bigint | null;
}

export type CreationState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "done"; readonly creation: Creation };

/** Reads what creating `owner`'s account takes. */
export async function planCreation(owner: Address): Promise<Creation> {
  // ponytail: account number 0 only; a free number when the web lets an owner have several.
  const { address: account } = await findBallastAccountAddress(owner, 0);
  const [stored, lifetime, balance] = await Promise.all([
    rpc
      .getMultipleAccounts([account, JLP_RESERVE_ADDRESS, USDC_RESERVE_ADDRESS], {
        encoding: "base64",
      })
      .send(),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(),
    rpc.getBalance(owner, { commitment: "confirmed" }).send(),
  ]);
  const [existing, collateral, debt] = stored.value;
  if (collateral === null || collateral === undefined || debt === null || debt === undefined) {
    throw new Error("the JLP market's reserves are not on this chain");
  }
  const reserve = (data: readonly [string, string]) =>
    decodeKaminoReserve(getBase64Encoder().encode(data[0]) as Uint8Array);
  const kamino = await resolveKaminoAccounts({
    account,
    collateralReserve: reserve(collateral.data),
    debtReserve: reserve(debt.data),
  });
  const instructions = [
    createAccountInstruction({ owner, account, index: 0, settings: DEFAULT_SETTINGS }),
    openKaminoInstruction({ owner, account, kamino }),
  ];
  const preview = await simulate(rpc, { payer: owner, instructions, lifetime: lifetime.value });
  return {
    account,
    exists: existing?.owner === BALLAST_PROGRAM_ADDRESS,
    instructions,
    preview,
    cost:
      preview.ok && preview.payerAfter !== null
        ? BigInt(balance.value) - BigInt(preview.payerAfter)
        : null,
  };
}

export function useCreation(owner: Address | null, attempt: number): CreationState {
  const [state, setState] = useState<CreationState>({ status: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry reads again.
  useEffect(() => {
    if (owner === null) {
      return undefined;
    }
    let live = true;
    setState({ status: "loading" });
    planCreation(owner).then(
      (creation) => live && setState({ status: "done", creation }),
      () => live && setState({ status: "error" }),
    );
    return () => {
      live = false;
    };
  }, [owner, attempt]);
  return state;
}
