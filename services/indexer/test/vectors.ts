/**
 * The program's event vectors (ADR 0005, "Vectors"), as the indexer's fixtures: an event's
 * bytes as the program writes them, with its header rewritten for the account, `seq`, slot
 * and time a test needs. The body is the vector's, so every event a test feeds the indexer
 * is one the program can emit.
 */
import { readFileSync } from "node:fs";
import { type Address, getAddressEncoder } from "@solana/kit";
import { fromHex } from "../src/json.js";

interface Vector {
  readonly case: string;
  readonly data: string;
}

/** A vector's decoded event, in its JSON form. */
type Decoded = Readonly<Record<string, unknown>> & { readonly name: string };

export interface Vectors {
  readonly events: readonly (Vector & { readonly event: Decoded })[];
  readonly newer: readonly (Vector & { readonly event: Decoded })[];
  readonly unknown: readonly (Vector & { readonly unknown: Record<string, unknown> })[];
  readonly rejected: readonly Vector[];
}

export const VECTORS = JSON.parse(
  readFileSync(new URL("../../../programs/ballast/vectors/events.json", import.meta.url), "utf8"),
) as Vectors;

/**
 * The bytes of the vector whose case starts with `prefix`, in any of its lists; of the event
 * named `name` when several types share the case ("every field at its largest").
 */
export function vector(prefix: string, name?: string): Uint8Array {
  const all: readonly (Vector & { readonly event?: Decoded })[] = [
    ...VECTORS.events,
    ...VECTORS.newer,
    ...VECTORS.unknown,
    ...VECTORS.rejected,
  ];
  const found = all.filter(
    (one) => one.case.startsWith(prefix) && (name === undefined || one.event?.name === name),
  );
  if (found.length !== 1 || found[0] === undefined) {
    throw new Error(`${found.length} vectors start with "${prefix}"`);
  }
  return fromHex(found[0].data);
}

/**
 * Where the header sits in an event instruction's data: after the 8-byte tag of Anchor's
 * event CPI, the discriminator (8) and the version (1).
 */
const AT = { account: 17, seq: 49, slot: 57, time: 65, end: 73 } as const;

export interface Header {
  /** The event type, when the case names one of each. */
  readonly name?: string;
  readonly account: Address;
  readonly seq: bigint;
  readonly slot?: bigint;
  readonly time?: bigint;
}

/** The vector `prefix`, about `header.account` at `header.seq`, in `slot` at `time`. */
export function event(prefix: string, header: Header): Uint8Array {
  return rewrite(vector(prefix, header.name), header);
}

/** A copy of an event instruction's `bytes` with `header` in place of its own. */
export function rewrite(bytes: Uint8Array, header: Header): Uint8Array {
  const data = new Uint8Array(bytes);
  if (data.length < AT.end) {
    throw new Error("the event is too short to hold a header");
  }
  const view = new DataView(data.buffer);
  data.set(getAddressEncoder().encode(header.account), AT.account);
  view.setBigUint64(AT.seq, header.seq, true);
  view.setBigUint64(AT.slot, header.slot ?? 385_000_000n, true);
  view.setBigInt64(AT.time, header.time ?? 1_765_000_000n, true);
  return data;
}
