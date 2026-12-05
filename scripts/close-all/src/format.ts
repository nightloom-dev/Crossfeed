/**
 * How the CLI says amounts and errors to the owner: base units in whole tokens, exactly, and
 * an error in one short line.
 */
import { JLP_MINT, PHOENIX_USDC_MINT, USDC_MINT } from "@ballast/sdk";
import type { Address } from "@solana/kit";

/** `value` base units of a token with `decimals` decimals, in whole tokens, every digit kept. */
export function units(value: bigint, decimals: number): string {
  const sign = value < 0n ? "-" : "";
  const magnitude = value < 0n ? -value : value;
  if (decimals === 0) {
    return `${sign}${magnitude}`;
  }
  const scale = 10n ** BigInt(decimals);
  const fraction = (magnitude % scale).toString().padStart(decimals, "0");
  return `${sign}${magnitude / scale}.${fraction}`;
}

/** Micro-dollars, or base units of USDC, as dollars: `12.500000 USDC`. */
export function usdc(value: bigint): string {
  return `${units(value, 6)} USDC`;
}

/** Lamports as SOL. */
export function sol(lamports: bigint): string {
  return `${units(lamports, 9)} SOL`;
}

/** The venues' tokens: their names and decimals. */
const KNOWN = new Map<Address, { readonly name: string; readonly decimals: number }>([
  [USDC_MINT, { name: "USDC", decimals: 6 }],
  [PHOENIX_USDC_MINT, { name: "Phoenix's wrapped USDC", decimals: 6 }],
  [JLP_MINT, { name: "JLP", decimals: 6 }],
]);

/** `value` base units of `mint`: in whole tokens for the venues', in base units for any other. */
export function tokens(value: bigint, mint: Address): string {
  const known = KNOWN.get(mint);
  return known === undefined
    ? `${value} base units of the mint ${mint}`
    : `${units(value, known.decimals)} ${known.name}`;
}

/** An error, a transaction error included, in one short line. */
export function describe(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  try {
    const text = JSON.stringify(error, (_, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    return text.length > 300 ? `${text.slice(0, 299)}…` : text;
  } catch {
    return String(error);
  }
}
