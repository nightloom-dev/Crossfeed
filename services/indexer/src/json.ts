/**
 * Values as JSON: 64-bit integers as decimal strings and bytes as hex, the form of the
 * program's vectors (ADR 0005, "Vectors"). The store keeps events in this form and the API
 * serves it, so a JavaScript client never loses a digit of a u64.
 */

/**
 * `T` as JSON: every bigint a decimal string, every byte array hex, the rest as it is.
 * Strings come first: an `Address` is a string with a brand, not an object to map.
 */
export type Jsonified<T> = T extends string
  ? T
  : T extends bigint
    ? string
    : T extends Uint8Array
      ? string
      : T extends readonly (infer U)[]
        ? Jsonified<U>[]
        : T extends object
          ? { [K in keyof T]: Jsonified<T[K]> }
          : T;

/** `value` in its JSON form. */
export function toJson<T>(value: T): Jsonified<T> {
  return convert(value) as Jsonified<T>;
}

function convert(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Uint8Array) {
    return toHex(value);
  }
  if (Array.isArray(value)) {
    return value.map(convert);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convert(item)]));
  }
  return value;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) {
    throw new RangeError("not lowercase hex of whole bytes");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * A u64 as text whose order is its numeric order: twenty digits, zeros first. Keys in the
 * store that a u64 orders (an event's `seq`) are kept this way, since SQLite's integers stop
 * at i64.
 */
export function sortable(value: bigint): string {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`${value} is not a u64`);
  }
  return value.toString().padStart(20, "0");
}

/** The number a {@link sortable} text holds, as a decimal string without the zeros. */
export function unsortable(text: string): string {
  return BigInt(text).toString();
}
