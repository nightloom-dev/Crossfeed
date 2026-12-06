/**
 * A chain the keeper's tests talk to instead of an RPC (ADR 0012, "Tests"). It holds
 * accounts as bytes, answers the RPC methods the keeper calls, and runs transactions with a
 * model of what the program, Phoenix's crank and the associated token program do: the
 * program's answers are the ones ADR 0009 gives, by the account's mode, record and the
 * action its rule names, which a test sets.
 *
 * It decodes what the keeper compiles and signs, lookup tables included, and checks the fee
 * payer's signature, so what is tested is what would be sent.
 */
import {
  ACCOUNT_DISCRIMINATOR,
  ACCOUNT_SIZE,
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  associatedTokenAddress,
  BALLAST_PROGRAM_ADDRESS,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  INSTRUCTION_TAG,
  JLP_MARKET_ADDRESS,
  JLP_MINT,
  JLP_RESERVE_ADDRESS,
  KLEND_PROGRAM_ADDRESS,
  OBLIGATION_DISCRIMINATOR,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  PHOENIX_USDC_MINT,
  phoenixSplinesAddress,
  RESERVE_DISCRIMINATOR,
  TOKEN_PROGRAM_ADDRESS,
  USDC_MINT,
  USDC_RESERVE_ADDRESS,
} from "@ballast/sdk";
import {
  type Address,
  type Blockhash,
  decompileTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase58Decoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Signature,
  type SignatureBytes,
  verifySignature,
} from "@solana/kit";
import { MAX_TRANSACTION_SIZE } from "../src/executor.js";
import type { RemedyName } from "../src/remedies.js";
import type { SolanaRpc } from "../src/rpc.js";
import { ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS } from "../src/table.js";
import { ARENAS_OFFSET, PROGRAM_DATA_HEAD, UPGRADEABLE_LOADER_ADDRESS } from "../src/watch.js";

/** A test address: 32 bytes of `n`. */
export const KEY = (n: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(n));

/** The error codes the fake program answers with (`docs/reference/errors.md`). */
export const CODE = {
  WrongTokenAccount: 0xba11_010f,
  NotTheOwner: 0xba11_0106,
  NoPendingSettings: 0xba11_0207,
  SettingsNotDue: 0xba11_0208,
  NotHealthier: 0xba11_0604,
  AutopilotOff: 0xba11_0700,
  NotTriggered: 0xba11_0701,
  OtherRemedy: 0xba11_0702,
  WithdrawalPending: 0xba11_0706,
  NoPendingWithdrawal: 0xba11_0707,
  WithdrawalNotPaid: 0xba11_0708,
  PayoutNotFound: 0xba11_0709,
} as const;

/** A venue's own error, which the program passes on: not one of Ballast's. */
export const VENUE_ERROR = 6_001;
/** The rent of a token account, which `CreateIdempotent` takes from its payer. */
export const TOKEN_ACCOUNT_RENT = 2_039_280n;
/** The rent the fake takes for a lookup table, whatever its size. */
export const TABLE_RENT = 10_000_000n;
const PAYOUT_WINDOW_SLOTS = 150n;
/** How far behind the latest slot the finalized one is. */
const FINALIZED_LAG = 32n;
/** An address lookup table's metadata: its addresses follow. */
const TABLE_META_SIZE = 56;
/**
 * Phoenix's `ConsumeWithdrawQueue`, by its discriminator in Eternal's IDL: the fake knows it
 * on its own, so that a crank the SDK builds wrong is not taken for one.
 */
const CONSUME_WITHDRAW_QUEUE = Uint8Array.of(228, 40, 211, 139, 39, 212, 116, 113);
/** Phoenix's `UncrossCrank`, by its discriminator, known to the fake on its own as well. */
const UNCROSS_CRANK = Uint8Array.of(196, 121, 94, 253, 139, 42, 252, 147);

/** What the rule names for an account, as the program would decide it. */
export type Rule = "none" | RemedyName | "reduceLending" | "noRemedy";

/** What the fake program knows of an account beyond its bytes. */
export interface Model {
  rule: Rule;
  /** What the rule names after a remedy lands; `"none"` unless a test says. */
  after: Rule;
  /** Whether a repayment's withdrawal is queued by Phoenix instead of paid at once. */
  queues: boolean;
  /** Whether Phoenix's queue holds the account's request. */
  queued: boolean;
  /** Whether Phoenix's budget covers a queued request, so that the crank pays it. */
  budget: boolean;
  /** A remedy that fails inside a venue, with {@link VENUE_ERROR}. */
  broken: RemedyName | null;
  /** The trader is below its minimum: `reduce_trading` runs whatever is pending. */
  urgent: boolean;
  /** A remedy that runs out of compute units whatever the books hold. */
  exhausts: RemedyName | null;
}

export interface AccountSpec {
  readonly owner?: Address;
  readonly mode?: "off" | "warnOnly" | "protect";
  /** Unix seconds from which pending settings apply; none without. */
  readonly pendingAt?: bigint;
  /** Both venues open, pinned to the JLP market's reserves; `false` for none. */
  readonly venues?: boolean;
  /** The splines of the market the trading venue pins: its order book's, unless given. */
  readonly splines?: Address;
  /**
   * How many markets the trading venue pins, 1 to 3: {@link ORDERBOOK} first, then
   * {@link MORE_ORDERBOOKS}, each with its splines.
   */
  readonly markets?: number;
  readonly withdrawal?: {
    readonly amount: bigint;
    readonly slot: bigint;
    readonly unpaidSince?: bigint;
    readonly remedy?: number;
  };
}

export const TRADER = KEY(201);
export const ORDERBOOK = KEY(202);
/** The order books of the markets a venue pins after {@link ORDERBOOK}. */
export const MORE_ORDERBOOKS = [KEY(212), KEY(222)] as const;
export const OBLIGATION = KEY(204);

/** How a transaction runs out of compute units, as the runtime says it (T-87). */
export type Exhaustion =
  /** The meter runs dry at a call: `ComputationalBudgetExceeded`. */
  | "budget"
  /** It runs dry inside a program: `ProgramFailedToComplete`, and the runtime's line. */
  | "meter"
  /** It runs dry inside a program, and the logs were cut before the runtime's line. */
  | "truncated"
  /** Not compute: a program's panic, `ProgramFailedToComplete` with the panic's line. */
  | "panic";

