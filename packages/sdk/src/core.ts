/**
 * Addresses, constants and the byte codec every other module uses.
 *
 * The values here mirror the program (`docs/reference/*.md`); the tests compare them with
 * the golden vectors in `programs/ballast/vectors/`. The program id is the deployed
 * program's, its `declare_id!`; `scripts/set-program.mjs` changes it and the event authority
 * together.
 */
import { type Address, address, getAddressDecoder, getAddressEncoder } from "@solana/kit";

/** The Ballast program. */
export const BALLAST_PROGRAM_ADDRESS: Address = address(
  "HAxZYrQ5WtbvsoooEEYGDKY7q9oYLgmHpNnNcEkExXJp",
);

/** The program address that signs every event (ADR 0005). Nothing creates it. */
export const EVENT_AUTHORITY_ADDRESS: Address = address(
  "9XKqnyUEVwH6nXGFKPutzo7HcEuY98PMzhCApirKwoKh",
);

/** The System program, which `create_account` calls. */
export const SYSTEM_PROGRAM_ADDRESS: Address = address("11111111111111111111111111111111");

const addressDecoder = getAddressDecoder();
const addressEncoder = getAddressEncoder();

/** Reads little-endian fields from a fixed position in a byte array. */
export class ByteReader {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length(): number {
    return this.#bytes.length;
  }

  u8(offset: number): number {
    return this.#view.getUint8(offset);
  }

  u16(offset: number): number {
    return this.#view.getUint16(offset, true);
  }

  u32(offset: number): number {
    return this.#view.getUint32(offset, true);
  }

  u64(offset: number): bigint {
    return this.#view.getBigUint64(offset, true);
  }

  i64(offset: number): bigint {
    return this.#view.getBigInt64(offset, true);
  }

  address(offset: number): Address {
    return addressDecoder.decode(this.bytes(offset, 32));
  }

  /** A copy of `length` bytes from `offset`. */
  bytes(offset: number, length: number): Uint8Array {
    if (offset + length > this.#bytes.length) {
      throw new RangeError(`bytes ${offset}..${offset + length} are past the end`);
    }
    return this.#bytes.slice(offset, offset + length);
  }

  /** Whether `length` bytes from `offset` are all zero. */
  isZero(offset: number, length: number): boolean {
    return this.bytes(offset, length).every((byte) => byte === 0);
  }
}

/**
 * Writes little-endian fields in order. Every value is range-checked: a `DataView` would
 * silently wrap a number that does not fit, and the program would get another value.
 */
export class ByteWriter {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  #offset = 0;

  constructor(length: number) {
    this.#bytes = new Uint8Array(length);
    this.#view = new DataView(this.#bytes.buffer);
  }

  u8(value: number, field: string): this {
    this.#view.setUint8(this.#advance(1), unsigned(value, 8, field));
    return this;
  }

  u16(value: number, field: string): this {
    this.#view.setUint16(this.#advance(2), unsigned(value, 16, field), true);
    return this;
  }

  u32(value: number, field: string): this {
    this.#view.setUint32(this.#advance(4), unsigned(value, 32, field), true);
    return this;
  }

  u64(value: bigint, field: string): this {
    if (typeof value !== "bigint" || BigInt.asUintN(64, value) !== value) {
      throw new RangeError(`${field} must be a bigint in [0, 2^64), got ${String(value)}`);
    }
    this.#view.setBigUint64(this.#advance(8), value, true);
    return this;
  }

  i64(value: bigint, field: string): this {
    if (typeof value !== "bigint" || BigInt.asIntN(64, value) !== value) {
      throw new RangeError(`${field} must be a bigint within 64 signed bits, got ${String(value)}`);
    }
    this.#view.setBigInt64(this.#advance(8), value, true);
    return this;
  }

  address(value: Address): this {
    this.#bytes.set(addressEncoder.encode(value), this.#advance(32));
    return this;
  }

  /** The written bytes. Throws if fewer were written than the length given. */
  finish(): Uint8Array {
    if (this.#offset !== this.#bytes.length) {
      throw new Error(`wrote ${this.#offset} of ${this.#bytes.length} bytes`);
    }
    return this.#bytes;
  }

  #advance(size: number): number {
    const at = this.#offset;
    if (at + size > this.#bytes.length) {
      throw new RangeError(`writing ${size} bytes at ${at} overflows ${this.#bytes.length}`);
    }
    this.#offset += size;
    return at;
  }
}

function unsigned(value: number, bits: number, field: string): number {
  if (!Number.isInteger(value) || value < 0 || value >= 2 ** bits) {
    throw new RangeError(`${field} must be an integer in [0, 2^${bits}), got ${String(value)}`);
  }
  return value;
}

/** Whether `bytes` starts with `prefix`. */
export function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return bytes.length >= prefix.length && prefix.every((byte, i) => bytes[i] === byte);
}
