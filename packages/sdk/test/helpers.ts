/** Test helpers: the JSON form of the vectors, and files generated from them. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

/** Set by `make vectors`: rewrite the generated files instead of checking them. */
// biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
export const UPDATE = process.env["BALLAST_UPDATE_SDK"] === "1";

/** Expects the file at `url` to hold `content`; with {@link UPDATE} it is written first. */
export function expectGenerated(url: URL, content: string): void {
  if (UPDATE) {
    writeFileSync(url, content);
  }
  const current = existsSync(url) ? readFileSync(url, "utf8") : "";
  expect(current, `${fileURLToPath(url)} is stale: run \`make vectors\` and review the diff`).toBe(
    content,
  );
}

export function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** The vectors' JSON form of a decoded value: bigints as strings, bytes as hex. */
export function toJson(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Uint8Array) {
    return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  if (Array.isArray(value)) {
    return value.map(toJson);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)]));
  }
  return value;
}