interface Stored {
  owner: Address;
  data: Uint8Array;
  lamports: bigint;
}

interface Landed {
  readonly slot: bigint;
  readonly err: unknown;
}

/** How sent transactions land. */
export type Landing =
  /** At once, as sent. */
  | "now"
  /** Never: the network drops them. */
  | "drop"
  /** When the test calls {@link FakeChain.land}. */
  | "later";

const encoder = getAddressEncoder();

/** A transaction that named an address, as the chain keeps it. */
interface Named {
  readonly signature: Signature;
  readonly slot: bigint;
  readonly err: unknown;
}

export class FakeChain {
  slot = 1_000n;
  height = 1_000n;
  /** Unix seconds, the chain's clock. */
  time = 1_800_000_000n;
  readonly stored = new Map<Address, Stored>();
  readonly models = new Map<Address, Model>();
  /** Each account's associated token accounts of USDC and wrapped USDC. */
  readonly associatedOf = new Map<Address, Address[]>();
  readonly statuses = new Map<Signature, Landed>();
  /** Signed transactions waiting to land, with {@link Landing} "later". */
  readonly waiting: Uint8Array[] = [];
  /** Every transaction that landed, in order: the names of what it ran. */
  readonly landed: string[][] = [];
  /** The priority price of every transaction that landed, in order; 0 without one. */
  readonly prices: bigint[] = [];
  /** Every transaction that landed, in order: its fee payer. */
  readonly payers: Address[] = [];
  /** Every simulation: the names of what it ran. */
  readonly simulated: string[][] = [];
  /** Every simulation: the Ballast account its last instruction of the program names. */
  readonly simulatedFor: Array<Address | undefined> = [];
  /** Every simulation: its fee payer. */
  readonly simulatedPayers: Address[] = [];
  /** Every simulation: the data of each of its instructions. */
  readonly simulatedData: Uint8Array[][] = [];
  /** Every simulation: its transaction's size in bytes. */
  readonly simulatedSizes: number[] = [];
  /**
   * What an owner's instruction answers, by its name, once its signer is the account's owner:
   * an instruction error, or nothing when it runs. The fake models nothing of what it moves.
   * `"uncross"` refuses Phoenix's uncross crank with the error given.
   */
  readonly answers = new Map<string, unknown>();
  /** RPC calls by method. */
  readonly calls = new Map<string, number>();
  landing: Landing = "now";
  /** Methods that fail, with an error the RPC would throw. */
  readonly failing = new Set<string>();
  /** How a transaction that runs out of compute units fails. */
  exhaustion: Exhaustion = "budget";
  /** Fees the recent blocks paid, in micro-lamports per compute unit. */
  fees: number[] = [];
  /** The transactions that named each address, oldest first. */
  readonly history = new Map<Address, Named[]>();

  /** The RPC a provider would be, answering from this chain. */
  rpc(): SolanaRpc {
    const request =
      <A extends unknown[], R>(method: string, answer: (...args: A) => R | Promise<R>) =>
      (...args: A) => ({
        send: async () => {
          this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
          if (this.failing.has(method) || this.failing.has("*")) {
            throw new Error(`${method}: the provider is down`);
          }
          return answer(...args);
        },
      });
    return {
      getProgramAccounts: request("getProgramAccounts", (program: Address, config: Gpa) =>
        this.programAccounts(program, config),
      ),
      getMultipleAccounts: request(
        "getMultipleAccounts",
        (addresses: Address[], config: { dataSlice?: { length: number } }) => ({
          context: { slot: this.slot },
          value: addresses.map((at) => this.info(at, config.dataSlice?.length)),
        }),
      ),
      getTokenAccountsByOwner: request(
        "getTokenAccountsByOwner",
        (owner: Address, filter: { mint: Address }) => ({
          context: { slot: this.slot },
          value: [...this.stored]
            .filter(([, stored]) => {
              const token = readToken(stored);
              return token !== null && token.owner === owner && token.mint === filter.mint;
            })
            .map(([pubkey]) => ({ pubkey, account: this.info(pubkey) })),
        }),
      ),
      getBalance: request("getBalance", (at: Address) => ({
        context: { slot: this.slot },
        value: this.stored.get(at)?.lamports ?? 0n,
      })),
      getLatestBlockhash: request("getLatestBlockhash", () => ({
        context: { slot: this.slot },
        value: {
          blockhash: blockhashAt(this.height),
          lastValidBlockHeight: this.height + 150n,
        },
      })),
      getRecentPrioritizationFees: request("getRecentPrioritizationFees", () =>
        this.fees.map((fee, i) => ({ slot: BigInt(i), prioritizationFee: BigInt(fee) })),
      ),
      simulateTransaction: request("simulateTransaction", (wire: string) =>
        this.simulateWire(wire),
      ),
      sendTransaction: request("sendTransaction", (wire: string) => this.sendWire(wire)),
      getSignatureStatuses: request("getSignatureStatuses", (signatures: Signature[]) => ({
        context: { slot: this.slot },
        value: signatures.map((signature) => {
          const landed = this.statuses.get(signature);
          return landed === undefined
            ? null
            : {
                slot: landed.slot,
                confirmations: 1n,
                err: landed.err,
                confirmationStatus: "confirmed",
              };
        }),
      })),
      getSignaturesForAddress: request(
        "getSignaturesForAddress",
        (at: Address, config: { readonly limit?: number; readonly until?: Signature } = {}) => {
          const newest = [...(this.history.get(at) ?? [])].reverse();
          const until = newest.findIndex(({ signature }) => signature === config.until);
          return newest
            .slice(0, until === -1 ? newest.length : until)
            .slice(0, config.limit ?? 1_000)
            .map(({ signature, slot, err }) => ({
              signature,
              slot,
              err,
              memo: null,
              blockTime: null,
              confirmationStatus: "confirmed",
            }));
        },
      ),
      getBlockHeight: request("getBlockHeight", () => this.height),
      getSlot: request("getSlot", () => this.slot - FINALIZED_LAG),
    } as unknown as SolanaRpc;
  }

