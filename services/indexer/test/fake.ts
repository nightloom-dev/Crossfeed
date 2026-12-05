/**
 * A chain the indexer's tests talk to instead of an RPC, as the keeper's do (ADR 0017,
 * "Tests"). It holds the program's transactions by slot and answers the four methods the
 * indexer reads, as a node does: newest first, with `before` and `until`, confirmed or
 * finalized by the slot a test finalizes. A test lands, drops (a rollback), moves (a
 * transaction landed again in another slot), withholds (a node that lists what it does not
 * return yet) and makes any method fail.
 *
 * Transactions are shaped like `getTransaction`'s `json` encoding, through kit: numbers that
 * kit upcasts are bigints, indexes are numbers.
 */
import {
  BALLAST_PROGRAM_ADDRESS,
  createAccountInstruction,
  EVENT_AUTHORITY_ADDRESS,
  findBallastAccountAddress,
  INSTRUCTION_TAG,
  SYSTEM_PROGRAM_ADDRESS,
} from "@ballast/sdk";
import {
  type Address,
  getAddressDecoder,
  getBase58Decoder,
  type ReadonlyUint8Array,
  type Signature,
} from "@solana/kit";
import type { IndexerRpc } from "../src/rpc.js";

/** A test address: 32 bytes of `n`. */
export const KEY = (n: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(n));

/** A test signature, the `n`th: 64 bytes, `n` first. */
export function SIG(n: number): Signature {
  const bytes = new Uint8Array(64).fill(7);
  new DataView(bytes.buffer).setUint32(0, n, true);
  return getBase58Decoder().decode(bytes) as Signature;
}

const base58 = (bytes: ReadonlyUint8Array): string => getBase58Decoder().decode(bytes);

/** The settings of the vector "the account is created", as `create_account` takes them. */
export const SETTINGS = {
  mode: "protect",
  trading: { min: 60_000, target: 90_000, max: 150_000 },
  lending: { target: 6_000, trigger: 7_500, borrowCapLtv: 5_000 },
  returnThreshold: 50_000_000n,
  maxSlippage: 50,
  deleverageOrder: "tradingFirst",
} as const satisfies Parameters<typeof createAccountInstruction>[0]["settings"];

/** What a transaction does, for {@link rawTransaction}. */
export interface TxSpec {
  /** The fee payer and first account: the owner, or a keeper. */
  readonly signer: Address;
  readonly account: Address;
  /** Event instructions' data, emitted in this order by the top instruction. */
  readonly events?: readonly Uint8Array[];
  /** The top instruction is `create_account` of `signer` and this index. */
  readonly create?: number;
  /** It failed: `meta.err` is set and nothing was emitted. */
  readonly failed?: boolean;
  /** The event authority and the system program come from a lookup table. */
  readonly lookup?: boolean;
}

/** Account keys: 0 signer, 1 account, 2 Ballast, 3 event authority, 4 system program. */
const I = { signer: 0, account: 1, ballast: 2, authority: 3, system: 4 } as const;

/** `spec` as `getTransaction` returns it, but for `slot` and `blockTime`, which the chain adds. */
export function rawTransaction(signature: Signature, spec: TxSpec): Record<string, unknown> {
  const top =
    spec.create === undefined
      ? new Uint8Array([INSTRUCTION_TAG.topUpTrading])
      : (createAccountInstruction({
          owner: spec.signer,
          account: spec.account,
          index: spec.create,
          settings: SETTINGS,
        }).data ?? new Uint8Array());
  const accounts =
    spec.create === undefined
      ? [I.signer, I.account, I.authority, I.ballast]
      : [I.signer, I.account, I.system, I.authority, I.ballast];
  const tail: Address[] = [EVENT_AUTHORITY_ADDRESS, SYSTEM_PROGRAM_ADDRESS];
  return {
    meta: {
      err: spec.failed === true ? { InstructionError: [0, { Custom: 0xba11_0701 }] } : null,
      fee: 5_000n,
      innerInstructions:
        spec.failed === true || (spec.events ?? []).length === 0
          ? []
          : [
              {
                index: 0,
                instructions: (spec.events ?? []).map((data) => ({
                  programIdIndex: I.ballast,
                  accounts: [I.authority],
                  data: base58(data),
                  stackHeight: 2,
                })),
              },
            ],
      loadedAddresses:
        spec.lookup === true ? { writable: [], readonly: tail } : { writable: [], readonly: [] },
      logMessages: [],
      postBalances: [],
      preBalances: [],
      status: spec.failed === true ? { Err: "failed" } : { Ok: null },
    },
    transaction: {
      message: {
        accountKeys: [
          spec.signer,
          spec.account,
          BALLAST_PROGRAM_ADDRESS,
          ...(spec.lookup === true ? [] : tail),
        ],
        header: {
          numRequiredSignatures: 1,
          numReadonlySignedAccounts: 0,
          numReadonlyUnsignedAccounts: 3,
        },
        instructions: [
          { programIdIndex: I.ballast, accounts, data: base58(top), stackHeight: null },
        ],
        recentBlockhash: "11111111111111111111111111111111",
      },
      signatures: [signature],
    },
    version: spec.lookup === true ? 0 : "legacy",
  };
}

/** The account `owner` makes with `index`. */
export async function accountOf(owner: Address, index = 0): Promise<Address> {
  return (await findBallastAccountAddress(owner, index)).address;
}

interface Landed {
  readonly signature: Signature;
  slot: bigint;
  readonly blockTime: bigint | null;
  raw: unknown;
  readonly failed: boolean;
}

type Method = "getSignaturesForAddress" | "getTransaction" | "getSlot" | "getSignatureStatuses";

