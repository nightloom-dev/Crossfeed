/**
 * What the CLI reads from the chain and sends to it, through one RPC the owner chooses. Nothing
 * here decides: it reads, simulates, sends and waits. Every read is at `confirmed`.
 */
import {
  compile,
  confirmTransaction,
  findProgramError,
  type Landing,
  type Lifetime,
  type ProgramError,
  priorityPrice,
  sendTransaction,
  TOKEN_PROGRAM_ADDRESS,
  type TransactionPlan,
} from "@ballast/sdk";
import {
  type Address,
  blockhash,
  getAddressDecoder,
  getBase64Decoder,
  getBase64Encoder,
  type Instruction,
  type Rpc,
  type Signature,
  type SimulateTransactionApi,
  type SolanaRpcApi,
} from "@solana/kit";

export type SolanaRpc = Rpc<SolanaRpcApi>;

/** An account's lamports, its bytes and the program that owns it. */
export interface Stored {
  readonly owner: Address;
  readonly lamports: bigint;
  readonly data: Uint8Array;
}

/** An SPL Token account, as SPL Token stores it. */
export interface TokenAccount {
  readonly address: Address;
  readonly mint: Address;
  /** Who may move its tokens. */
  readonly owner: Address;
  readonly amount: bigint;
  /** 1 initialized, 2 frozen by the mint's freeze authority. */
  readonly state: number;
  /** Wrapped SOL: whether it is. Its lamports beyond its rent are its balance. */
  readonly native: boolean;
  /** Who may close it, if someone other than its owner. */
  readonly closeAuthority: Address | null;
  readonly lamports: bigint;
}

/** SPL Token's states of an account. */
export const INITIALIZED = 1;
export const FROZEN = 2;

/** What a simulation found. */
export interface Simulated {
  readonly ok: boolean;
  /** The compute units it used. */
  readonly units: number;
  /** The transaction error, as the RPC gives it; `null` when it ran. */
  readonly error: unknown;
  /** The program's error, if it was this program that refused. */
  readonly programError: ProgramError | undefined;
  /**
   * Which of the instructions simulated failed, by its place among them; `null` if none did,
   * or the transaction failed otherwise than in one of them.
   */
  readonly failedAt: number | null;
  readonly logs: readonly string[];
  /** The accounts asked to be read back, as the transaction left them: `null` where none is. */
  readonly accounts: readonly (Stored | null)[];
  /** The return data the transaction ended with, without its trailing zero bytes. */
  readonly returnData: { readonly programId: Address; readonly data: Uint8Array } | null;
  /** The slot the simulation ran in. */
  readonly slot: bigint;
}

/** The owner's wallet cannot pay what close-all simulates or sends: the owner must fund it. */
export class WalletError extends Error {
  override readonly name = "WalletError";
}

/**
 * Whether a transaction error is the fee payer's: an account that does not exist, which is
 * what a wallet of no SOL is, or too little SOL for the fee.
 */
export function payerCannotPay(error: unknown): boolean {
  return error === "AccountNotFound" || error === "InsufficientFundsForFee";
}

/** `getMultipleAccounts` takes 100 addresses at most. */
const BATCH = 100;
/** The size of an SPL Token account. */
const TOKEN_ACCOUNT_LEN = 165;

/**
 * The lifetime a simulation is compiled with: the RPC puts its latest blockhash in its place
 * (`replaceRecentBlockhash`).
 */
export const SIMULATION_LIFETIME: Lifetime = {
  blockhash: blockhash("11111111111111111111111111111111"),
  lastValidBlockHeight: 0n,
};

/**
 * The instructions `compile` puts before the caller's when it is given no price, as a
 * simulation is: the compute unit limit. A transaction error counts them in its place.
 */
const SIMULATION_PREFIX = 1;

/** The place of the instruction a transaction error names, among the caller's instructions. */
function failedAt(error: unknown, count: number): number | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const failure = (error as { readonly InstructionError?: unknown }).InstructionError;
  if (!Array.isArray(failure)) {
    return null;
  }
  const [index] = failure as unknown[];
  if (typeof index !== "number" && typeof index !== "bigint") {
    return null;
  }
  const at = Number(index) - SIMULATION_PREFIX;
  return at >= 0 && at < count ? at : null;
}

const bytesOf = (data: readonly [string, string]) =>
  getBase64Encoder().encode(data[0]) as Uint8Array;

const decoder = getAddressDecoder();

export class Chain {
  constructor(private readonly rpc: SolanaRpc) {}

  /** The accounts at `addresses`, in their order: `null` where there is none. */
  async accounts(addresses: readonly Address[]): Promise<Array<Stored | null>> {
    const found: Array<Stored | null> = [];
    for (let at = 0; at < addresses.length; at += BATCH) {
      const batch = addresses.slice(at, at + BATCH);
      const { value } = await this.rpc
        .getMultipleAccounts(batch, { encoding: "base64", commitment: "confirmed" })
        .send();
      found.push(...batch.map((_, i) => stored(value[i])));
    }
    return found;
  }