  /** Says a transaction named `addresses`, in the current slot; `err` if it failed. */
  name(signature: Signature, addresses: readonly Address[], err: unknown = null): void {
    for (const at of addresses) {
      this.history.set(at, [...(this.history.get(at) ?? []), { signature, slot: this.slot, err }]);
    }
  }

  /**
   * Puts a program at `at` on the upgradeable loader: its account names its data at `data`,
   * whose head names the slot it was deployed in and who may upgrade it, its code after.
   */
  deploy(at: Address, data: Address, slot: bigint, authority: Address | null): void {
    const account = new Uint8Array(36);
    new DataView(account.buffer).setUint32(0, 2, true);
    account.set(encoder.encode(data), 4);
    this.stored.set(at, { owner: UPGRADEABLE_LOADER_ADDRESS, data: account, lamports: 1_141_440n });
    const head = new Uint8Array(PROGRAM_DATA_HEAD + 64).fill(0xc0);
    const view = new DataView(head.buffer);
    view.setUint32(0, 3, true);
    view.setBigUint64(4, slot, true);
    head.fill(0, 12, PROGRAM_DATA_HEAD);
    if (authority !== null) {
      head[12] = 1;
      head.set(encoder.encode(authority), 13);
    }
    this.stored.set(data, { owner: UPGRADEABLE_LOADER_ADDRESS, data: head, lamports: 1_000_000n });
  }

  /** Puts Phoenix's header of a group at `at`, spanning `arenas`: mainnet's span 1 each. */
  arenas(at: Address, arenas: number): void {
    const data = new Uint8Array(ARENAS_OFFSET + 30);
    new DataView(data.buffer).setUint16(ARENAS_OFFSET, arenas, true);
    this.stored.set(at, { owner: PHOENIX_ETERNAL_ADDRESS, data, lamports: 1_000_000n });
  }

  /**
   * Puts a Ballast account at `at` with the model's defaults, or those given, and its two
   * associated token accounts unless `tokens` is false.
   */
  async account(
    at: Address,
    spec: AccountSpec = {},
    model: Partial<Model> = {},
    tokens = true,
  ): Promise<void> {
    const usdc = await associatedTokenAddress(at, USDC_MINT);
    const wrapped = await associatedTokenAddress(at, PHOENIX_USDC_MINT);
    this.associatedOf.set(at, [usdc, wrapped]);
    if (tokens) {
      this.token(usdc, at, USDC_MINT);
      this.token(wrapped, at, PHOENIX_USDC_MINT);
    }
    this.stored.set(at, {
      owner: BALLAST_PROGRAM_ADDRESS,
      data: ballastAccountBytes(
        {
          ...spec,
          splines: spec.splines ?? (await phoenixSplinesAddress(ORDERBOOK)),
        },
        await Promise.all(MORE_ORDERBOOKS.map((book) => phoenixSplinesAddress(book))),
      ),
      lamports: 10_000_000n,
    });
    this.models.set(at, {
      rule: "none",
      after: "none",
      queues: false,
      queued: false,
      budget: true,
      broken: null,
      urgent: false,
      exhausts: null,
      ...model,
    });
  }

  /**
   * Leaves `orders` resting on `orderbook` across its market makers' quotes, as a fast move
   * does (T-87). A reduction naming the book runs out of compute until uncross cranks have
   * matched them all: the tests cross books deeper than a transaction pays to match.
   */
  cross(orderbook: Address, orders: number): void {
    const data = new Uint8Array(4);
    new DataView(data.buffer).setUint32(0, orders, true);
    this.stored.set(orderbook, { owner: PHOENIX_ETERNAL_ADDRESS, data, lamports: 1_000_000n });
  }

  /** The orders resting across the quotes of `orderbook`. */
  crossed(orderbook: Address): number {
    return crossedOn(this.stored, orderbook);
  }

  /** The account's model, to change what the rule names. */
  model(at: Address): Model {
    const found = this.models.get(at);
    if (found === undefined) {
      throw new Error(`no account at ${at}`);
    }
    return found;
  }

  /** The JLP market's two reserves, and the lookup table at `table` holding `addresses`. */
  venues(table: Address, addresses: readonly Address[] = []): void {
    this.stored.set(JLP_RESERVE_ADDRESS, {
      owner: KLEND_PROGRAM_ADDRESS,
      data: reserveBytes(JLP_MINT, KEY(31)),
      lamports: 1n,
    });
    this.stored.set(USDC_RESERVE_ADDRESS, {
      owner: KLEND_PROGRAM_ADDRESS,
      data: reserveBytes(USDC_MINT, KEY(32)),
      lamports: 1n,
    });
    this.stored.set(table, {
      owner: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
      data: lookupTableBytes(addresses),
      lamports: 1n,
    });
  }

  /** The addresses the lookup table at `at` holds, and whether it can still change. */
  table(at: Address): { addresses: Address[]; frozen: boolean } | null {
    const stored = this.stored.get(at);
    if (stored === undefined || stored.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS) {
      return null;
    }
    return { addresses: tableAddresses(stored), frozen: stored.data[21] === 0 };
  }

  /** A token account of `owner` for `mint`, holding `amount`. */
  token(at: Address, owner: Address, mint: Address, amount = 0n): void {
    this.stored.set(at, {
      owner: TOKEN_PROGRAM_ADDRESS,
      data: tokenBytes(mint, owner, amount),
      lamports: TOKEN_ACCOUNT_RENT,
    });
  }

  /** The account's associated token accounts of USDC and wrapped USDC. */
  associated(account: Address): { usdc: Address; wrapped: Address } {
    const [usdc, wrapped] = this.associatedOf.get(account) ?? [];
    if (usdc === undefined || wrapped === undefined) {
      throw new Error(`no account at ${account}`);
    }
    return { usdc, wrapped };
  }

  /** What a token account holds, or `null` if there is none. */
  amount(at: Address): bigint | null {
    const stored = this.stored.get(at);
    return stored === undefined ? null : (readToken(stored)?.amount ?? null);
  }

