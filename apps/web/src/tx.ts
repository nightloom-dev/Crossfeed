/**
 * A transaction from the owner's click to its landing: simulate, have the wallet sign,
 * send, wait (`ballast-plan.md`, 8.4). The wallet is asked nothing if the simulation says
 * the transaction would fail.
 */
import {
  BALLAST_PROGRAM_ADDRESS,
  compile,
  confirmTransaction,
  KLEND_PROGRAM_ADDRESS,
  PHOENIX_EMBER_ADDRESS,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_HAWKEYE_ADDRESS,
  type ProgramError,
  priorityPrice,
  ranOutOfCompute,
  SIGNATURE_FEE,
  sendTransaction,
  simulate,
  transactionFee,
  unitLimit,
} from "@ballast/sdk";
import type { I18n, TxPhase } from "@ballast/ui";
import {
  type Address,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Instruction,
  isSolanaError,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE as PREFLIGHT_FAILURE,
  type Signature,
} from "@solana/kit";
import { useCallback, useRef, useState } from "react";
import { forgetAccounts } from "./account.js";
import { rpc } from "./rpc.js";
import { signTransaction, WrongWallet } from "./wallet.js";

/** Why a transaction did not go through. */
export type Problem =
  /** The program refused it. */
  | { readonly kind: "program"; readonly error: ProgramError }
  /**
   * The chain or another program refused it: `code` is what it said, `short` a code to read
   * out ("Kamino · ReserveStale"), and `refusal` the venue's error by name, when its logs
   * name it.
   */
  | {
      readonly kind: "chain";
      readonly code: string;
      readonly short: string;
      readonly refusal?: { readonly venue: Venue; readonly name: string };
    }
  /**
   * The simulation ran out of compute units: on Phoenix, a book crossed deeper than a
   * transaction pays to match (T-87).
   */
  | { readonly kind: "compute" }
  /** The wallet hasn't the SOL for the fee, or for the rent of an account the step creates. */
  | { readonly kind: "sol" }
  /** The wallet connected now isn't the account's owner, who signs. */
  | { readonly kind: "wallet" }
  /** The RPC did not answer. */
  | { readonly kind: "rpc" }
  /**
   * The RPC stopped answering once the transaction was sent: whether it landed isn't known.
   * Its signature is in the state, to look it up before signing again.
   */
  | { readonly kind: "unknown" };

export interface TxState {
  readonly phase: TxPhase;
  /** From the click until the transaction has ended one way or another. */
  readonly busy: boolean;
  readonly signature?: Signature;
  /** Why it failed, when it did. */
  readonly problem?: Problem;
  /** A failed transaction that reached the chain and paid its fee. */
  readonly landed?: boolean;
  /** What the transaction the wallet is asked to sign costs, in lamports. */
  readonly fee?: bigint;
}

const IDLE: TxState = { phase: "idle", busy: false };

type RunRpc = Parameters<typeof simulate>[0] &
  Parameters<typeof priorityPrice>[0] &
  Parameters<typeof sendTransaction>[0] &
  Parameters<typeof confirmTransaction>[0] &
  Pick<typeof rpc, "getLatestBlockhash">;

/**
 * Hands a transaction the owner signed to someone who signs it too and sends it, in place of
 * the RPC: Phoenix's API, for a registration. Returns the signature to wait for.
 */
export type Submit = (signed: Uint8Array) => Promise<Signature>;

/**
 * Takes `instructions` to the chain, telling `seen` each state on the way. Returns the
 * state it ends in; throws only if the RPC does.
 *
 * With `on.submit` the transaction is the instructions alone, as their author checks it: no
 * compute budget and no priority fee. What `submit` throws is how the transaction failed.
 */
