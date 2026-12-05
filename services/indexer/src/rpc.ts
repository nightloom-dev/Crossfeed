/**
 * RPC providers, read only (ADR 0017, "What the indexer never does"). The type below names
 * the four methods the indexer calls; none of them signs or sends, and nothing else is
 * reachable through it.
 *
 * A read goes to the providers in their order until one answers. When every provider
 * failed, the round is tried again after a pause, a few times; then the read fails and the
 * tick with it, and the next tick starts again from what is kept. A provider is named by its
 * place in the list ("rpc1", "rpc2"…), never by its address, which holds its API key.
 */
import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  type GetSignatureStatusesApi,
  type GetSignaturesForAddressApi,
  type GetSlotApi,
  type GetTransactionApi,
  type Rpc,
  type RpcTransport,
} from "@solana/kit";

/** Everything the indexer may ask a node. */
export type IndexerRpc = Rpc<
  GetSignaturesForAddressApi & GetTransactionApi & GetSlotApi & GetSignatureStatusesApi
>;

export interface Provider {
  /** "rpc1", "rpc2"…: how logs and metrics name it. */
  readonly name: string;
  readonly rpc: IndexerRpc;
}

/** Every provider failed the request, in every round; the last error is the cause. */
export class RpcUnavailable extends Error {
  override readonly name = "RpcUnavailable";
  constructor(cause: unknown) {
    super("no RPC provider answered", { cause });
  }
}

export interface PoolOptions {
  readonly sleep: (ms: number) => Promise<void>;
  /** The pauses before each new round over the providers, in milliseconds. */
  readonly pauses?: readonly number[];
  /** Told of every failed request, with the provider's name. */
  readonly onError?: (provider: string, error: unknown) => void;
}

/** A rate limit usually lifts within seconds: three more rounds over about eight. */
export const DEFAULT_PAUSES: readonly number[] = [500, 2_000, 5_000];

export class RpcPool {
  constructor(
    readonly providers: readonly Provider[],
    private readonly options: PoolOptions,
  ) {
    if (providers.length === 0) {
      throw new RangeError("an RPC pool needs one provider or more");
    }
  }

  /** `request` answered by the first provider that answers, in rounds; else {@link RpcUnavailable}. */
  async read<T>(request: (rpc: IndexerRpc) => Promise<T>): Promise<T> {
    const pauses = this.options.pauses ?? DEFAULT_PAUSES;
    let last: unknown;
    for (let round = 0; round <= pauses.length; round += 1) {
      const pause = pauses[round - 1];
      if (pause !== undefined) {
        await this.options.sleep(pause);
      }
      for (const provider of this.providers) {
        try {
          return await request(provider.rpc);
        } catch (error) {
          last = error;
          this.options.onError?.(provider.name, error);
        }
      }
    }
    throw new RpcUnavailable(last);
  }
}

/**
 * A provider at `url` whose every request gives up after `timeout` milliseconds: an RPC that
 * hangs costs one timeout, then the next provider is asked.
 */
export function provider(name: string, url: string, timeout: number): Provider {
  const transport = createDefaultRpcTransport({ url: url as `https://${string}` });
  const timed: RpcTransport = (config) => {
    const signal =
      config.signal === undefined
        ? AbortSignal.timeout(timeout)
        : AbortSignal.any([config.signal, AbortSignal.timeout(timeout)]);
    return transport({ ...config, signal });
  };
  return { name, rpc: createSolanaRpcFromTransport(timed) as IndexerRpc };
}