  /** The account's withdrawal record, as its bytes hold it. */
  record(at: Address): { amount: bigint; unpaidSince: bigint } | null {
    const view = this.view(at);
    const amount = view.getBigUint64(669, true);
    const slot = view.getBigUint64(677, true);
    return amount === 0n && slot === 0n
      ? null
      : { amount, unpaidSince: view.getBigUint64(685, true) };
  }

  /** The mode in force, as its bytes hold it. */
  mode(at: Address): number {
    return this.view(at).getUint8(48);
  }

  /** Lands the transactions waiting, in the order they were sent. */
  land(): void {
    for (const wire of this.waiting.splice(0)) {
      this.commit(wire);
    }
  }

  /** Moves the chain on by `slots`, its height and its clock with it: 400 ms a slot. */
  advance(slots: bigint): void {
    const from = this.slot;
    this.slot += slots;
    this.height += slots;
    this.time += (this.slot * 2n) / 5n - (from * 2n) / 5n;
  }

  private view(at: Address): DataView {
    const stored = this.stored.get(at);
    if (stored === undefined) {
      throw new Error(`no account at ${at}`);
    }
    return new DataView(stored.data.buffer, stored.data.byteOffset, stored.data.byteLength);
  }

  private info(at: Address, sliceLength?: number) {
    const stored = this.stored.get(at);
    if (stored === undefined) {
      return null;
    }
    const data = sliceLength === undefined ? stored.data : stored.data.subarray(0, sliceLength);
    return {
      data: [getBase64Decoder().decode(data), "base64"],
      owner: stored.owner,
      lamports: stored.lamports,
      executable: false,
      space: BigInt(stored.data.length),
      rentEpoch: 0n,
    };
  }

  private programAccounts(program: Address, config: Gpa) {
    return [...this.stored]
      .filter(([, stored]) => {
        if (stored.owner !== program) {
          return false;
        }
        return (config.filters ?? []).every((filter) => {
          if ("dataSize" in filter) {
            return BigInt(stored.data.length) === filter.dataSize;
          }
          const bytes = getBase64Encoder().encode(filter.memcmp.bytes);
          const at = Number(filter.memcmp.offset);
          return bytes.every((byte, i) => stored.data[at + i] === byte);
        });
      })
      .map(([pubkey]) => ({ pubkey, account: this.info(pubkey) }));
  }

  private async simulateWire(wire: string) {
    const bytes = getBase64Encoder().encode(wire) as Uint8Array;
    tooLarge(bytes);
    const decoded = this.decode(bytes);
    const { names, result } = (await derivationError(decoded)) ?? this.run(decoded, true);
    this.simulated.push(names);
    this.simulatedPayers.push(decoded.payer);
    this.simulatedSizes.push(bytes.length);
    this.simulatedData.push(
      decoded.instructions.map((instruction) => Uint8Array.from(instruction.data ?? [])),
    );
    this.simulatedFor.push(
      decoded.instructions.findLast(
        (instruction) => instruction.programAddress === BALLAST_PROGRAM_ADDRESS,
      )?.accounts?.[1]?.address,
    );
    return {
      context: { slot: this.slot },
      value: {
        err: result.err,
        logs: result.logs,
        unitsConsumed: result.err === null ? 60_000n : 10_000n,
        accounts: null,
        returnData: null,
      },
    };
  }

  private async sendWire(wire: string): Promise<Signature> {
    const bytes = getBase64Encoder().encode(wire) as Uint8Array;
    tooLarge(bytes);
    const transaction = getTransactionDecoder().decode(bytes);
    const signature = getSignatureFromTransaction(transaction);
    const decoded = this.decode(bytes);
    const payerSignature = transaction.signatures[decoded.payer];
    if (
      payerSignature === null ||
      payerSignature === undefined ||
      !(await verifySignature(
        await getPublicKeyFromAddress(decoded.payer),
        payerSignature as SignatureBytes,
        transaction.messageBytes,
      ))
    ) {
      throw new Error("the fee payer's signature does not verify");
    }
    if (this.statuses.has(signature)) {
      throw new Error("This transaction has already been processed");
    }
    // Preflight: a transaction that would fail is not sent.
    const preflight = (await derivationError(decoded)) ?? this.run(decoded, true);
    if (preflight.result.err !== null) {
      throw new Error(`Transaction simulation failed: ${JSON.stringify(preflight.result.err)}`);
    }
    if (this.landing === "now") {
      this.commit(bytes);
    } else if (this.landing === "later" && !this.waiting.some((w) => sameBytes(w, bytes))) {
      this.waiting.push(bytes);
    }
    return signature;
  }

  private commit(bytes: Uint8Array): void {
    const transaction = getTransactionDecoder().decode(bytes);
    const signature = getSignatureFromTransaction(transaction);
    if (this.statuses.has(signature)) {
      return;
    }
    const decoded = this.decode(bytes);
    const { names, result } = this.run(decoded, false);
    this.statuses.set(signature, { slot: this.slot, err: result.err });
    this.landed.push(names);
    this.payers.push(decoded.payer);
    this.prices.push(
      decoded.instructions.reduce((price, instruction) => {
        const data = instruction.data;
        return instruction.programAddress === COMPUTE_BUDGET_PROGRAM_ADDRESS &&
          data !== undefined &&
          data[0] === 3
          ? new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(1, true)
          : price;
      }, 0n),
    );
  }

  private decode(bytes: Uint8Array) {
    const transaction = getTransactionDecoder().decode(bytes);
    const compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    if (compiled.version !== 0) {
      throw new Error(`a version ${String(compiled.version)} message`);
    }
    const tables = [...this.stored]
      .filter(([, stored]) => stored.owner === ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS)
      .map(([at, stored]) => [at, tableAddresses(stored)]);
    const message = decompileTransactionMessage(compiled, {
      addressesByLookupTableAddress: Object.fromEntries(tables),
    });
    return { payer: message.feePayer.address, instructions: message.instructions };
  }

