/**
 * What creating an account takes (`/new`; `docs/ux/flows.md`, 3), a step a transaction: the
 * owner's account with its Kamino position; then the trading account Phoenix registers and
 * activates for it, in a transaction Phoenix's API builds, co-signs and sends; then
 * `open_phoenix`, which pins that account and the strategies' markets. Each step is read from
 * the chain, so one left half-way goes on where it stopped.
 */
import {
  BALLAST_PROGRAM_ADDRESS,
  buildPhoenixRegistration,
  createAccountInstruction,
  decodeBallastAccount,
  decodeKaminoReserve,
  findBallastAccountAddress,
  JLP_RESERVE_ADDRESS,
  openKaminoInstruction,
  openPhoenixInstruction,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_ORDERBOOKS,
  PhoenixRegistrationError,
  phoenixSplinesAddress,
  phoenixTraderAddress,
  phoenixTraderCanDeposit,
  resolveKaminoAccounts,
  SIGNATURE_FEE,
  type Simulation,
  sendPhoenixRegistration,
  simulate,
  USDC_RESERVE_ADDRESS,
} from "@ballast/sdk";
import { HEDGED_JLP } from "@ballast/sdk/risk";
import { type Address, getBase64Encoder, type Instruction } from "@solana/kit";
import { useEffect, useState } from "react";
import { CHAIN_ONLY, rpc } from "./rpc.js";
import type { Submit } from "./tx.js";

/**
 * What is left to do: the account and Kamino; Phoenix's registration; pinning Phoenix. In
 * this order, each a transaction the owner signs.
 */
export const STEPS = ["account", "register", "pin"] as const;
export type Step = (typeof STEPS)[number];

export interface Creation {
  /** The address the account has, or will have. */
  readonly account: Address;
  /** The step to take now; `null` when the account is there with both venues. */
  readonly step: Step | null;
  readonly instructions: readonly Instruction[];
  /** Who the signed transaction goes to in place of the RPC: Phoenix's API, for a registration. */
  readonly submit?: Submit;
  /** What a simulation of them found, on the chain as it is now. */
  readonly preview: Simulation;
  /** What the owner pays for this step, in lamports: rent and `fee`. `null` if the preview failed. */
  readonly cost: bigint | null;
  /** The network's fee in `cost`: a signature's, and Phoenix's too in a registration. */
  readonly fee: bigint;
}

export type CreationState =
  | { readonly status: "loading" }
  /**
   * `refused`: Phoenix's API answered a registration the owner must not be asked to sign.
   * `phoenix`: before anything is signed, Phoenix's API didn't answer (`down`) or turned the
   * owner away (`blocked`, its region rules).
   */
  | {
      readonly status: "error";
      readonly refused: boolean;
      readonly phoenix?: "down" | "blocked";
    }
  | { readonly status: "done"; readonly creation: Creation };

/** Phoenix's API failed before the first step: nothing was created, nothing is paid. */
export class PhoenixUnavailableError extends Error {
  override readonly name = "PhoenixUnavailableError";
  constructor(readonly blocked: boolean) {
    super(blocked ? "Phoenix's API refused this visitor" : "Phoenix's API did not answer");
  }
}

/**
 * Asks Phoenix's API to build the registration the second step will need, and signs nothing:
 * an owner it turns away learns so before paying the first step's rent.
 */
async function phoenixWillRegister(who: { authority: Address; payer: Address }): Promise<void> {
  try {
    await buildPhoenixRegistration(who);
  } catch (error) {
    if (error instanceof PhoenixRegistrationError) {
      throw error;
    }
    // 403 and 451 are how an API turns a region away; anything else is an API that is down.
    throw new PhoenixUnavailableError(/HTTP (403|451)\b/u.test(String(error)));
  }
}

const bytes = (data: readonly [string, string]) => getBase64Encoder().encode(data[0]) as Uint8Array;

