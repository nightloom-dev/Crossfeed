/**
 * The indexer's commands (ADR 0017, "Operation"):
 *
 * - `indexer` (or `indexer run`) follows the program and serves the API until it is stopped;
 * - `indexer rebuild` drops everything kept and indexes the program again from its first
 *   transaction, then stops; `run` goes on from there;
 * - `indexer rederive` writes every account's derived data again from the events kept,
 *   without the chain.
 *
 * The configuration is the JSON file `INDEXER_CONFIG` names, `indexer.json` by default; the
 * RPC addresses come from the environment, or from the file it names (`config.ts`).
 * Everything the commands touch outside the process comes through {@link Io}, so tests run
 * them against a fake chain. Stopping is safe at any moment: every write is whole or absent,
 * and the next start goes on from what is kept.
 */
import type { Operational } from "./api.js";
import { Chain } from "./chain.js";
import {
  type Config,
  ConfigError,
  eventAuthorityOf,
  parseConfig,
  readRpcUrls,
  withSecretFiles,
} from "./config.js";
import type { GlobalMetrics } from "./globals.js";
import { Indexer, type TickReport } from "./indexer.js";
import { jsonLog, type Log } from "./log.js";
import { IndexerMetrics } from "./metrics.js";
import { rederiveAll, upgrade } from "./rederive.js";
import { type Provider, provider, RpcPool } from "./rpc.js";
import { serve } from "./server.js";
import { SchemaMismatch, Store } from "./store.js";
import { describe } from "./transaction.js";

/** What the commands use of the world outside the process. */
export interface Io {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readFile: (path: string) => Promise<string>;
  /** Where log lines go. */
  readonly write: (line: string) => void;
  readonly now: () => number;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Aborts when the indexer is asked to stop. */
  readonly stop: AbortSignal;
  /** The RPC providers at `urls`: real ones unless a test gives its own. */
  readonly providers?: (urls: readonly string[], timeout: number) => Provider[];
  /** Told the address the API listens on, once it does. */
  readonly listening?: (address: { readonly host: string; readonly port: number }) => void;
}

/** How the process ends. */
export const EXIT = { ok: 0, failed: 1, config: 2 } as const;

const COMMANDS = ["run", "rebuild", "rederive"] as const;
type Command = (typeof COMMANDS)[number];

/** Runs the command in `argv` and resolves with the process's exit code. */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  const [command = "run", ...extra] = argv;
  if (extra.length > 0 || !isCommand(command)) {
    bare(io, "usage: indexer [run | rebuild | rederive]");
    return EXIT.config;
  }
  let setup: Setup;
  try {
    setup = await prepare(command, io);
  } catch (error) {
    // Nothing secret is quoted: the RPC addresses' errors never repeat them (`config.ts`).
    bare(io, "the indexer did not start", describe(error));
    return error instanceof ConfigError || error instanceof SchemaMismatch
      ? EXIT.config
      : EXIT.failed;
  }
  try {
    switch (command) {
      case "run":
        return await run(setup, io);
      case "rebuild":
        return await rebuild(setup, io);
      case "rederive":
        return rederiveCommand(setup);
    }
  } catch (error) {
    setup.log.error(`${command} failed`, { error: describe(error) });
    return EXIT.failed;
  } finally {
    setup.store.close();
  }
}

function isCommand(command: string): command is Command {
  return (COMMANDS as readonly string[]).includes(command);
}

/** What every command starts from. */
interface Setup {
  readonly config: Config;
  readonly log: Log;
  readonly store: Store;
  /** The RPC addresses; none for `rederive`, which reads no chain. */
  readonly urls: readonly string[];
}

async function prepare(command: Command, io: Io): Promise<Setup> {
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  const path = io.env["INDEXER_CONFIG"]?.trim() || "indexer.json";
  const config = parseConfig(parseJson(await readText(io, path, "the configuration"), path));
  const urls =
    command === "rederive"
      ? []
      : readRpcUrls(
          await withSecretFiles(io.env, (file) => readText(io, file, "the file of RPC addresses")),
        );
  const log = jsonLog(urls, io.write, () => new Date(io.now()));
  // A rebuild drops what the file holds first, whatever version of the indexer wrote it.
  const store = new Store(config.database, { fresh: command === "rebuild" });
  return { config, log, store, urls };
}

/** The indexer of `setup`, on real providers unless the test gives its own. */
async function indexerOf(setup: Setup, io: Io, metrics: IndexerMetrics): Promise<Indexer> {
  const { config, log, store, urls } = setup;
  const providers = (io.providers ?? realProviders)(urls, config.rpcTimeout);
  for (const { name } of providers) {
    metrics.rpcErrors.set(name, 0);
  }
  const pool = new RpcPool(providers, {
    sleep: (ms) => io.sleep(ms, io.stop),
    onError: (name, error) => {
      metrics.rpcError(name);
      log.warn("an RPC request failed", { provider: name, error: describe(error) });
    },
  });
  return new Indexer({
    store,
    chain: new Chain(pool, config.programAddress),
    authority: await eventAuthorityOf(config.programAddress),
    pageSize: config.limits.pageSize,
    fetchAtOnce: config.limits.fetchAtOnce,
    log,
    metrics,
  });
}