  /**
   * Runs a transaction's instructions on a copy of the accounts; keeps the copy unless it is
   * a simulation or an instruction failed.
   */
  private run(
    transaction: ReturnType<FakeChain["decode"]>,
    simulation: boolean,
  ): { names: string[]; result: { err: unknown; logs: string[] } } {
    const draft = new Map([...this.stored].map(([k, v]) => [k, { ...v, data: v.data.slice() }]));
    const models = new Map([...this.models].map(([k, v]) => [k, { ...v }]));
    const names: string[] = [];
    const logs: string[] = [];
    for (const [i, instruction] of transaction.instructions.entries()) {
      const accounts = (instruction.accounts ?? []).map((meta) => meta.address);
      const data = Uint8Array.from(instruction.data ?? []);
      const name = nameOf(instruction.programAddress, data);
      names.push(name);
      const failure = this.step(name, accounts, data, transaction.payer, draft, models);
      if (failure !== null) {
        logs.push(...failureLogs(instruction.programAddress, failure, this.exhaustion));
        return { names, result: { err: { InstructionError: [i, failure] }, logs } };
      }
    }
    if (!simulation) {
      this.stored.clear();
      for (const [k, v] of draft) {
        this.stored.set(k, v);
      }
      this.models.clear();
      for (const [k, v] of models) {
        this.models.set(k, v);
      }
    }
    return { names, result: { err: null, logs } };
  }

  /** One instruction: `null` if it ran, the instruction error otherwise. */
  private step(
    name: string,
    accounts: readonly Address[],
    data: Uint8Array,
    payer: Address,
    draft: Map<Address, Stored>,
    models: Map<Address, Model>,
  ): unknown {
    const custom = (code: number) => ({ Custom: code });
    switch (name) {
      case "computeBudget":
        return null;
      case "createIdempotent": {
        const [, at, owner, mint] = accounts;
        if (at === undefined || owner === undefined || mint === undefined) {
          return "NotEnoughAccountKeys";
        }
        if (!draft.has(at)) {
          const funder = draft.get(payer);
          if (funder === undefined || funder.lamports < TOKEN_ACCOUNT_RENT) {
            return { Custom: 1 };
          }
          funder.lamports -= TOKEN_ACCOUNT_RENT;
          draft.set(at, {
            owner: TOKEN_PROGRAM_ADDRESS,
            data: tokenBytes(mint, owner, 0n),
            lamports: TOKEN_ACCOUNT_RENT,
          });
        }
        return null;
      }
      case "crank": {
        if (accounts.length !== 12) {
          return custom(3_005);
        }
        const wallet = accounts[9];
        const destination = accounts[10];
        const model = wallet === undefined ? undefined : models.get(wallet);
        const stored = destination === undefined ? undefined : draft.get(destination);
        const token = stored === undefined ? null : readToken(stored);
        if (
          model === undefined ||
          stored === undefined ||
          token === null ||
          token.owner !== wallet
        ) {
          return custom(3_012);
        }
        if (model.queued && model.budget && wallet !== undefined) {
          const record = readRecord(draft, wallet);
          writeTokenAmount(stored, token.amount + (record?.amount ?? 0n));
          model.queued = false;
        }
        return null;
      }
      case "uncross": {
        const refused = this.answers.get("uncross");
        if (refused !== undefined) {
          return refused;
        }
        const expected = [
          PHOENIX_ETERNAL_ADDRESS,
          PHOENIX_LOG_AUTHORITY,
          PHOENIX_GLOBAL_CONFIG,
          PHOENIX_PERP_ASSET_MAP,
          PHOENIX_GLOBAL_TRADER_INDEX,
          PHOENIX_ACTIVE_TRADER_BUFFER,
        ];
        const orderbook = accounts[6];
        if (
          accounts.length !== 8 ||
          data.length !== 16 ||
          orderbook === undefined ||
          expected.some((address, i) => accounts[i] !== address)
        ) {
          return custom(3_005);
        }
        // It matches at most its limit of the crossed orders, and nothing on a book not crossed.
        const limit = Number(new DataView(data.buffer, data.byteOffset).getBigUint64(8, true));
        const crossed = crossedOn(draft, orderbook);
        const book = draft.get(orderbook);
        if (book !== undefined && crossed > 0) {
          const left = crossed - Math.min(limit, crossed);
          new DataView(book.data.buffer, book.data.byteOffset).setUint32(0, left, true);
        }
        return null;
      }
      case "applySettings": {
        const [at] = accounts;
        const stored = at === undefined ? undefined : draft.get(at);
        if (stored === undefined) {
          return "AccountNotFound";
        }
        const view = dataView(stored);
        if (view.getUint8(86) === 0) {
          return custom(CODE.NoPendingSettings);
        }
        if (view.getBigInt64(87, true) > this.time) {
          return custom(CODE.SettingsNotDue);
        }
        stored.data.copyWithin(48, 95, 95 + 38);
        stored.data.fill(0, 86, 133);
        return null;
      }
      case "finishWithdrawal":
        return this.finish(accounts, draft, models);
      case "createLookupTable":
      case "extendLookupTable":
      case "freezeLookupTable":
        return this.lookupTable(name, accounts, data, payer, draft);
      case "topUpTrading":
      case "reduceTrading":
      case "repayLending":
      case "returnExcess":
        return this.remedy(name, accounts, draft, models);
      case "depositCollateral":
      case "withdrawCollateral":
      case "borrow":
      case "repay":
      case "depositMargin":
      case "withdrawMargin":
      case "placeOrder":
      case "withdrawTokens": {
        const [owner, at] = accounts;
        const stored = at === undefined ? undefined : draft.get(at);
        if (owner === undefined || stored === undefined) {
          return "AccountNotFound";
        }
        if (getAddressDecoder().decode(stored.data.subarray(16, 48)) !== owner) {
          return custom(CODE.NotTheOwner);
        }
        return this.answers.get(name) ?? null;
      }
      default:
        return "IncorrectProgramId";
    }
  }