/** Reads what is left of creating `owner`'s account, and the transaction of its next step. */
export async function planCreation(owner: Address): Promise<Creation> {
  // Known limit: account number 0 only. If an owner may have several, this needs a free number.
  const { address: account } = await findBallastAccountAddress(owner, 0);
  const trader = await phoenixTraderAddress(account);
  const [stored, lifetime, balance] = await Promise.all([
    rpc
      .getMultipleAccounts([account, JLP_RESERVE_ADDRESS, USDC_RESERVE_ADDRESS, trader], {
        encoding: "base64",
        // The step before this one was confirmed a moment ago.
        commitment: "confirmed",
      })
      .send(),
    rpc.getLatestBlockhash({ commitment: "confirmed" }).send(),
    rpc.getBalance(owner, { commitment: "confirmed" }).send(),
  ]);
  const [existing, collateral, debt, trading] = stored.value;
  let step: Step | null;
  let instructions: readonly Instruction[];
  let submit: Submit | undefined;
  if (existing?.owner !== BALLAST_PROGRAM_ADDRESS) {
    if (collateral === null || collateral === undefined || debt === null || debt === undefined) {
      throw new Error("the JLP market's reserves are not on this chain");
    }
    const kamino = await resolveKaminoAccounts({
      account,
      collateralReserve: decodeKaminoReserve(bytes(collateral.data)),
      debtReserve: decodeKaminoReserve(bytes(debt.data)),
    });
    if (!CHAIN_ONLY) {
      await phoenixWillRegister({ authority: account, payer: owner });
    }
    step = "account";
    instructions = [
      // The strategy's settings from the start: some of them (a lower return threshold) would
      // otherwise wait for the settings' delay, and opening the strategy would go without them.
      createAccountInstruction({ owner, account, index: 0, settings: HEDGED_JLP.settings }),
      openKaminoInstruction({ owner, account, kamino }),
    ];
  } else if (decodeBallastAccount(bytes(existing.data)).trading !== null) {
    step = null;
    instructions = [];
  } else if (
    trading?.owner === PHOENIX_ETERNAL_ADDRESS &&
    phoenixTraderCanDeposit(bytes(trading.data))
  ) {
    step = "pin";
    instructions = [
      openPhoenixInstruction({
        owner,
        account,
        traderAccount: trader,
        markets: await Promise.all(
          Object.values(PHOENIX_ORDERBOOKS).map(async (orderbook) => ({
            orderbook,
            splines: await phoenixSplinesAddress(orderbook),
          })),
        ),
      }),
    ];
  } else {
    if (CHAIN_ONLY) {
      // Phoenix's API registers on mainnet; a fork's node does it itself.
      throw new Error(`on a fork the node registers the trader: fork_onboardTrader ["${account}"]`);
    }
    // Not registered, or registered and not activated: Phoenix's API builds what is missing.
    const who = { authority: account, payer: owner };
    step = "register";
    ({ instructions } = await buildPhoenixRegistration(who));
    submit = (transaction) => sendPhoenixRegistration({ transaction, ...who });
  }
  const preview: Simulation =
    step === null
      ? { ok: true, units: 0, payerAfter: null, logs: [] }
      : await simulate(rpc, {
          payer: owner,
          instructions,
          lifetime: lifetime.value,
          bare: submit !== undefined,
        });
  return {
    account,
    step,
    instructions,
    ...(submit === undefined ? {} : { submit }),
    preview,
    cost:
      preview.ok && preview.payerAfter !== null
        ? BigInt(balance.value) - BigInt(preview.payerAfter)
        : null,
    // Phoenix's onboarder signs a registration too, and the payer pays for both signatures.
    fee: submit === undefined ? SIGNATURE_FEE : 2n * SIGNATURE_FEE,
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
      (error: unknown) =>
        live &&
        setState({
          status: "error",
          refused: error instanceof PhoenixRegistrationError,
          ...(error instanceof PhoenixUnavailableError
            ? { phoenix: error.blocked ? "blocked" : "down" }
            : {}),
        }),
    );
    return () => {
      live = false;
    };
  }, [owner, attempt]);
  return state;
}