export async function run(
  on: {
    readonly rpc: RunRpc;
    readonly sign: (unsigned: Uint8Array) => Promise<Uint8Array>;
    readonly submit?: Submit;
  },
  payer: Address,
  instructions: readonly Instruction[],
  seen: (state: TxState) => void,
): Promise<TxState> {
  const { value: lifetime } = await on.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const { submit } = on;
  const plan = { payer, instructions, lifetime, bare: submit !== undefined };
  const [simulated, price] = await Promise.all([
    simulate(on.rpc, plan),
    // An RPC that does not tell recent fees: the transaction goes without a priority fee.
    submit === undefined ? priorityPrice(on.rpc, instructions).catch(() => 0n) : 0n,
  ]);
  if (!simulated.ok) {
    return ranOutOfCompute(simulated)
      ? { phase: "failed", busy: false, problem: { kind: "compute" }, landed: false }
      : { ...failed(simulated.programError, simulated.error, simulated.logs), landed: false };
  }
  // Known limit: the priority price stops at the SDK's ceiling (`MAX_PRIORITY_PRICE`). If
  // transactions expire under load, the ceiling needs raising.
  const units = unitLimit(simulated.units);
  const unsigned = compile(
    submit === undefined ? { ...plan, units, ...(price > 0n ? { price } : {}) } : plan,
  );
  seen({
    phase: "awaitingSignature",
    busy: true,
    // A transaction starts with how many signatures it takes; its payer pays for each.
    fee:
      submit === undefined
        ? transactionFee(units, price)
        : SIGNATURE_FEE * BigInt(unsigned[0] ?? 1),
  });
  let signed: Uint8Array;
  try {
    signed = await on.sign(unsigned);
  } catch (error) {
    if (error instanceof WrongWallet) {
      return { phase: "failed", busy: false, problem: { kind: "wallet" }, landed: false };
    }
    // The Wallet Standard has no code for a refusal: whatever the wallet throws, nothing was signed.
    return { phase: "rejected", busy: false };
  }
  let signature: Signature;
  if (submit === undefined) {
    // Known before the RPC answers: once signed, the transaction may land whatever it says.
    const known = feePayerSignature(signed);
    try {
      signature = await again(() => sendTransaction(on.rpc, signed), SEND_TRIES);
    } catch (error) {
      if (isSolanaError(error, PREFLIGHT_FAILURE)) {
        // The RPC's own check refused it, so it was not sent: the chain moved while the wallet
        // waited, or the wallet took longer than the blockhash lives.
        return /blockhash not found/iu.test(error.message)
          ? { phase: "expired", busy: false }
          : { ...failed(undefined, error.message, error.context.logs ?? []), landed: false };
      }
      if (known === null) {
        throw error;
      }
      // No answer: it may have gone out all the same. Its landing, or its expiry, tells.
      signature = known;
    }
  } else {
    try {
      signature = await submit(signed);
    } catch (error) {
      return {
        ...failed(undefined, error instanceof Error ? error.message : "not sent"),
        landed: false,
      };
    }
  }
  seen({ phase: "sent", busy: true, signature });
  let landing: Awaited<ReturnType<typeof confirmTransaction>>;
  try {
    landing = await again(
      () => confirmTransaction(on.rpc, signature, lifetime.lastValidBlockHeight),
      WAIT_TRIES,
    );
  } catch {
    return { phase: "failed", busy: false, signature, problem: { kind: "unknown" } };
  }
  switch (landing.status) {
    case "confirmed":
      return { phase: "confirmed", busy: false, signature };
    case "expired":
      return { phase: "expired", busy: false, signature };
    case "failed":
      return { ...failed(landing.programError, landing.error), landed: true, signature };
  }
}

/** How many times the RPC is asked to send a signed transaction before the page waits on it. */
const SEND_TRIES = 3;
/** How many times the wait for a landing starts over when the RPC fails to answer, ~a minute. */
const WAIT_TRIES = 12;

/** The signature a signed transaction goes by: its fee payer's; `null` if the wallet left it out. */
function feePayerSignature(signed: Uint8Array): Signature | null {
  try {
    return getSignatureFromTransaction(getTransactionDecoder().decode(signed));
  } catch {
    return null;
  }
}

/** What `ask` answers, asked up to `tries` times, a little longer apart each time. */
async function again<T>(ask: () => Promise<T>, tries: number): Promise<T> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await ask();
    } catch (error) {
      if (tried >= tries || isSolanaError(error, PREFLIGHT_FAILURE)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(1_000 * tried, 5_000)));
    }
  }
}

/** The problem in what a simulation or a landing reported: the program's error, or what the chain said. */
export function problemOf(
  error: ProgramError | undefined,
  raw: unknown,
  logs: readonly string[] = [],
): Problem {
  if (error !== undefined) {
    return { kind: "program", error };
  }
  const said =
    typeof raw === "string"
      ? raw
      : JSON.stringify(raw, (_, value) => (typeof value === "bigint" ? Number(value) : value));
  if (NO_SOL.test(said) || logs.some((line) => NO_LAMPORTS.test(line))) {
    return { kind: "sol" };
  }
  const failure = failureIn(logs);
  const what = failure?.what ?? innermost(raw);
  const who = failure === undefined ? undefined : (PROGRAMS.get(failure.program) ?? undefined);
  const short = [who === undefined ? undefined : VENUE_NAMES[who], what]
    .filter((part) => part !== undefined)
    .join(" · ")
    .slice(0, 48);
  return {
    kind: "chain",
    code: [said, ...(failure === undefined ? [] : [failure.line])].join("\n").slice(0, 600),
    short: short === "" ? said.slice(0, 48) : short,
    ...(who !== undefined && who !== "ballast" && failure?.name !== undefined
      ? { refusal: { venue: who, name: failure.name } }
      : {}),
  };
}