  private remedy(
    name: RemedyName,
    accounts: readonly Address[],
    draft: Map<Address, Stored>,
    models: Map<Address, Model>,
  ): unknown {
    const custom = (code: number) => ({ Custom: code });
    const at = accounts[1];
    const stored = at === undefined ? undefined : draft.get(at);
    const model = at === undefined ? undefined : models.get(at);
    if (at === undefined || stored === undefined || model === undefined) {
      return "AccountNotFound";
    }
    // Every token account it names must exist.
    const missing = accounts.some(
      (account) => isAssociatedOf(account, at, this) && !draft.has(account),
    );
    if (missing) {
      return custom(CODE.WrongTokenAccount);
    }
    if (dataView(stored).getUint8(48) !== 2) {
      return custom(CODE.AutopilotOff);
    }
    if (model.rule === "none") {
      return custom(CODE.NotTriggered);
    }
    if (model.rule !== name) {
      return custom(CODE.OtherRemedy);
    }
    const pending = readRecord(draft, at) !== null;
    if (
      pending &&
      (name === "repayLending" ||
        name === "returnExcess" ||
        (name === "reduceTrading" && !model.urgent))
    ) {
      return custom(CODE.WithdrawalPending);
    }
    if (model.broken === name) {
      return custom(VENUE_ERROR);
    }
    if (
      model.exhausts === name ||
      (name === "reduceTrading" && accounts.some((account) => crossedOn(draft, account) > 0))
    ) {
      return this.exhaustion === "budget"
        ? "ComputationalBudgetExceeded"
        : "ProgramFailedToComplete";
    }
    model.rule = model.after;
    if ((name === "repayLending" || name === "returnExcess") && model.queues) {
      writeRecord(stored, { amount: 100_000_000n, slot: this.slot, unpaidSince: 0n, remedy: 0x42 });
      model.queued = true;
    }
    return null;
  }

  /**
   * The address lookup table program: a table is created at the address its derivation
   * checked (`derivationError`), extended by its authority, and frozen by it.
   */
  private lookupTable(
    name: string,
    accounts: readonly Address[],
    data: Uint8Array,
    payer: Address,
    draft: Map<Address, Stored>,
  ): unknown {
    const [at, authority] = accounts;
    if (at === undefined || authority === undefined) {
      return "NotEnoughAccountKeys";
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const stored = draft.get(at);
    if (name === "createLookupTable") {
      const funder = draft.get(payer);
      if (stored !== undefined) {
        return "AccountAlreadyInitialized";
      }
      const slot = view.getBigUint64(4, true);
      if (slot > this.slot || this.slot - slot >= 512n) {
        return "InvalidInstructionData";
      }
      if (funder === undefined || funder.lamports < TABLE_RENT) {
        return "InsufficientFunds";
      }
      funder.lamports -= TABLE_RENT;
      const meta = new Uint8Array(TABLE_META_SIZE);
      const metaView = new DataView(meta.buffer);
      metaView.setUint32(0, 1, true);
      metaView.setBigUint64(4, 0xffff_ffff_ffff_ffffn, true);
      meta[21] = 1;
      meta.set(encoder.encode(authority), 22);
      draft.set(at, {
        owner: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
        data: meta,
        lamports: TABLE_RENT,
      });
      return null;
    }
    if (stored === undefined || stored.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS) {
      return "UninitializedAccount";
    }
    if (stored.data[21] !== 1) {
      return "Immutable";
    }
    if (getAddressDecoder().decode(stored.data.subarray(22, 54)) !== authority) {
      return "IncorrectAuthority";
    }
    if (name === "freezeLookupTable") {
      if (stored.data.length === TABLE_META_SIZE) {
        return "InvalidInstructionData";
      }
      stored.data[21] = 0;
      stored.data.fill(0, 22, 54);
      return null;
    }
    const count = Number(view.getBigUint64(4, true));
    const held = (stored.data.length - TABLE_META_SIZE) / 32;
    if (count === 0 || data.length !== 12 + 32 * count || held + count > 256) {
      return "InvalidInstructionData";
    }
    const grown = new Uint8Array(stored.data.length + 32 * count);
    grown.set(stored.data, 0);
    grown.set(data.subarray(12), stored.data.length);
    stored.data = grown;
    return null;
  }

  private finish(
    accounts: readonly Address[],
    draft: Map<Address, Stored>,
    models: Map<Address, Model>,
  ): unknown {
    const custom = (code: number) => ({ Custom: code });
    const at = accounts[1];
    const stored = at === undefined ? undefined : draft.get(at);
    const model = at === undefined ? undefined : models.get(at);
    if (at === undefined || stored === undefined || model === undefined) {
      return "AccountNotFound";
    }
    const record = readRecord(draft, at);
    if (record === null) {
      return custom(CODE.NoPendingWithdrawal);
    }
    if (model.queued) {
      return custom(CODE.WithdrawalNotPaid);
    }
    // The payout account: the wrapped USDC account of the PDA's the instruction names.
    const payout = accounts.find((account) => {
      const found = draft.get(account);
      const token = found === undefined ? null : readToken(found);
      return token !== null && token.owner === at && token.mint === PHOENIX_USDC_MINT;
    });
    const payoutStored = payout === undefined ? undefined : draft.get(payout);
    const token = payoutStored === undefined ? null : readToken(payoutStored);
    if (payoutStored === undefined || token === null) {
      return custom(CODE.WrongTokenAccount);
    }
    if (token.amount >= record.amount) {
      writeTokenAmount(payoutStored, token.amount - record.amount);
      writeRecord(stored, null);
      return null;
    }
    if (record.unpaidSince === 0n) {
      writeRecord(stored, { ...record, unpaidSince: this.slot });
      return null;
    }
    if (this.slot - record.unpaidSince >= PAYOUT_WINDOW_SLOTS) {
      writeRecord(stored, null);
      return null;
    }
    return custom(CODE.PayoutNotFound);
  }
}

interface Gpa {
  readonly filters?: ReadonlyArray<
    | { readonly dataSize: bigint }
    | { readonly memcmp: { readonly offset: bigint; readonly bytes: string } }
  >;
}

/** The orders resting across the quotes of the book at `at`, in `stored`: none if it is not one. */
function crossedOn(stored: ReadonlyMap<Address, Stored>, at: Address): number {
  const book = stored.get(at);
  return book?.owner === PHOENIX_ETERNAL_ADDRESS && book.data.length === 4
    ? new DataView(book.data.buffer, book.data.byteOffset).getUint32(0, true)
    : 0;
}

/** What the runtime logs where an instruction of `program` fails with `failure`. */
function failureLogs(program: Address, failure: unknown, exhaustion: Exhaustion): string[] {
  if (failure !== "ProgramFailedToComplete") {
    return [`Program ${program} failed: ${JSON.stringify(failure)}`];
  }
  switch (exhaustion) {
    case "truncated":
      return ["Log truncated"];
    case "panic":
      return [
        "Program log: panicked at src/lib.rs:1:1",
        `Program ${program} failed: Program failed to complete`,
      ];
    default:
      return [
        `Program ${PHOENIX_ETERNAL_ADDRESS} failed: exceeded CUs meter at BPF instruction`,
        `Program ${program} failed: Program failed to complete`,
      ];
  }
}

/** What an instruction is, by its program and its first bytes. */
function nameOf(program: Address, data: ArrayLike<number>): string {
  if (program === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
    return "computeBudget";
  }
  if (program === ASSOCIATED_TOKEN_PROGRAM_ADDRESS && data.length === 1 && data[0] === 1) {
    return "createIdempotent";
  }
  if (program === PHOENIX_ETERNAL_ADDRESS && sameBytes(data, CONSUME_WITHDRAW_QUEUE)) {
    return "crank";
  }
  if (
    program === PHOENIX_ETERNAL_ADDRESS &&
    data.length >= UNCROSS_CRANK.length &&
    sameBytes(Array.from(data).slice(0, UNCROSS_CRANK.length), UNCROSS_CRANK)
  ) {
    return "uncross";
  }
  if (program === ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS) {
    const variant = new DataView(Uint8Array.from(data).buffer).getUint32(0, true);
    return (
      ["createLookupTable", "freezeLookupTable", "extendLookupTable"][variant] ??
      `unknown:${program}`
    );
  }
  if (program === BALLAST_PROGRAM_ADDRESS) {
    const tag = data[0];
    const found = Object.entries(INSTRUCTION_TAG).find(([, value]) => value === tag);
    return found?.[0] ?? "unknown";
  }
  return `unknown:${program}`;
}

/** Whether `at` is a token account the fake knows as one of `account`'s associated ones. */
function isAssociatedOf(at: Address, account: Address, chain: FakeChain): boolean {
  return (chain.associatedOf.get(account) ?? []).includes(at);
}

/** The node refuses a transaction larger than a packet, as it decodes it. */
function tooLarge(bytes: Uint8Array): void {
  if (bytes.length > MAX_TRANSACTION_SIZE) {
    throw new Error(
      `base64 encoded solana_transaction::versioned::VersionedTransaction too large: ${bytes.length} bytes (max: encoded/raw 1644/${MAX_TRANSACTION_SIZE})`,
    );
  }
}

/**
 * Checks a `CreateLookupTable` names the address its authority and slot derive, with its
 * bump: what the lookup table program checks, and the fake's step cannot, being synchronous.
 */
async function derivationError(transaction: {
  readonly instructions: ReadonlyArray<{
    readonly programAddress: Address;
    readonly accounts?: ReadonlyArray<{ readonly address: Address }>;
    readonly data?: ArrayLike<number>;
  }>;
}): Promise<{ names: string[]; result: { err: unknown; logs: string[] } } | null> {
  for (const [i, instruction] of transaction.instructions.entries()) {
    const data = Uint8Array.from(instruction.data ?? []);
    if (instruction.programAddress !== ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS || data[0] !== 0) {
      continue;
    }
    const [table, authority] = (instruction.accounts ?? []).map((meta) => meta.address);
    const view = new DataView(data.buffer);
    const slot = new Uint8Array(8);
    new DataView(slot.buffer).setBigUint64(0, view.getBigUint64(4, true), true);
    const [derived, bump] =
      authority === undefined
        ? [undefined, undefined]
        : await getProgramDerivedAddress({
            programAddress: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
            seeds: [encoder.encode(authority), slot],
          });
    if (derived !== table || bump !== data[12]) {
      return {
        names: ["createLookupTable"],
        result: { err: { InstructionError: [i, "InvalidArgument"] }, logs: [] },
      };
    }
  }
  return null;
}

/** The addresses a lookup table's bytes hold. */
function tableAddresses(stored: Stored): Address[] {
  const decoder = getAddressDecoder();
  const addresses: Address[] = [];
  for (let at = TABLE_META_SIZE; at + 32 <= stored.data.length; at += 32) {
    addresses.push(decoder.decode(stored.data.subarray(at, at + 32)));
  }
  return addresses;
}

function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return a.length === b.length && Array.from(a).every((byte, i) => byte === b[i]);
}

