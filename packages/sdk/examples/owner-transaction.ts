/**
 * An owner's transaction from its instructions to its landing: simulate, offer the
 * priority fee recent blocks asked, have the wallet sign, send, wait. The SDK never
 * signs: `sign` is the wallet's.
 */
import type { Address, GetLatestBlockhashApi, Instruction, Rpc } from "@solana/kit";
import {
  compile,
  confirmTransaction,
  type Landing,
  priorityPrice,
  sendTransaction,
  simulate,
  unitLimit,
} from "../src/index.js";

type Chain = Rpc<GetLatestBlockhashApi> &
  Parameters<typeof simulate>[0] &
  Parameters<typeof priorityPrice>[0] &
  Parameters<typeof sendTransaction>[0] &
  Parameters<typeof confirmTransaction>[0];

export async function sendAsOwner(
  rpc: Chain,
  sign: (unsigned: Uint8Array) => Promise<Uint8Array>,
  payer: Address,
  instructions: readonly Instruction[],
): Promise<Landing> {
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const plan = { payer, instructions, lifetime };
  // What it would use, or why the program would refuse it: nobody is asked to sign a failure.
  const simulated = await simulate(rpc, plan);
  if (!simulated.ok) {
    throw new Error(`refused: ${simulated.programError?.name ?? "by the chain"}`);
  }
  const price = await priorityPrice(rpc, instructions);
  const signed = await sign(compile({ ...plan, units: unitLimit(simulated.units), price }));
  const signature = await sendTransaction(rpc, signed);
  return await confirmTransaction(rpc, signature, lifetime.lastValidBlockHeight);
}