type Venue = "kamino" | "phoenix";

const PROGRAMS: ReadonlyMap<string, Venue | "ballast"> = new Map([
  [KLEND_PROGRAM_ADDRESS, "kamino"],
  [PHOENIX_ETERNAL_ADDRESS, "phoenix"],
  [PHOENIX_HAWKEYE_ADDRESS, "phoenix"],
  [PHOENIX_EMBER_ADDRESS, "phoenix"],
  [BALLAST_PROGRAM_ADDRESS, "ballast"],
]);

const VENUE_NAMES = { kamino: "Kamino", phoenix: "Phoenix", ballast: "Crossfeed" } as const;

/** The runtime's word for a payer short of SOL: for the fee, for rent, or with none at all. */
const NO_SOL = /\b(?:InsufficientFundsForFee|InsufficientFundsForRent|AccountNotFound)\b/u;
/** The system program's, when an account the step creates can't be paid for. */
const NO_LAMPORTS = /insufficient lamports/u;
const FAILED = /^Program (\w+) failed: (.+)$/u;
const CUSTOM = /custom program error: 0x([0-9a-f]+)/iu;
/** Anchor's line before a refusal: `AnchorError occurred. Error Code: ReserveStale. …`. */
const ANCHOR = /Error Code: (\w+)\./u;

/**
 * The first program to fail in a simulation's logs, the innermost, as its venue names it: the
 * error's name from Anchor's line before it, else its number.
 */
function failureIn(
  logs: readonly string[],
): { program: string; what: string; name?: string; line: string } | undefined {
  for (const [index, line] of logs.entries()) {
    const failed = FAILED.exec(line);
    if (failed?.[1] === undefined || failed[2] === undefined) {
      continue;
    }
    const name = logs
      .slice(Math.max(0, index - 3), index)
      .map((before) => ANCHOR.exec(before)?.[1])
      .findLast((found) => found !== undefined);
    const custom = CUSTOM.exec(failed[2])?.[1];
    const what = name ?? (custom === undefined ? failed[2] : String(Number.parseInt(custom, 16)));
    return { program: failed[1], what, ...(name === undefined ? {} : { name }), line };
  }
  return undefined;
}

/** The innermost part of a transaction error: `{ InstructionError: [0, { Custom: 6001 }] }` is "6001". */
function innermost(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    return raw;
  }
  if (typeof raw === "number" || typeof raw === "bigint") {
    return String(raw);
  }
  if (Array.isArray(raw)) {
    const inner = raw.filter((part) => typeof part !== "number" && typeof part !== "bigint");
    return inner.length === 0 ? undefined : innermost(inner.at(-1));
  }
  if (typeof raw === "object" && raw !== null) {
    const [entry] = Object.entries(raw);
    if (entry === undefined) {
      return undefined;
    }
    const [key, value] = entry;
    return key === "Custom" ? String(value) : key === "InstructionError" ? innermost(value) : key;
  }
  return undefined;
}

function failed(error: ProgramError | undefined, raw: unknown, logs?: readonly string[]): TxState {
  return { phase: "failed", busy: false, problem: problemOf(error, raw, logs) };
}

/**
 * What the owner can send to report a problem the page can't explain: a short code to read
 * out, and the whole of what was said. `null` for the problems the page explains.
 */
export function reportOf(problem: Problem): { short: string; full: string } | null {
  switch (problem.kind) {
    case "rpc":
    case "unknown":
    case "sol":
    case "wallet":
      return null;
    case "program":
      return explained(problem)
        ? null
        : {
            short: `Crossfeed · ${problem.error.name}`,
            full: `${problem.error.code} ${problem.error.name}: ${problem.error.description}`,
          };
    case "compute":
      return { short: "out-of-compute", full: "out-of-compute" };
    case "chain":
      return problem.refusal !== undefined && VENUE_REFUSALS[problem.refusal.name] !== undefined
        ? null
        : { short: problem.short, full: problem.code };
  }
}

/**
 * The venues' refusals a person can act on, by the error's name in the venue's program:
 * Kamino's stale prices, the cash a reserve has free, and a reserve's limits.
 */
