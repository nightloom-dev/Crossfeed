/**
 * RPC providers (ADR 0012, "Reliability and operation"). Reads go to the first provider
 * that answers, in the configured order, and move to the next on an error or a timeout.
 * Sends go to all of them at once. A provider that failed several times in a row rests: it
 * is asked last until its rest ends.
 *
 * A provider is named by its place in the list ("rpc1", "rpc2"…), never by its address,
 * which holds its API key.
 */
import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  type Rpc,
  type RpcTransport,
  type SolanaRpcApi,
} from "@solana/kit";

export type SolanaRpc = Rpc<SolanaRpcApi>;

export interface Provider {
  /** "rpc1", "rpc2"…: how logs and metrics name it. */
  readonly name: string;
  readonly rpc: SolanaRpc;
}

/** Every provider failed the request; the last one's error is the cause. */
export class RpcUnavailable extends Error {
  override readonly name = "RpcUnavailable";
  constructor(cause: unknown) {
    super("no RPC provider answered", { cause });
  }
}

export interface PoolOptions {
  readonly now: () => number;
  /** Failures in a row after which a provider rests. */
  readonly failuresToRest?: number;
  /** How long a provider rests, in milliseconds. */
  readonly restFor?: number;
  /** Told of every failed request, with the provider's name. */
  readonly onError?: (provider: string, error: unknown) => void;
}

export class RpcPool {
  private readonly failures: number[];
  private readonly restingUntil: number[];

  constructor(
    readonly providers: readonly Provider[],
    private readonly options: PoolOptions,
  ) {
    if (providers.length === 0) {
      throw new RangeError("an RPC pool needs one provider or more");
    }
    this.failures = providers.map(() => 0);
    this.restingUntil = providers.map(() => 0);
  }

  /**
   * Runs `request` with one provider after another until one answers: the providers in their
   * order, those resting last. Throws {@link RpcUnavailable} if none does.
   */
  async read<T>(request: (rpc: SolanaRpc) => Promise<T>): Promise<T> {
    let last: unknown;
    for (const i of this.order()) {
      const provider = this.providers[i];
      if (provider === undefined) {
        continue;
      }
      try {
        const result = await request(provider.rpc);
        this.failures[i] = 0;
        return result;
      } catch (error) {
        last = error;
        this.failed(i, error);
      }
    }
    throw new RpcUnavailable(last);
  }

  /**
   * Runs `request` with every provider at once. Resolves with the first answer; throws
   * {@link RpcUnavailable} if all fail. A refusal of what is sent, such as a failed
   * preflight, is the transaction's and not the provider's, so it does not count toward a
   * rest.
   */
  async all<T>(request: (rpc: SolanaRpc) => Promise<T>): Promise<T> {
    try {
      return await Promise.any(
        this.providers.map(async (provider) => {
          try {
            return await request(provider.rpc);
          } catch (error) {
            this.options.onError?.(provider.name, error);
            throw error;
          }
        }),
      );
    } catch (error) {
      throw new RpcUnavailable(error instanceof AggregateError ? error.errors.at(-1) : error);
    }
  }

  /** The names of the providers resting now. */
  resting(): string[] {
    const now = this.options.now();
    return this.providers.filter((_, i) => (this.restingUntil[i] ?? 0) > now).map((p) => p.name);
  }

  private order(): number[] {
    const now = this.options.now();
    const indexes = this.providers.map((_, i) => i);
    const awake = indexes.filter((i) => (this.restingUntil[i] ?? 0) <= now);
    const resting = indexes.filter((i) => (this.restingUntil[i] ?? 0) > now);
    return [...awake, ...resting];
  }

  private failed(i: number, error: unknown): void {
    const name = this.providers[i]?.name ?? `rpc${i + 1}`;
    this.options.onError?.(name, error);
    const failures = (this.failures[i] ?? 0) + 1;
    this.failures[i] = failures;
    if (failures >= (this.options.failuresToRest ?? 3)) {
      this.restingUntil[i] = this.options.now() + (this.options.restFor ?? 30_000);
      this.failures[i] = 0;
    }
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
  return { name, rpc: createSolanaRpcFromTransport(timed) };
}