const realProviders = (urls: readonly string[], timeout: number): Provider[] =>
  urls.map((url, i) => provider(`rpc${i + 1}`, url, timeout));

/** Follows the program and serves the API until `io.stop` aborts. */
async function run(setup: Setup, io: Io): Promise<number> {
  const { config, log, store } = setup;
  const metrics = new IndexerMetrics();
  const indexer = await indexerOf(setup, io, metrics);
  if (upgrade(store)) {
    log.info("the derived data was written by other rules: derived again from the events kept");
  }
  const started = io.now();
  let last: TickReport | null = null;
  const ops: Operational = {
    health: () => {
      const since = metrics.lastTick ?? started;
      const ok = io.now() - since <= config.staleAfter;
      const counts = store.counts();
      return {
        ok,
        ...(ok ? {} : { reason: "no tick ended well for longer than staleAfter" }),
        lastTick: metrics.lastTick === null ? null : new Date(metrics.lastTick).toISOString(),
        finalizedSlot: metrics.finalizedSlot?.toString() ?? null,
        unsettled: counts.unsettled,
        quarantined: counts.transactions.quarantined,
        missing: last?.missing ?? 0,
      };
    },
    metrics: () => metrics.render(store, globalsOf(store)),
  };
  const server = await serve(store, ops, config.http);
  const listening = server.address();
  const port = typeof listening === "object" && listening !== null ? listening.port : 0;
  io.listening?.({ host: config.http.host, port });
  log.info("the indexer started", {
    program: config.programAddress,
    database: config.database,
    http: `${config.http.host}:${port}`,
  });
  try {
    while (!io.stop.aborted) {
      last = (await tickOnce(indexer, metrics, log, io.now)) ?? last;
      await io.sleep(config.poll, io.stop);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  log.info("the indexer stopped");
  return EXIT.ok;
}

/** One tick, its result counted and logged; `null` if it failed. */
async function tickOnce(
  indexer: Indexer,
  metrics: IndexerMetrics,
  log: Log,
  now: () => number,
): Promise<TickReport | null> {
  try {
    const report = await indexer.tick();
    metrics.ticks.ok += 1;
    metrics.lastTick = now();
    if (report.fetched + report.finalized + report.dropped > 0) {
      log.info("a tick", { ...report });
    }
    if (report.missing > 0) {
      log.warn("nodes listed transactions they did not return: asked again next tick", {
        missing: report.missing,
      });
    }
    return report;
  } catch (error) {
    metrics.ticks.failed += 1;
    log.error("a tick failed: the next one goes on from what is kept", {
      error: describe(error),
    });
    return null;
  }
}

/** Indexes the program from its first transaction into an emptied store. */
async function rebuild(setup: Setup, io: Io): Promise<number> {
  const { log, store } = setup;
  // The backfill is one tick, and the API is not served meanwhile.
  const indexer = await indexerOf(setup, io, new IndexerMetrics());
  log.info("rebuilding from the program's first transaction");
  const report = await indexer.tick();
  upgrade(store);
  log.info("rebuilt", { ...report });
  if (report.missing > 0) {
    log.warn("nodes listed transactions they did not return: `run` asks for them again", {
      missing: report.missing,
    });
  }
  return EXIT.ok;
}

function rederiveCommand(setup: Setup): number {
  const accounts = rederiveAll(setup.store);
  setup.log.info("derived again from the events kept", { accounts });
  return EXIT.ok;
}

function globalsOf(store: Store): GlobalMetrics | null {
  const body = store.globals("confirmed");
  return body === undefined ? null : (JSON.parse(body) as GlobalMetrics);
}

async function readText(io: Io, path: string, what: string): Promise<string> {
  try {
    return await io.readFile(path);
  } catch (error) {
    throw new ConfigError(`${what} was not read from ${path}${unread(error)}`);
  }
}

/** Why a file was not read, by the system's code for it: never what the file holds. */
function unread(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  switch (code) {
    case "ENOENT":
      return ": there is no such file";
    case "EACCES":
    case "EPERM":
      // In the image, the indexer's user is uid 1000 (README.md, "Container").
      return ": the indexer's user may not read it";
    case "EISDIR":
      return ": it is a directory";
    default:
      return typeof code === "string" ? ` (${code})` : "";
  }
}

function parseJson(text: string, path: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ConfigError(`${path} is not JSON`);
  }
}

/** A log line before the log exists: it knows no secrets, so it is given none. */
function bare(io: Io, message: string, error?: string): void {
  io.write(
    JSON.stringify({
      time: new Date(io.now()).toISOString(),
      level: "error",
      message,
      ...(error === undefined ? {} : { error }),
    }),
  );
}
