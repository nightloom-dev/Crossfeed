/**
 * The program's error codes, and the SDK's own decoding errors.
 *
 * Every failure of the program is `Custom(code)` with a code from
 * `docs/reference/errors.md`. {@link findProgramError} finds such a code in whatever form
 * a client sees it: a `@solana/kit` error, a transaction's `meta.err`, or log lines.
 */
import { isSolanaError, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM } from "@solana/kit";
import { PROGRAM_ERRORS } from "./errors.generated.js";

/** A name of a program error. Names are stable, like the codes. */
export type ProgramErrorName = (typeof PROGRAM_ERRORS)[number]["name"];

/** One of the program's errors, as `docs/reference/errors.md` lists it. */
export interface ProgramError {
  readonly code: number;
  readonly name: ProgramErrorName;
  /** The area of the program that failed: "accounts", "settings", "kamino" and so on. */
  readonly area: string;
  readonly description: string;
}

const BY_CODE: ReadonlyMap<number, ProgramError> = new Map(
  PROGRAM_ERRORS.map((error) => [error.code, error]),
);

/** The program error with this code, or `undefined` if the code is not Ballast's. */
export function programErrorFromCode(code: number | bigint): ProgramError | undefined {
  return BY_CODE.get(Number(code));
}

const LOG_CODE = /custom program error: (0x[0-9a-f]+)/i;

/**
 * Finds a Ballast program error in `error`: a `@solana/kit` error (its causes included), a
 * transaction error such as `meta.err` (`{ InstructionError: [index, { Custom: code }] }`),
 * or log lines. Returns `undefined` if there is none, for example when a venue's own error
 * failed the transaction: those keep their program's codes.
 */
export function findProgramError(error: unknown): ProgramError | undefined {
  for (let current = error, depth = 0; current !== undefined && depth < 8; depth += 1) {
    const code = customCode(current);
    if (code !== undefined) {
      return programErrorFromCode(code);
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

function customCode(value: unknown): number | bigint | undefined {
  if (isSolanaError(value, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM)) {
    return value.context.code;
  }
  if (typeof value === "string") {
    const match = LOG_CODE.exec(value);
    return match?.[1] === undefined ? undefined : Number.parseInt(match[1], 16);
  }
  if (Array.isArray(value)) {
    for (const line of value) {
      const code = customCode(line);
      if (code !== undefined) {
        return code;
      }
    }
    return undefined;
  }
  if (typeof value === "object" && value !== null && "InstructionError" in value) {
    const [, inner] = (value as { InstructionError: readonly [unknown, unknown] }).InstructionError;
    if (typeof inner === "object" && inner !== null && "Custom" in inner) {
      const custom = (inner as { Custom: unknown }).Custom;
      return typeof custom === "number" || typeof custom === "bigint" ? custom : undefined;
    }
  }
  return undefined;
}

/**
 * Phoenix's errors that Ballast's instructions meet, by code (`docs/research/phoenix.md`,
 * 3.3): a withdrawal Phoenix refused whole, so nothing moved.
 */
export const PHOENIX_ERRORS = {
  37122: "WithdrawPendingRequestExists",
  37123: "WithdrawDepositCooldownActive",
  37124: "WithdrawRequestTooLarge",
  37125: "WithdrawQueueFull",
  37136: "WithdrawWouldQueue",
} as const;

export type PhoenixErrorName = (typeof PHOENIX_ERRORS)[keyof typeof PHOENIX_ERRORS];

/**
 * Finds one of {@link PHOENIX_ERRORS} in `error`, read as {@link findProgramError} reads it:
 * Phoenix's code reaches the transaction's error through Ballast's call.
 */
export function findPhoenixError(
  error: unknown,
): { readonly code: number; readonly name: PhoenixErrorName } | undefined {
  for (let current = error, depth = 0; current !== undefined && depth < 8; depth += 1) {
    const code = customCode(current);
    if (code !== undefined) {
      const name = PHOENIX_ERRORS[Number(code) as keyof typeof PHOENIX_ERRORS];
      return name === undefined ? undefined : { code: Number(code), name };
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

/** Why the SDK refused bytes it was asked to decode. */
export type DecodeErrorReason =
  /** Not a Ballast account: wrong size or discriminator (the program's own error name). */
  | "WrongAccountType"
  /** A Ballast account in a layout version this SDK does not read. */
  | "UnsupportedAccountVersion"
  /** Not an event: no tag, cut short, a version that never existed, or the wrong length. */
  | "InvalidEvent";

/** Bytes the SDK cannot decode. */
export class BallastDecodeError extends Error {
  override readonly name = "BallastDecodeError";

  constructor(
    readonly reason: DecodeErrorReason,
    message: string,
  ) {
    super(message);
  }
}
