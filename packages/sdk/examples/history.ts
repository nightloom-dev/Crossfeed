/**
 * What happened to an account lately, newest first: the events the program emitted about
 * it, read from the chain without an indexer.
 */
import type { Address } from "@solana/kit";
import { readHistory } from "../src/index.js";

export async function latestEvents(
  rpc: Parameters<typeof readHistory>[0],
  account: Address,
): Promise<readonly string[]> {
  const { transactions } = await readHistory(rpc, account, { limit: 10 });
  return transactions.flatMap(({ signature, slot, events }) =>
    events.map((event) => `slot ${slot}, ${signature.slice(0, 8)}…: ${event.name}`),
  );
}
