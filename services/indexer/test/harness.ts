/**
 * An indexer on a fake chain and an in-memory store, with its log kept for the test to read.
 */
import { BALLAST_PROGRAM_ADDRESS, EVENT_AUTHORITY_ADDRESS } from "@ballast/sdk";
import type { Signature } from "@solana/kit";
import { Chain } from "../src/chain.js";
import { Indexer } from "../src/indexer.js";
import type { Fields, Level, Log } from "../src/log.js";
import { IndexerMetrics } from "../src/metrics.js";
import { RpcPool } from "../src/rpc.js";
import { Store } from "../src/store.js";
import { FakeChain } from "./fake.js";
import type { Step } from "./scenario.js";

export interface Line {
  readonly level: Level;
  readonly message: string;
  readonly fields: Fields;
}

export interface Harness {
  readonly chain: FakeChain;
  readonly store: Store;
  readonly metrics: IndexerMetrics;
  readonly indexer: Indexer;
  readonly lines: Line[];
  /** Lands every step on the chain; returns the signatures in order. */
  land(steps: readonly Step[]): Signature[];
}

export function harness(
  options: {
    readonly chain?: FakeChain;
    readonly store?: Store;
    readonly pageSize?: number;
    readonly fetchAtOnce?: number;
    /** More providers, tried after the chain's own. */
    readonly backups?: readonly FakeChain[];
  } = {},
): Harness {
  const chain = options.chain ?? new FakeChain();
  const store = options.store ?? new Store(":memory:");
  const metrics = new IndexerMetrics();
  const lines: Line[] = [];
  const keep =
    (level: Level) =>
    (message: string, fields: Fields = {}) =>
      lines.push({ level, message, fields });
  const log: Log = { info: keep("info"), warn: keep("warn"), error: keep("error") };
  const providers = [chain, ...(options.backups ?? [])].map((one, i) => ({
    name: `rpc${i + 1}`,
    rpc: one.rpc(),
  }));
  const pool = new RpcPool(providers, {
    sleep: async () => {},
    onError: (name) => metrics.rpcError(name),
  });
  const indexer = new Indexer({
    store,
    chain: new Chain(pool, BALLAST_PROGRAM_ADDRESS),
    authority: EVENT_AUTHORITY_ADDRESS,
    pageSize: options.pageSize ?? 1_000,
    fetchAtOnce: options.fetchAtOnce ?? 4,
    log,
    metrics,
  });
  return {
    chain,
    store,
    metrics,
    indexer,
    lines,
    land: (steps) => steps.map((step) => chain.land(step.spec, step.slot)),
  };
}
