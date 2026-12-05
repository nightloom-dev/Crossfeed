/**
 * Phoenix's withdraw queue (`docs/reference/venues.md`, "The withdraw queue"), read as the
 * program reads it (`venues/phoenix/queue.rs`): the header's two fees, then the trader's active
 * requests, walked from the deque's head for as many nodes as the allocator counts. The walk
 * reads 2,048 nodes at most, Phoenix's capacity, and refuses a link outside the account rather
 * than loop.
 */
import { type Address, getAddressEncoder } from "@solana/kit";
import { VenueDataError } from "./hawkeye.js";

/** Phoenix's discriminant of the withdraw queue: the first eight bytes of SHA-256 of `account:withdraw_queue`. */
export const QUEUE_DISCRIMINANT = Uint8Array.of(0x7d, 0x3b, 0x5e, 0x6c, 0xab, 0x10, 0x2b, 0xe4);
/** How many requests the queue holds at most. */
export const QUEUE_CAPACITY = 2_048;
/** Where the nodes start, and the size of one. A node's index counts from one, zero being none. */
export const NODES_AT = 144;
export const NODE_LEN = 104;
/** The size of the account. */
export const QUEUE_LEN = NODES_AT + NODE_LEN * QUEUE_CAPACITY;

/** The header: the immediate withdrawal's fee, the enqueueing fee, the head, the count. */
const IMMEDIATE_FEE_AT = 64;
const ENQUEUEING_FEE_AT = 72;
const HEAD_AT = 120;
const SIZE_AT = 128;
/** A node: the next node's index, then the request's trader account, amount and state. */
const NODE_NEXT = 4;
const NODE_TRADER = 8;
const NODE_AMOUNT = 72;
const NODE_STATE = 98;
/**
 * The states of a request Phoenix has finished with: paid, rejected, dropped, cancelled. Every
 * other state is active, one this CLI does not know included: a request Phoenix still holds
 * may yet be paid.
 */
const TERMINAL_STATES = new Set([4, 5, 6, 7]);

/** What the queue says of one trader. Money is in quote lots: micro-dollars. */
export interface QueueReading {
  /** The fee of an immediate withdrawal. */
  readonly immediateFee: bigint;
  /** The fee the crank takes from the trader's collateral when it pays a queued request. */
  readonly enqueueingFee: bigint;
  /** The trader's active requests: Phoenix allows one, as a new one replaces it. */
  readonly requests: number;
  /** What they ask for together. */
  readonly amount: bigint;
}

const encoder = getAddressEncoder();

/** Reads the queue's data for the trader account `trader`. Throws {@link VenueDataError}. */
export function readQueue(data: Uint8Array, trader: Address): QueueReading {
  if (data.length !== QUEUE_LEN || QUEUE_DISCRIMINANT.some((byte, i) => data[i] !== byte)) {
    throw new VenueDataError("Phoenix's withdraw queue is not the size or the kind this CLI reads");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const size = view.getBigUint64(SIZE_AT, true);
  if (size > BigInt(QUEUE_CAPACITY)) {
    throw new VenueDataError(
      `Phoenix's withdraw queue counts ${size} requests, more than it holds`,
    );
  }
  const ours = encoder.encode(trader);
  let requests = 0;
  let amount = 0n;
  let index = view.getUint32(HEAD_AT, true);
  for (let walked = 0n; walked < size; walked += 1n) {
    if (index < 1 || index > QUEUE_CAPACITY) {
      throw new VenueDataError(`Phoenix's withdraw queue links to node ${index}, which it has not`);
    }
    const node = NODES_AT + NODE_LEN * (index - 1);
    const isOurs = ours.every((byte, i) => data[node + NODE_TRADER + i] === byte);
    if (isOurs && !TERMINAL_STATES.has(view.getUint8(node + NODE_STATE))) {
      requests += 1;
      amount += view.getBigUint64(node + NODE_AMOUNT, true);
    }
    index = view.getUint32(node + NODE_NEXT, true);
  }
  return {
    immediateFee: view.getBigUint64(IMMEDIATE_FEE_AT, true),
    enqueueingFee: view.getBigUint64(ENQUEUEING_FEE_AT, true),
    requests,
    amount,
  };
}
