/**
 * Transactions (`ballast-plan.md`, 4.1, `tx`): one versioned transaction from instructions,
 * with its compute budget; a simulation that says what it would cost or why it would fail;
 * sending and waiting for it to land. The SDK never signs: a wallet does, between
 * {@link compile} and {@link sendTransaction}.
 *
 * The network is polled, never subscribed to: the web reads through an HTTP proxy.
 */
import {
  type Address,
  type AddressesByLookupTableAddress,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  type GetBlockHeightApi,
  type GetRecentPrioritizationFeesApi,
  type GetSignatureStatusesApi,
  getBase64Decoder,
  getTransactionEncoder,
  type Instruction,
  isWritableRole,
  pipe,
  type Rpc,
  type SendTransactionApi,
  type Signature,
  type SimulateTransactionApi,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { ByteWriter } from "./core.js";
import { findProgramError, type ProgramError } from "./errors.js";

export const COMPUTE_BUDGET_PROGRAM_ADDRESS = address(
  "ComputeBudget111111111111111111111111111111",
);

/** The most compute units a transaction may ask for. */
export const MAX_COMPUTE_UNITS = 1_400_000;

/** `SetComputeUnitLimit`: the most compute units the transaction may use. */
export function computeUnitLimitInstruction(units: number): Instruction {
  return {
    programAddress: COMPUTE_BUDGET_PROGRAM_ADDRESS,
    accounts: [],
    data: new ByteWriter(5).u8(2, "tag").u32(units, "units").finish(),
  };
}

/** `SetComputeUnitPrice`: the priority fee, in micro-lamports per compute unit. */
export function computeUnitPriceInstruction(microLamports: bigint): Instruction {
  return {
    programAddress: COMPUTE_BUDGET_PROGRAM_ADDRESS,
    accounts: [],
    data: new ByteWriter(9).u8(3, "tag").u64(microLamports, "microLamports").finish(),
  };
}

/**
 * The most {@link priorityPrice} offers, in micro-lamports per compute unit: on a transaction
 * of 400,000 units, 20,000 lamports, which keeps the whole fee under a cent.
 */
export const MAX_PRIORITY_PRICE = 50_000n;

/**
 * The priority fee to offer for `instructions`, in micro-lamports per compute unit: what
 * was enough to land in three of four recent blocks for a transaction that writes to the
 * same accounts, and never more than `max`. Zero while nobody competes for them.
 */
export async function priorityPrice(
  rpc: Rpc<GetRecentPrioritizationFeesApi>,
  instructions: readonly Instruction[],
  max: bigint = MAX_PRIORITY_PRICE,
): Promise<bigint> {
  const written = new Set(
    instructions.flatMap((instruction) =>
      (instruction.accounts ?? [])
        .filter((account) => isWritableRole(account.role))
        .map((account) => account.address),
    ),
  );
  // The node takes 128 addresses at most.
  const recent = await rpc.getRecentPrioritizationFees([...written].slice(0, 128)).send();
  const paid = recent
    .map((block) => BigInt(block.prioritizationFee))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const enough = paid[Math.ceil((paid.length * 3) / 4) - 1] ?? 0n;
  return enough < max ? enough : max;
}

/** What the chain charges for a transaction's signature, in lamports. */
export const SIGNATURE_FEE = 5_000n;

/**
 * The fee of a transaction one wallet signs, in lamports: the signature's, and the priority
 * fee of `price` micro-lamports for every compute unit of its limit, used or not.
 */
export function transactionFee(units: number, price: bigint): bigint {
  return SIGNATURE_FEE + (BigInt(units) * price + 999_999n) / 1_000_000n;
}

/** Until when a transaction may land: `getLatestBlockhash`'s value. */
export interface Lifetime {
  readonly blockhash: Blockhash;
  readonly lastValidBlockHeight: bigint;
}

/** What a transaction is made of. */
export interface TransactionPlan {
  /** Who pays the fee: the owner's wallet. */
  readonly payer: Address;
  readonly instructions: readonly Instruction[];
  readonly lifetime: Lifetime;
  /** The compute unit limit; {@link MAX_COMPUTE_UNITS} when not given, as a simulation wants. */
  readonly units?: number;
  /** The priority fee in micro-lamports per compute unit; none when not given. */
  readonly price?: bigint;
  /** Address lookup tables to shorten the account list with, each with its addresses. */
  readonly lookupTables?: AddressesByLookupTableAddress;
  /**
   * The instructions alone, without the compute budget: a transaction another party checks
   * and co-signs as it built it (Phoenix's registration).
   */
  readonly bare?: boolean;
}

/**
 * The plan as the unsigned transaction a wallet signs, in wire bytes: the compute budget
 * first, then the instructions in order; a bare plan's instructions alone.
 */
export function compile(plan: TransactionPlan): Uint8Array {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(plan.payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(plan.lifetime, m),
    (m) =>
      appendTransactionMessageInstructions(
        plan.bare
          ? plan.instructions
          : [
              computeUnitLimitInstruction(plan.units ?? MAX_COMPUTE_UNITS),
              ...(plan.price === undefined ? [] : [computeUnitPriceInstruction(plan.price)]),
              ...plan.instructions,
            ],
        m,
      ),
    (m) =>
      plan.lookupTables === undefined
        ? m
        : compressTransactionMessageUsingAddressLookupTables(m, plan.lookupTables),
  );
  return getTransactionEncoder().encode(compileTransaction(message)) as Uint8Array;
}

/** What a simulation found. */
export type Simulation =
  | {
      readonly ok: true;
      /** The compute units the transaction used. */
      readonly units: number;
      /** The payer's lamports after it: what it had, less the fee and the rent it paid. */
      readonly payerAfter: bigint | null;
      readonly logs: readonly string[];
    }
  | {
      readonly ok: false;
      /** The transaction error, as the RPC gives it. */
      readonly error: unknown;
      /** The program's error, if it was the program that refused. */
      readonly programError: ProgramError | undefined;
      readonly logs: readonly string[];
      /**
       * The compute units it used before it failed. {@link simulate} always says; one who
       * writes a refusal by hand may leave it out.
       */
      readonly units?: number;
    };

/**
 * Runs the plan without signatures, on the latest blockhash. Nothing is sent. Throws only
 * if the RPC does.
 */
export async function simulate(
  rpc: Rpc<SimulateTransactionApi>,
  plan: TransactionPlan,
): Promise<Simulation> {
  const { value } = await rpc
    .simulateTransaction(wire(compile(plan)), {
      encoding: "base64",
      commitment: "confirmed",
      sigVerify: false,
      replaceRecentBlockhash: true,
      accounts: { encoding: "base64", addresses: [plan.payer] },
    })
    .send();
  const logs = value.logs ?? [];
  return value.err === null
    ? {
        ok: true,
        units: Number(value.unitsConsumed ?? 0n),
        payerAfter: value.accounts?.[0]?.lamports ?? null,
        logs,
      }
    : {
        ok: false,
        error: value.err,
        programError: findProgramError(value.err) ?? findProgramError(logs),
        logs,
        units: Number(value.unitsConsumed ?? 0n),
      };
}

/** The line the runtime logs where a program runs out of compute units inside its own code. */
const EXCEEDED = "exceeded CUs meter at BPF instruction";
/** The line the runtime logs where it stops keeping a transaction's logs: 10,000 bytes. */
const TRUNCATED = "Log truncated";

/**
 * Whether a simulation failed for want of compute units (T-87): the runtime's
 * `ComputationalBudgetExceeded`, where the meter runs dry at a call; or
 * `ProgramFailedToComplete`, where it runs dry inside a program, with every unit of `limit`
 * used, or the runtime's line saying so, or the logs cut before that line could be kept. Both
 * errors were seen on the fork, for reductions on crossed books (`ran_out_of_compute` in
 * `fork/tests/deployed/autopilot.rs`).
 *
 * A program's panic also fails with `ProgramFailedToComplete`, and a cut log hides which it
 * was: one who takes it for want of compute and answers with a crank should bound the cranks.
 *
 * `limit`: the compute unit limit the simulation ran with; {@link MAX_COMPUTE_UNITS} is what
 * {@link compile} gives a plan that names none.
 */
export function ranOutOfCompute(
  failed: {
    readonly error: unknown;
    readonly logs: readonly string[];
    readonly units?: number | undefined;
  },
  limit: number = MAX_COMPUTE_UNITS,
): boolean {
  const { error, logs, units = 0 } = failed;
  if (typeof error !== "object" || error === null || !("InstructionError" in error)) {
    return false;
  }
  const failure = (error as { readonly InstructionError: unknown }).InstructionError;
  const reason: unknown = Array.isArray(failure) ? failure[1] : undefined;
  if (reason === "ComputationalBudgetExceeded") {
    return true;
  }
  return (
    reason === "ProgramFailedToComplete" &&
    (units >= limit || logs.some((log) => log.endsWith(EXCEEDED) || log === TRUNCATED))
  );
}

/**
 * The compute unit limit for a transaction that used `units` in simulation: a tenth more,
 * since the state it meets on the chain is not quite the simulated one.
 */
export function unitLimit(units: number): number {
  return Math.min(MAX_COMPUTE_UNITS, units + Math.ceil(units / 10) + 1_000);
}

/** Sends a transaction a wallet signed, in wire bytes. Returns its signature. */
export async function sendTransaction(
  rpc: Rpc<SendTransactionApi>,
  signed: Uint8Array,
): Promise<Signature> {
  return await rpc
    .sendTransaction(wire(signed), { encoding: "base64", preflightCommitment: "confirmed" })
    .send();
}

/** How a sent transaction ended. */
export type Landing =
  | { readonly status: "confirmed" }
  | {
      readonly status: "failed";
      readonly error: unknown;
      readonly programError: ProgramError | undefined;
    }
  /** Its blockhash ran out before it landed: nothing happened, and it never will. */
  | { readonly status: "expired" };

/**
 * Waits until the transaction is confirmed, has failed, or can no longer land because the
 * chain is past `lastValidBlockHeight`.
 */
export async function confirmTransaction(
  rpc: Rpc<GetSignatureStatusesApi & GetBlockHeightApi>,
  signature: Signature,
  lastValidBlockHeight: bigint,
  options: { readonly interval?: number; readonly wait?: (ms: number) => Promise<void> } = {},
): Promise<Landing> {
  const wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let expired = false; ; ) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    const status = value[0];
    if (status?.err) {
      return { status: "failed", error: status.err, programError: findProgramError(status.err) };
    }
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
      return { status: "confirmed" };
    }
    // The status was read once more after the height passed: a transaction may land in the
    // last block it could.
    if (expired) {
      return { status: "expired" };
    }
    expired = (await rpc.getBlockHeight({ commitment: "confirmed" }).send()) > lastValidBlockHeight;
    if (!expired) {
      await wait(options.interval ?? 1_000);
    }
  }
}

function wire(transaction: Uint8Array) {
  return getBase64Decoder().decode(transaction) as Parameters<
    SendTransactionApi["sendTransaction"]
  >[0];
}