function dataView(stored: Stored): DataView {
  return new DataView(stored.data.buffer, stored.data.byteOffset, stored.data.byteLength);
}

function readToken(stored: Stored): { mint: Address; owner: Address; amount: bigint } | null {
  if (stored.owner !== TOKEN_PROGRAM_ADDRESS || stored.data.length < 72) {
    return null;
  }
  const decoder = getAddressDecoder();
  return {
    mint: decoder.decode(stored.data.subarray(0, 32)),
    owner: decoder.decode(stored.data.subarray(32, 64)),
    amount: dataView(stored).getBigUint64(64, true),
  };
}

function writeTokenAmount(stored: Stored, amount: bigint): void {
  dataView(stored).setBigUint64(64, amount, true);
}

function readRecord(
  draft: ReadonlyMap<Address, Stored>,
  at: Address,
): { amount: bigint; slot: bigint; unpaidSince: bigint; remedy: number } | null {
  const stored = draft.get(at);
  if (stored === undefined) {
    return null;
  }
  const view = dataView(stored);
  const record = {
    amount: view.getBigUint64(669, true),
    slot: view.getBigUint64(677, true),
    unpaidSince: view.getBigUint64(685, true),
    remedy: view.getUint8(693),
  };
  return record.amount === 0n && record.slot === 0n ? null : record;
}

function writeRecord(
  stored: Stored,
  record: { amount: bigint; slot: bigint; unpaidSince: bigint; remedy: number } | null,
): void {
  const view = dataView(stored);
  view.setBigUint64(669, record?.amount ?? 0n, true);
  view.setBigUint64(677, record?.slot ?? 0n, true);
  view.setBigUint64(685, record?.unpaidSince ?? 0n, true);
  view.setUint8(693, record?.remedy ?? 0);
}

