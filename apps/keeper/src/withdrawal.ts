/**
 * The withdrawal's second step (ADR 0012, "The withdrawal's second step"): while an account
 * records a withdrawal a remedy asked for, the keeper shows `finish_withdrawal` where the
 * payout is, and runs Phoenix's crank with it while the request is still queued.
 */
import type { AutopilotWithdrawal, Simulation } from "@ballast/sdk";
import type { Address, Instruction } from "@solana/kit";
import type { TokenHolding } from "./chain.js";
import { answerOf } from "./probe.js";

/**
 * The token account to name as the payout's: the associated one if it holds the amount
 * asked, else another of the account's that does, else the associated one, where the crank
 * pays. Whoever runs the crank chooses where the payout lands (review A-1).
 */
export function payoutAccount(
  record: AutopilotWithdrawal,
  holdings: readonly TokenHolding[],
  associated: Address,
): Address {
  const holds = (holding: TokenHolding) => holding.amount >= record.amount;
  if (holdings.some((holding) => holding.address === associated && holds(holding))) {
    return associated;
  }
  return holdings.find(holds)?.address ?? associated;
}

/** What the second step found. */
export type FinishVerdict =
  /** Send `instructions`: the program finishes, notes a miss, or clears an expired record. */
  | {
      readonly kind: "send";
      readonly instructions: readonly Instruction[];
      readonly units: number;
      /** Whether Phoenix's crank runs first. */
      readonly crank: boolean;
    }
  /** The request is still in Phoenix's queue, and the crank cannot pay it yet. */
  | { readonly kind: "queued" }
  /** The payout was missed and the window since is still open. */
  | { readonly kind: "windowOpen" }
  /** No record any more: it cleared since the account was read. */
  | { readonly kind: "none" }
  /** Something the program does not expect. */
  | { readonly kind: "broken"; readonly reason: string };

export interface FinishInput {
  readonly simulate: (instructions: readonly Instruction[]) => Promise<Simulation>;
  /** `finish_withdrawal` naming `payout`, with whatever must come before it. */
  readonly finish: (payout: Address) => readonly Instruction[];
  /** The crank and `finish_withdrawal` naming the associated account, in one transaction. */
  readonly crankAndFinish: () => readonly Instruction[];
  readonly payout: Address;
}

/**
 * Simulates `finish_withdrawal` naming the payout account; while the request is still
 * queued, simulates it again after the crank. Throws only if the RPC does.
 */
export async function finishStep(input: FinishInput): Promise<FinishVerdict> {
  const instructions = input.finish(input.payout);
  const answer = answerOf(await input.simulate(instructions));
  if (answer.kind === "runs") {
    return { kind: "send", instructions, units: answer.units, crank: false };
  }
  if (answer.kind === "failed") {
    return { kind: "broken", reason: answer.reason };
  }
  switch (answer.error) {
    case "WithdrawalNotPaid":
      break;
    case "PayoutNotFound":
      return { kind: "windowOpen" };
    case "NoPendingWithdrawal":
      return { kind: "none" };
    default:
      return { kind: "broken", reason: answer.error };
  }
  const cranked = input.crankAndFinish();
  const after = answerOf(await input.simulate(cranked));
  if (after.kind === "runs") {
    return { kind: "send", instructions: cranked, units: after.units, crank: true };
  }
  // Without the budget for it, the crank succeeds and pays nothing (the fork's
  // `a_withdrawal_beyond_the_budget_waits_until_the_crank_pays_it`): the request is still
  // queued after it. A crank that fails is something else, and is told as such.
  if (after.kind === "refused" && after.error === "WithdrawalNotPaid") {
    return { kind: "queued" };
  }
  return { kind: "broken", reason: after.kind === "failed" ? after.reason : after.error };
}
