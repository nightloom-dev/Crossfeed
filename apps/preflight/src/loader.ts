/**
 * The upgradeable BPF loader's two accounts: the program, which points at its data, and the
 * program data, which holds the upgrade authority and the bytes. Layouts are the loader's
 * `UpgradeableLoaderState` in bincode: a `u32` tag, then the variant's fields.
 */
import { type Address, address, getAddressDecoder } from "@solana/kit";

export const UPGRADEABLE_LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");

/** Where the program's bytes start in its program data account. */
export const PROGRAM_DATA_HEADER = 45;

const decoder = getAddressDecoder();
const tag = (data: Uint8Array) =>
  new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);

/** The program data's address, from the program account; `null` if `data` is not one. */
export function programDataAddress(data: Uint8Array): Address | null {
  return data.length >= 36 && tag(data) === 2 ? decoder.decode(data.subarray(4, 36)) : null;
}

export interface ProgramData {
  /** The slot it was last deployed or upgraded in. */
  readonly slot: bigint;
  /** Who may upgrade it; `null` once it is final. */
  readonly authority: Address | null;
  /** The program's size in bytes. */
  readonly size: number;
}

/** Reads a program data account; `null` if `data` is not one. */
export function readProgramData(data: Uint8Array): ProgramData | null {
  if (data.length < 13 || tag(data) !== 3) {
    return null;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const slot = view.getBigUint64(4, true);
  const authority = data[12] === 1 ? decoder.decode(data.subarray(13, PROGRAM_DATA_HEADER)) : null;
  return { slot, authority, size: Math.max(0, data.length - PROGRAM_DATA_HEADER) };
}
