/**
 * What the keeper reads from the chain and sends to it, through the RPC pool and the SDK.
 * Nothing here decides: it lists, reads, simulates, sends and waits.
 */
import {
  ACCOUNT_DISCRIMINATOR,
  ACCOUNT_SIZE,
  confirmTransaction,
  type Landing,
  type Lifetime,
  priorityPrice,
  type Simulation,
  sendTransaction,
  simulate,
  type TransactionPlan,
} from "@ballast/sdk";
import {
  type Address,
  blockhash,
  getAddressDecoder,
  getBase64Decoder,
  getBase64Encoder,
  type Instruction,
  type Signature,
} from "@solana/kit";
import type { RpcPool } from "./rpc.js";

/** An account's bytes and the program that owns it. */
export interface Stored {
  readonly owner: Address;
  readonly data: Uint8Array;
}

/** A token account and the amount it holds. */
export interface TokenHolding {
  readonly address: Address;
  readonly amount: bigint;
}

/** A transaction that named an address, as `getSignaturesForAddress` lists it. */
export interface SignedTransaction {
  readonly signature: Signature;
  readonly slot: bigint;
  /** It landed and failed. */
  readonly failed: boolean;
}

/** `getMultipleAccounts` takes 100 addresses at most. */
const BATCH = 100;
/** An SPL Token account's amount: after its mint and its owner. */
const TOKEN_AMOUNT_OFFSET = 64;
/** An address lookup table's addresses start after its 56 bytes of metadata. */
const LOOKUP_TABLE_META_SIZE = 56;
const LOOKUP_TABLE_ACTIVE = 0xffff_ffff_ffff_ffffn;

/**
 * The lifetime a simulation is compiled with: the RPC puts its latest blockhash in its place
 * (`replaceRecentBlockhash`).
 */
export const SIMULATION_LIFETIME: Lifetime = {
  blockhash: blockhash("11111111111111111111111111111111"),
  lastValidBlockHeight: 0n,
};

const bytesOf = (data: readonly [string, string]) =>
  getBase64Encoder().encode(data[0]) as Uint8Array;

