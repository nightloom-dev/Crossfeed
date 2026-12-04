/** Files generated from the tokens, and the check that they are current. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

/** Set by `make tokens`: rewrite the generated files instead of checking them. */
// biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
export const UPDATE = process.env["BALLAST_UPDATE_TOKENS"] === "1";

/**
 * Expects the file at `url` to hold `content`. With {@link UPDATE} it is written first;
 * review the diff of a rewritten file as you would code.
 */
export function expectGenerated(url: URL, content: string): void {
  if (UPDATE) {
    writeFileSync(url, content);
  }
  const current = existsSync(url) ? readFileSync(url, "utf8") : "";
  expect(current, `${fileURLToPath(url)} is stale: run \`make tokens\` and review the diff`).toBe(
    content,
  );
}