/** A Ballast account's bytes, as `docs/reference/accounts.md` lays them out. */
export function ballastAccountBytes(
  spec: AccountSpec,
  moreSplines: readonly Address[] = [],
): Uint8Array {
  const data = new Uint8Array(ACCOUNT_SIZE);
  const view = new DataView(data.buffer);
  data.set(ACCOUNT_DISCRIMINATOR, 0);
  view.setUint8(8, 1);
  view.setUint8(9, 255);
  data.set(encoder.encode(spec.owner ?? KEY(9)), 16);
  const settings = (at: number, mode: number) => {
    view.setUint8(at, mode);
    view.setUint8(at + 1, 0);
    [11_000, 13_000, 16_000, 6_000, 7_000, 5_000, 100].forEach((value, i) => {
      view.setUint32(at + 2 + i * 4, value, true);
    });
    view.setBigInt64(at + 30, 1_000_000n, true);
  };
  const modes = { off: 0, warnOnly: 1, protect: 2 } as const;
  settings(48, modes[spec.mode ?? "protect"]);
  if (spec.pendingAt !== undefined) {
    view.setUint8(86, 1);
    view.setBigInt64(87, spec.pendingAt, true);
    settings(95, modes.protect);
  }
  if (spec.venues !== false) {
    // Kamino: venue 1, configuration 1, then the configuration 8 bytes after the slot starts.
    view.setUint8(133, 1);
    view.setUint8(134, 1);
    data.set(encoder.encode(JLP_MARKET_ADDRESS), 141);
    data.set(encoder.encode(OBLIGATION), 173);
    data.set(encoder.encode(JLP_RESERVE_ADDRESS), 205);
    data.set(encoder.encode(USDC_RESERVE_ADDRESS), 237);
    // Phoenix: venue 2, configuration 1; the trader, then one market.
    view.setUint8(397, 2);
    view.setUint8(398, 1);
    data.set(encoder.encode(TRADER), 405);
    data.set(encoder.encode(ORDERBOOK), 437);
    data.set(encoder.encode(spec.splines ?? KEY(203)), 469);
    view.setUint32(501, 0, true);
    // The markets after it, 68 bytes each: the book, its splines, the asset.
    for (let i = 1; i < (spec.markets ?? 1); i += 1) {
      const at = 437 + i * 68;
      data.set(encoder.encode(MORE_ORDERBOOKS[i - 1] ?? KEY(250)), at);
      data.set(encoder.encode(moreSplines[i - 1] ?? KEY(251)), at + 32);
      view.setUint32(at + 64, i, true);
    }
  }
  if (spec.withdrawal !== undefined) {
    view.setBigUint64(669, spec.withdrawal.amount, true);
    view.setBigUint64(677, spec.withdrawal.slot, true);
    view.setBigUint64(685, spec.withdrawal.unpaidSince ?? 0n, true);
    view.setUint8(693, spec.withdrawal.remedy ?? 0x42);
  }
  return data;
}

/** A klend reserve's bytes with the fields the SDK reads: its mint, vaults and no farms. */
export function reserveBytes(mint: Address, vault: Address): Uint8Array {
  const data = new Uint8Array(8 + 8_616);
  data.set(RESERVE_DISCRIMINATOR, 0);
  data.set(encoder.encode(JLP_MARKET_ADDRESS), 32);
  data.set(encoder.encode(mint), 128);
  data.set(encoder.encode(vault), 160);
  data.set(encoder.encode(KEY(33)), 192);
  data.set(encoder.encode(TOKEN_PROGRAM_ADDRESS), 408);
  data.set(encoder.encode(KEY(34)), 2_560);
  data.set(encoder.encode(KEY(35)), 2_600);
  data.set(encoder.encode(KEY(36)), 5_112);
  return data;
}

/**
 * A klend obligation's bytes: the receipts it holds of each reserve, and what it owes each, in
 * base units times 2^60.
 */
export function obligationBytes(positions: {
  readonly deposits: ReadonlyArray<{ readonly reserve: Address; readonly amount: bigint }>;
  readonly borrows: ReadonlyArray<{ readonly reserve: Address; readonly amountSf: bigint }>;
}): Uint8Array {
  const data = new Uint8Array(8 + 3_336);
  const view = new DataView(data.buffer);
  data.set(OBLIGATION_DISCRIMINATOR, 0);
  data.set(encoder.encode(JLP_MARKET_ADDRESS), 32);
  positions.deposits.forEach(({ reserve, amount }, i) => {
    const at = 96 + i * 136;
    data.set(encoder.encode(reserve), at);
    view.setBigUint64(at + 32, amount, true);
  });
  positions.borrows.forEach(({ reserve, amountSf }, i) => {
    const at = 1_208 + i * 200;
    data.set(encoder.encode(reserve), at);
    view.setBigUint64(at + 88, amountSf & 0xffff_ffff_ffff_ffffn, true);
    view.setBigUint64(at + 96, amountSf >> 64n, true);
  });
  return data;
}

/** An SPL Token account's bytes: its mint, its owner, its amount. */
export function tokenBytes(mint: Address, owner: Address, amount: bigint): Uint8Array {
  const data = new Uint8Array(165);
  data.set(encoder.encode(mint), 0);
  data.set(encoder.encode(owner), 32);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  data[108] = 1;
  return data;
}

/** An active address lookup table's bytes, holding `addresses`. */
export function lookupTableBytes(addresses: readonly Address[]): Uint8Array {
  const data = new Uint8Array(56 + 32 * addresses.length);
  const view = new DataView(data.buffer);
  view.setUint32(0, 1, true);
  view.setBigUint64(4, 0xffff_ffff_ffff_ffffn, true);
  addresses.forEach((at, i) => {
    data.set(encoder.encode(at), 56 + 32 * i);
  });
  return data;
}

function blockhashAt(height: bigint): Blockhash {
  const bytes = new Uint8Array(32);
  new DataView(bytes.buffer).setBigUint64(0, height + 1n, true);
  return getBase58Decoder().decode(bytes) as Blockhash;
}