/** In {@link FakeChain.fail}'s list: this call is answered. */
export const PASS = Symbol("pass");

/** A call the indexer made, with what it asked. */
export interface Call {
  readonly method: Method;
  readonly params: readonly unknown[];
}

export class FakeChain {
  /** The newest finalized slot. */
  finalized = 0n;
  readonly calls: Call[] = [];
  /** Listed, but `getTransaction` answers `null`: a node that lags. */
  readonly withheld = new Set<Signature>();
  /** Not listed, though there: a listing that lags. `getSignatureStatuses` still knows them. */
  readonly hidden = new Set<Signature>();
  #landed: Landed[] = [];
  readonly #failures = new Map<Method, unknown[]>();
  #next = 1;

  /** Lands a transaction of `spec` in `slot`; returns its signature. */
  land(spec: TxSpec, slot: bigint, signature: Signature = SIG(this.#next++)): Signature {
    this.#landed.push({
      signature,
      slot,
      blockTime: 1_765_000_000n + slot - 385_000_000n,
      raw: rawTransaction(signature, spec),
      failed: spec.failed === true,
    });
    return signature;
  }

  /** Lands `raw`, whatever it is, as a successful transaction in `slot`. */
  landRaw(raw: unknown, slot: bigint): Signature {
    const signature = SIG(this.#next++);
    this.#landed.push({ signature, slot, blockTime: null, raw, failed: false });
    return signature;
  }

  /** A rollback: the transaction is gone from every node. */
  drop(signature: Signature): void {
    this.#landed = this.#landed.filter((one) => one.signature !== signature);
  }

  /** The transaction landed again, in `slot`, after its first block was rolled back. */
  move(signature: Signature, slot: bigint): void {
    const found = this.#landed.find((one) => one.signature === signature);
    if (found === undefined) {
      throw new Error("no such transaction");
    }
    this.#landed = [...this.#landed.filter((one) => one !== found), { ...found, slot }];
  }

  /** The next `errors.length` calls of `method` throw these, one each; {@link PASS} answers one. */
  fail(method: Method, ...errors: unknown[]): void {
    this.#failures.set(method, [...(this.#failures.get(method) ?? []), ...errors]);
  }

  /** Forgets the failures still queued: the provider is well again. */
  recover(): void {
    this.#failures.clear();
  }

  /** The newest slot landed, or the finalized one. */
  get tip(): bigint {
    let tip = this.finalized;
    for (const one of this.#landed) {
      if (one.slot > tip) {
        tip = one.slot;
      }
    }
    return tip;
  }

  /** Newest first: by slot, and in a slot the one landed last first. */
  #listing(): Landed[] {
    return this.#landed
      .map((one, at) => ({ one, at }))
      .sort((a, b) => (a.one.slot === b.one.slot ? b.at - a.at : a.one.slot > b.one.slot ? -1 : 1))
      .map(({ one }) => one);
  }

  #answer<T>(method: Method, params: readonly unknown[], value: () => T) {
    return {
      send: async (): Promise<T> => {
        this.calls.push({ method, params });
        const queued = this.#failures.get(method) ?? [];
        if (queued.length > 0) {
          const [error, ...rest] = queued;
          this.#failures.set(method, rest);
          if (error !== PASS) {
            throw error;
          }
        }
        return value();
      },
    };
  }

  rpc(): IndexerRpc {
    const status = (one: Landed) => (one.slot <= this.finalized ? "finalized" : "confirmed");
    const rpc = {
      getSlot: (config?: { commitment?: string }) =>
        this.#answer("getSlot", [config], () =>
          config?.commitment === "finalized" ? this.finalized : this.tip,
        ),
      getSignaturesForAddress: (
        address: Address,
        config: { limit?: number; before?: Signature; until?: Signature } = {},
      ) =>
        this.#answer("getSignaturesForAddress", [address, config], () => {
          if (address !== BALLAST_PROGRAM_ADDRESS) {
            return [];
          }
          let listing = this.#listing().filter((one) => !this.hidden.has(one.signature));
          if (config.before !== undefined) {
            const at = listing.findIndex((one) => one.signature === config.before);
            if (at < 0) {
              throw new Error("the node does not know `before`");
            }
            listing = listing.slice(at + 1);
          }
          if (config.until !== undefined) {
            const at = listing.findIndex((one) => one.signature === config.until);
            listing = at < 0 ? listing : listing.slice(0, at);
          }
          return listing.slice(0, config.limit ?? 1_000).map((one) => ({
            signature: one.signature,
            slot: one.slot,
            blockTime: one.blockTime,
            err: one.failed ? { InstructionError: [0, { Custom: 1 }] } : null,
            memo: null,
            confirmationStatus: status(one),
          }));
        }),
      getTransaction: (signature: Signature, config?: unknown) =>
        this.#answer("getTransaction", [signature, config], () => {
          const found = this.#landed.find((one) => one.signature === signature);
          if (found === undefined || this.withheld.has(signature)) {
            return null;
          }
          return typeof found.raw === "object" && found.raw !== null
            ? { slot: found.slot, blockTime: found.blockTime, ...found.raw }
            : found.raw;
        }),
      getSignatureStatuses: (signatures: readonly Signature[], config?: unknown) =>
        this.#answer("getSignatureStatuses", [signatures, config], () => ({
          context: { slot: this.tip },
          value: signatures.map((signature) => {
            const found = this.#landed.find((one) => one.signature === signature);
            return found === undefined
              ? null
              : {
                  slot: found.slot,
                  confirmations: null,
                  err: null,
                  confirmationStatus: status(found),
                };
          }),
        })),
    };
    return rpc as unknown as IndexerRpc;
  }
}