/** What an SPL Token account holds: 0 if `data` is too short to be one. */
export function amountOf(data: Uint8Array): bigint {
  if (data.length < TOKEN_AMOUNT_OFFSET + 8) {
    return 0n;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(TOKEN_AMOUNT_OFFSET, true);
}

export class Chain {
  constructor(
    private readonly pool: RpcPool,
    private readonly programAddress: Address,
  ) {}

  /** Every account of the program that is a Ballast account, by its size and its first bytes. */
  async discover(): Promise<Array<{ readonly address: Address; readonly data: Uint8Array }>> {
    const found = await this.pool.read((rpc) =>
      rpc
        .getProgramAccounts(this.programAddress, {
          encoding: "base64",
          commitment: "confirmed",
          filters: [
            { dataSize: BigInt(ACCOUNT_SIZE) },
            {
              memcmp: {
                offset: 0n,
                bytes: getBase64Decoder().decode(ACCOUNT_DISCRIMINATOR) as never,
                encoding: "base64",
              },
            },
          ],
        })
        .send(),
    );
    return found.map(({ pubkey, account }) => ({ address: pubkey, data: bytesOf(account.data) }));
  }

  /** The accounts at `addresses`, in their order: `null` where there is none. */
  async read(addresses: readonly Address[]): Promise<Array<Stored | null>> {
    const found: Array<Stored | null> = [];
    for (let at = 0; at < addresses.length; at += BATCH) {
      const batch = addresses.slice(at, at + BATCH);
      const { value } = await this.pool.read((rpc) =>
        rpc.getMultipleAccounts(batch, { encoding: "base64", commitment: "confirmed" }).send(),
      );
      found.push(
        ...batch.map((_, i) => {
          const account = value[i];
          return account === null || account === undefined
            ? null
            : { owner: account.owner, data: bytesOf(account.data) };
        }),
      );
    }
    return found;
  }

  /** Which of `addresses` hold an account: read without their data. */
  async existing(addresses: readonly Address[]): Promise<Set<Address>> {
    const found = new Set<Address>();
    for (let at = 0; at < addresses.length; at += BATCH) {
      const batch = addresses.slice(at, at + BATCH);
      const { value } = await this.pool.read((rpc) =>
        rpc
          .getMultipleAccounts(batch, {
            encoding: "base64",
            commitment: "confirmed",
            dataSlice: { offset: 0, length: 0 },
          })
          .send(),
      );
      batch.forEach((address, i) => {
        if (value[i] !== null && value[i] !== undefined) {
          found.add(address);
        }
      });
    }
    return found;
  }

  /**
   * The first `length` bytes of the accounts at `addresses`, in their order, with their owners:
   * `null` where there is none. For accounts whose head is all that is read, such as a
   * program's data, which holds the whole program after it.
   */
  async heads(addresses: readonly Address[], length: number): Promise<Array<Stored | null>> {
    const found: Array<Stored | null> = [];
    for (let at = 0; at < addresses.length; at += BATCH) {
      const batch = addresses.slice(at, at + BATCH);
      const { value } = await this.pool.read((rpc) =>
        rpc
          .getMultipleAccounts(batch, {
            encoding: "base64",
            commitment: "confirmed",
            dataSlice: { offset: 0, length },
          })
          .send(),
      );
      found.push(
        ...batch.map((_, i) => {
          const account = value[i];
          return account === null || account === undefined
            ? null
            : { owner: account.owner, data: bytesOf(account.data) };
        }),
      );
    }
    return found;
  }

  /**
   * The transactions that named `address`, newest first: the latest `limit`, or, with `until`,
   * those after it, at most `limit`.
   */
  async signatures(
    address: Address,
    limit: number,
    until?: Signature,
  ): Promise<SignedTransaction[]> {
    const found = await this.pool.read((rpc) =>
      rpc
        .getSignaturesForAddress(address, {
          commitment: "confirmed",
          limit,
          ...(until === undefined ? {} : { until }),
        })
        .send(),
    );
    return found.map(({ signature, slot, err }) => ({ signature, slot, failed: err !== null }));
  }

  /** `owner`'s token accounts of `mint`, with what each holds. */
  async tokenAccounts(owner: Address, mint: Address): Promise<TokenHolding[]> {
    const { value } = await this.pool.read((rpc) =>
      rpc
        .getTokenAccountsByOwner(owner, { mint }, { encoding: "base64", commitment: "confirmed" })
        .send(),
    );
    return value.map(({ pubkey, account }) => ({
      address: pubkey,
      amount: amountOf(bytesOf(account.data)),
    }));
  }

  /** The addresses an active lookup table holds. Throws if it is not one, or is closing. */
  async lookupTable(address: Address): Promise<Address[]> {
    const [stored] = await this.read([address]);
    if (stored === null || stored === undefined) {
      throw new Error(`the lookup table ${address} does not exist`);
    }
    return decodeLookupTable(stored.data);
  }

  /** Simulates the plan on the latest blockhash. */
  simulate(plan: Omit<TransactionPlan, "lifetime">): Promise<Simulation> {
    return this.pool.read((rpc) => simulate(rpc, { ...plan, lifetime: SIMULATION_LIFETIME }));
  }

  /** The latest finalized slot: a recent slot every node knows. */
  slot(): Promise<bigint> {
    return this.pool.read((rpc) => rpc.getSlot({ commitment: "finalized" }).send());
  }

  async blockhash(): Promise<Lifetime> {
    const { value } = await this.pool.read((rpc) =>
      rpc.getLatestBlockhash({ commitment: "confirmed" }).send(),
    );
    return value;
  }

  priorityPrice(instructions: readonly Instruction[], max: bigint): Promise<bigint> {
    return this.pool.read((rpc) => priorityPrice(rpc, instructions, max));
  }

  /** Sends signed wire bytes to every provider; resolves once one took them. */
  async send(signed: Uint8Array): Promise<void> {
    await this.pool.all((rpc) => sendTransaction(rpc, signed));
  }

  /**
   * Waits for `signature` to land, fail or expire; `between` runs between two looks at its
   * status, which is where the keeper sends it again.
   */
  confirm(
    signature: Signature,
    lastValidBlockHeight: bigint,
    between: (ms: number) => Promise<void>,
    interval: number,
  ): Promise<Landing> {
    return this.pool.read((rpc) =>
      confirmTransaction(rpc, signature, lastValidBlockHeight, { interval, wait: between }),
    );
  }

  /** The lamports `address` holds. */
  async balance(address: Address): Promise<bigint> {
    const { value } = await this.pool.read((rpc) =>
      rpc.getBalance(address, { commitment: "confirmed" }).send(),
    );
    return value;
  }
}

/**
 * The addresses of an address lookup table, from its bytes: a `u32` state (1, a table), its
 * deactivation slot (all ones while active), its last extension, its authority, then the
 * addresses, 32 bytes each.
 */
export function decodeLookupTable(data: Uint8Array): Address[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (
    data.length < LOOKUP_TABLE_META_SIZE ||
    (data.length - LOOKUP_TABLE_META_SIZE) % 32 !== 0 ||
    view.getUint32(0, true) !== 1
  ) {
    throw new Error("not an address lookup table");
  }
  if (view.getBigUint64(4, true) !== LOOKUP_TABLE_ACTIVE) {
    throw new Error("the lookup table is being closed");
  }
  const decoder = getAddressDecoder();
  const addresses: Address[] = [];
  for (let at = LOOKUP_TABLE_META_SIZE; at < data.length; at += 32) {
    addresses.push(decoder.decode(data.subarray(at, at + 32)));
  }
  return addresses;
}