const VENUE_REFUSALS: Readonly<Record<string, "stale" | "liquidity" | "limit">> = {
  ReserveStale: "stale",
  ObligationStale: "stale",
  PriceTooOld: "stale",
  PriceNotValid: "stale",
  InvalidOracleConfig: "stale",
  InsufficientLiquidity: "liquidity",
  DepositLimitExceeded: "limit",
  BorrowLimitExceeded: "limit",
  DebtWithdrawalCapExceeded: "limit",
  WithdrawalCapReached: "limit",
};

/** The program's refusals a person can act on, by the error's name; the rest are reported by code. */
const PROGRAM_REFUSALS: Readonly<
  Record<
    string,
    | "lendingLimit"
    | "tradingLimit"
    | "withdrawalPending"
    | "notOwner"
    | "venueNotOpen"
    | "settingsNotDue"
    | "stale"
  >
> = {
  AboveBorrowCap: "lendingLimit",
  AboveLendingTrigger: "lendingLimit",
  BelowTradingMinimum: "tradingLimit",
  WithdrawalPending: "withdrawalPending",
  NotTheOwner: "notOwner",
  VenueNotOpen: "venueNotOpen",
  SettingsNotDue: "settingsNotDue",
  PriceChecksMissing: "stale",
  ObligationStale: "stale",
};

function explained(problem: { readonly error: ProgramError }): boolean {
  return PROGRAM_REFUSALS[problem.error.name] !== undefined;
}

/** The owner's transaction on a screen: its state, and how to send it. */
export function useTransaction(): {
  readonly state: TxState;
  /** Resolves to whether the transaction was confirmed. `submit`: see {@link run}. */
  send(payer: Address, instructions: readonly Instruction[], submit?: Submit): Promise<boolean>;
  reset(): void;
  /** The signature of the last transaction confirmed, as soon as `send` resolves. */
  readonly confirmed: { readonly current: string | undefined };
} {
  const [state, setState] = useState(IDLE);
  const confirmed = useRef<string | undefined>(undefined);
  const send = useCallback(
    async (payer: Address, instructions: readonly Instruction[], submit?: Submit) => {
      setState({ phase: "idle", busy: true });
      const end = await run(
        {
          rpc,
          // Signed by the payer only: another wallet connected since is said as such.
          sign: (unsigned) => signTransaction(unsigned, payer),
          ...(submit === undefined ? {} : { submit }),
        },
        payer,
        instructions,
        setState,
      ).catch(
        (): TxState => ({ phase: "failed", busy: false, problem: { kind: "rpc" }, landed: false }),
      );
      if (end.phase === "confirmed") {
        confirmed.current = end.signature;
        // What the page read of the account is now out of date.
        forgetAccounts();
      }
      setState(end);
      return end.phase === "confirmed";
    },
    [],
  );
  const reset = useCallback(() => setState(IDLE), []);
  return { state, send, reset, confirmed };
}

/** What to tell the owner about a problem. `landed`: it reached the chain and paid its fee. */
export function problemText(i18n: I18n, problem: Problem, landed = false): string {
  const unexpected = landed ? i18n.t("error.unexpected.landed") : i18n.t("error.unexpected");
  switch (problem.kind) {
    case "rpc":
      return i18n.t("error.rpcUnavailable");
    case "unknown":
      return i18n.t("error.outcomeUnknown");
    case "sol":
      return i18n.t("error.notEnoughSol");
    case "wallet":
      return i18n.t("error.wrongWallet");
    case "program": {
      const said = programText(i18n, problem.error);
      return said === null
        ? unexpected
        : landed
          ? i18n.t("tx.failed.body", { reason: said })
          : said;
    }
    case "compute":
      // A screen that can clear the book says so itself (the strategy's shorts).
      return unexpected;
    case "chain": {
      const refusal =
        problem.refusal === undefined ? undefined : VENUE_REFUSALS[problem.refusal.name];
      if (problem.refusal === undefined || refusal === undefined) {
        return unexpected;
      }
      const venue = i18n.t(`venue.${problem.refusal.venue}`);
      const said =
        refusal === "stale"
          ? i18n.t("error.venueStale", { venue })
          : i18n.t(`error.venue.${refusal}`, { venue });
      return landed ? i18n.t("tx.failed.body", { reason: said }) : said;
    }
  }
}

function programText(i18n: I18n, error: ProgramError): string | null {
  const refusal = PROGRAM_REFUSALS[error.name];
  switch (refusal) {
    case undefined:
      // The rest are the app's own mistakes or rare: the error's name is the code to report.
      return null;
    case "stale":
      return i18n.t("error.venueStale", { venue: i18n.t("venue.kamino") });
    default:
      return i18n.t(`error.program.${refusal}`);
  }
}
