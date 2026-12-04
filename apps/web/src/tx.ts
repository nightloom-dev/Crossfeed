/**
 * A transaction from the owner's click to its landing: simulate, have the wallet sign,
 * send, wait (`ballast-plan.md`, 8.4). The wallet is asked nothing if the simulation says
 * the transaction would fail.
 */
import {
  compile,
  confirmTransaction,
  type ProgramError,
  priorityPrice,
  sendTransaction,
  simulate,
  transactionFee,
  unitLimit,
} from "@ballast/sdk";
import type { I18n, TxPhase } from "@ballast/ui";
import type { Address, Instruction, Signature } from "@solana/kit";
import { useCallback, useState } from "react";
import { forgetAccounts } from "./account.js";
import { rpc } from "./rpc.js";
import { signTransaction } from "./wallet.js";

/** Why a transaction did not go through. */
export type Problem =
  /** The program refused it. */
  | { readonly kind: "program"; readonly error: ProgramError }
  /** The chain or another program refused it; `code` is what it said. */
  | { readonly kind: "chain"; readonly code: string }
  /** The RPC did not answer. */
  | { readonly kind: "rpc" };

export interface TxState {
  readonly phase: TxPhase;
  /** From the click until the transaction has ended one way or another. */
  readonly busy: boolean;
  readonly signature?: Signature;
  /** Why it failed, when it did. */
  readonly problem?: Problem;
  /** A failed transaction that reached the chain and paid its fee. */
  readonly landed?: boolean;
  /** What the transaction the wallet is asked to sign costs, in lamports. */
  readonly fee?: bigint;
}

const IDLE: TxState = { phase: "idle", busy: false };

type RunRpc = Parameters<typeof simulate>[0] &
  Parameters<typeof priorityPrice>[0] &
  Parameters<typeof sendTransaction>[0] &
  Parameters<typeof confirmTransaction>[0] &
  Pick<typeof rpc, "getLatestBlockhash">;

/**
 * Takes `instructions` to the chain, telling `seen` each state on the way. Returns the
 * state it ends in; throws only if the RPC does.
 */
export async function run(
  on: { readonly rpc: RunRpc; readonly sign: (unsigned: Uint8Array) => Promise<Uint8Array> },
  payer: Address,
  instructions: readonly Instruction[],
  seen: (state: TxState) => void,
): Promise<TxState> {
  const { value: lifetime } = await on.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const plan = { payer, instructions, lifetime };
  const [simulated, price] = await Promise.all([
    simulate(on.rpc, plan),
    // An RPC that does not tell recent fees: the transaction goes without a priority fee.
    priorityPrice(on.rpc, instructions).catch(() => 0n),
  ]);
  if (!simulated.ok) {
    return { ...failed(simulated.programError, simulated.error), landed: false };
  }
  // ponytail: the SDK's ceiling on the price; a higher one when transactions expire under load.
  const units = unitLimit(simulated.units);
  const unsigned = compile({ ...plan, units, ...(price > 0n ? { price } : {}) });
  seen({ phase: "awaitingSignature", busy: true, fee: transactionFee(units, price) });
  let signed: Uint8Array;
  try {
    signed = await on.sign(unsigned);
  } catch {
    // The Wallet Standard has no code for a refusal: whatever the wallet throws, nothing was signed.
    return { phase: "rejected", busy: false };
  }
  const signature = await sendTransaction(on.rpc, signed);
  seen({ phase: "sent", busy: true, signature });
  const landing = await confirmTransaction(on.rpc, signature, lifetime.lastValidBlockHeight);
  switch (landing.status) {
    case "confirmed":
      return { phase: "confirmed", busy: false, signature };
    case "expired":
      return { phase: "expired", busy: false, signature };
    case "failed":
      return { ...failed(landing.programError, landing.error), landed: true, signature };
  }
}

/** The problem in what a simulation or a landing reported: the program's error, or what the chain said. */
export function problemOf(error: ProgramError | undefined, raw: unknown): Problem {
  if (error !== undefined) {
    return { kind: "program", error };
  }
  const said =
    typeof raw === "string"
      ? raw
      : JSON.stringify(raw, (_, value) => (typeof value === "bigint" ? Number(value) : value));
  return { kind: "chain", code: said.slice(0, 80) };
}

function failed(error: ProgramError | undefined, raw: unknown): TxState {
  return { phase: "failed", busy: false, problem: problemOf(error, raw) };
}

/** The owner's transaction on a screen: its state, and how to send it. */
export function useTransaction(): {
  readonly state: TxState;
  /** Resolves to whether the transaction was confirmed. */
  send(payer: Address, instructions: readonly Instruction[]): Promise<boolean>;
  reset(): void;
} {
  const [state, setState] = useState(IDLE);
  const send = useCallback(async (payer: Address, instructions: readonly Instruction[]) => {
    setState({ phase: "idle", busy: true });
    const end = await run({ rpc, sign: signTransaction }, payer, instructions, setState).catch(
      (): TxState => ({ phase: "failed", busy: false, problem: { kind: "rpc" }, landed: false }),
    );
    if (end.phase === "confirmed") {
      // What the page read of the account is now out of date.
      forgetAccounts();
    }
    setState(end);
    return end.phase === "confirmed";
  }, []);
  const reset = useCallback(() => setState(IDLE), []);
  return { state, send, reset };
}

/** What to tell the owner about a problem. */
export function problemText(i18n: I18n, problem: Problem): string {
  switch (problem.kind) {
    case "rpc":
      return i18n.t("error.rpcUnavailable");
    case "program":
      switch (problem.error.name) {
        case "AboveBorrowCap":
        case "AboveLendingTrigger":
          return i18n.t("error.program.lendingLimit");
        case "BelowTradingMinimum":
          return i18n.t("error.program.tradingLimit");
        case "WithdrawalPending":
          return i18n.t("error.program.withdrawalPending");
        case "NotTheOwner":
          return i18n.t("error.program.notOwner");
        case "VenueNotOpen":
          return i18n.t("error.program.venueNotOpen");
        case "SettingsNotDue":
          return i18n.t("error.program.settingsNotDue");
        case "PriceChecksMissing":
        case "ObligationStale":
          return i18n.t("error.venueStale", { venue: i18n.t("venue.kamino") });
        default:
          // The rest are the app's own mistakes or rare: the error's name is the code to report.
          return i18n.t("error.unexpected", { code: problem.error.name });
      }
    case "chain":
      return i18n.t("error.unexpected", { code: problem.code });
  }
}