  /** Every SPL Token account whose owner is `owner`, not only its associated ones. */
  async tokenAccounts(owner: Address): Promise<TokenAccount[]> {
    const { value } = await this.rpc
      .getTokenAccountsByOwner(
        owner,
        { programId: TOKEN_PROGRAM_ADDRESS },
        { encoding: "base64", commitment: "confirmed" },
      )
      .send();
    return value.flatMap(({ pubkey, account }) => {
      const decoded = decodeTokenAccount(pubkey, {
        owner: account.owner,
        lamports: account.lamports,
        data: bytesOf(account.data),
      });
      return decoded === null ? [] : [decoded];
    });
  }

  /** The lamports an account of `size` bytes needs to be exempt from rent. */
  rentExempt(size: number): Promise<bigint> {
    return this.rpc.getMinimumBalanceForRentExemption(BigInt(size), {}).send();
  }

  /**
   * Runs `instructions` without signatures on the latest blockhash, `payer` paying, and reads
   * back `readBack` as the transaction leaves them. Nothing is sent. Throws only if the RPC does.
   */
  async simulate(
    payer: Address,
    instructions: readonly Instruction[],
    readBack: readonly Address[] = [],
  ): Promise<Simulated> {
    const plan: TransactionPlan = { payer, instructions, lifetime: SIMULATION_LIFETIME };
    const wire = getBase64Decoder().decode(compile(plan)) as Parameters<
      SimulateTransactionApi["simulateTransaction"]
    >[0];
    const { context, value } = await this.rpc
      .simulateTransaction(wire, {
        encoding: "base64",
        commitment: "confirmed",
        sigVerify: false,
        replaceRecentBlockhash: true,
        ...(readBack.length === 0
          ? {}
          : { accounts: { encoding: "base64", addresses: [...readBack] } }),
      })
      .send();
    const logs = value.logs ?? [];
    const returned = value.returnData;
    return {
      ok: value.err === null,
      units: Number(value.unitsConsumed ?? 0n),
      error: value.err,
      programError:
        value.err === null ? undefined : (findProgramError(value.err) ?? findProgramError(logs)),
      failedAt: failedAt(value.err, instructions.length),
      logs,
      accounts: readBack.map((_, i) => stored(value.accounts?.[i] ?? null)),
      returnData:
        returned === null || returned === undefined
          ? null
          : { programId: returned.programId, data: bytesOf(returned.data) },
      slot: context.slot,
    };
  }

  /** The latest slot, `confirmed`. */
  slot(): Promise<bigint> {
    return this.rpc.getSlot({ commitment: "confirmed" }).send();
  }

  async blockhash(): Promise<Lifetime> {
    const { value } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    return value;
  }

  /** The priority fee recent blocks paid to write the accounts `instructions` write, at most `max`. */
  priorityPrice(instructions: readonly Instruction[], max: bigint): Promise<bigint> {
    return priorityPrice(this.rpc, instructions, max);
  }

  /** Sends signed wire bytes. */
  send(signed: Uint8Array): Promise<Signature> {
    return sendTransaction(this.rpc, signed);
  }

  /** Waits until `signature` lands, fails, or can no longer land; `wait` runs between looks. */
  confirm(
    signature: Signature,
    lastValidBlockHeight: bigint,
    wait: (ms: number) => Promise<void>,
  ): Promise<Landing> {
    return confirmTransaction(this.rpc, signature, lastValidBlockHeight, { interval: 2_000, wait });
  }
}

/**
 * An SPL Token account from its bytes: its mint, owner and amount, then its state, whether it
 * is wrapped SOL, and its close authority, each after SPL Token's four-byte option tag.
 * `null` if the account is not one.
 */
export function decodeTokenAccount(address: Address, account: Stored): TokenAccount | null {
  const { data } = account;
  if (account.owner !== TOKEN_PROGRAM_ADDRESS || data.length !== TOKEN_ACCOUNT_LEN) {
    return null;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const address32 = (at: number) => decoder.decode(data.subarray(at, at + 32));
  return {
    address,
    mint: address32(0),
    owner: address32(32),
    amount: view.getBigUint64(64, true),
    state: view.getUint8(108),
    native: view.getUint32(109, true) === 1,
    closeAuthority: view.getUint32(129, true) === 1 ? address32(133) : null,
    lamports: account.lamports,
  };
}

/** An account as the RPC answers it in base64, or `null`. */
function stored(
  account:
    | { readonly owner: Address; readonly lamports: bigint; readonly data: unknown }
    | null
    | undefined,
): Stored | null {
  if (account === null || account === undefined) {
    return null;
  }
  const { data } = account;
  if (!Array.isArray(data) || typeof data[0] !== "string") {
    throw new Error("the RPC answered an account in an encoding other than base64");
  }
  return { owner: account.owner, lamports: account.lamports, data: bytesOf([data[0], "base64"]) };
}
