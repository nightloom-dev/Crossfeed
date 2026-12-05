/**
 * What the indexer reads from the chain (ADR 0017, "Ingestion"): the program's
 * transactions, newest first, one of them in full, the finalized slot, and whether
 * transactions are still there. Reads only, through {@link RpcPool}.
 */
import type { Address, Signature } from "@solana/kit";
import type { RpcPool } from "./rpc.js";

/** A transaction of the program, as `getSignaturesForAddress` lists it. */
export interface Listed {
  readonly signature: Signature;
  readonly slot: bigint;
  /** When its block was produced, in Unix seconds; `null` if the node does not say. */
  readonly blockTime: bigint | null;
  /** It failed: it changed nothing and emitted nothing (ADR 0005). */
  readonly failed: boolean;
  /** The node says it is finalized. */
  readonly finalized: boolean;
}

/** Where a transaction stands now, by `getSignatureStatuses`. */
export interface Status {
  readonly slot: bigint;
  readonly finalized: boolean;
}

/** The most signatures `getSignatureStatuses` takes at once. */
const STATUSES_AT_ONCE = 256;

export class Chain {
  constructor(
    private readonly pool: RpcPool,
    readonly program: Address,
  ) {}

  /** The newest finalized slot: nothing at or below it is rolled back. */
  async finalizedSlot(): Promise<bigint> {
    return await this.pool.read((rpc) => rpc.getSlot({ commitment: "finalized" }).send());
  }

  /**
   * Up to `limit` of the program's confirmed transactions, newest first: older than
   * `before`, newer than `until`, when given.
   */
  async signatures(page: {
    readonly limit: number;
    readonly before?: Signature;
    readonly until?: Signature;
  }): Promise<Listed[]> {
    const listed = await this.pool.read((rpc) =>
      rpc
        .getSignaturesForAddress(this.program, {
          commitment: "confirmed",
          limit: page.limit,
          ...(page.before === undefined ? {} : { before: page.before }),
          ...(page.until === undefined ? {} : { until: page.until }),
        })
        .send(),
    );
    return listed.map((one) => ({
      signature: one.signature,
      slot: one.slot,
      blockTime: one.blockTime,
      failed: one.err !== null,
      finalized: one.confirmationStatus === "finalized",
    }));
  }

  /**
   * The transaction in full, in the `json` encoding, as the node gave it: checked by
   * `transaction.ts`, not here. `null` if the node does not have it.
   */
  async transaction(signature: Signature): Promise<unknown> {
    return await this.pool.read((rpc) =>
      rpc
        .getTransaction(signature, {
          encoding: "json",
          commitment: "confirmed",
          // Version 1 too: a node refuses a newer transaction than the caller says it reads.
          maxSupportedTransactionVersion: 1,
        })
        .send(),
    );
  }

  /** Where each of `signatures` stands, searching the whole history; `null` if nowhere. */
  async statuses(signatures: readonly Signature[]): Promise<(Status | null)[]> {
    const found: (Status | null)[] = [];
    for (let at = 0; at < signatures.length; at += STATUSES_AT_ONCE) {
      const batch = signatures.slice(at, at + STATUSES_AT_ONCE);
      const { value } = await this.pool.read((rpc) =>
        rpc.getSignatureStatuses(batch, { searchTransactionHistory: true }).send(),
      );
      found.push(
        ...batch.map((_, i) => {
          const status = value[i] ?? null;
          return status === null
            ? null
            : { slot: status.slot, finalized: status.confirmationStatus === "finalized" };
        }),
      );
    }
    return found;
  }
}
