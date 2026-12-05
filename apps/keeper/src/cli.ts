/**
 * The keeper's commands (ADR 0012, "Reliability and operation"):
 *
 * - `keeper` (or `keeper run`) follows the program's accounts until it is stopped;
 * - `keeper table` makes the shared lookup table, and says its address for the configuration.
 *
 * The configuration is the JSON file `KEEPER_CONFIG` names, `keeper.json` by default; the
 * secrets come from the environment, or from the files it names (`config.ts`). Everything the commands touch outside
 * the process comes through {@link Io}, so tests run them against a fake chain.
 */
import { decodeKaminoReserve } from "@ballast/sdk";
import { Canary } from "./canary.js";
import { Chain } from "./chain.js";
import {
  type Config,
  ConfigError,
  parseConfig,
  readSecrets,
  type Secrets,
  withSecretFiles,
} from "./config.js";
import { Executor, type Signer, signerFromBytes } from "./executor.js";
import { Keeper } from "./keeper.js";
import { jsonLog, type Log } from "./log.js";
import { type KeeperMetrics, keeperMetrics } from "./metrics.js";
import { describe } from "./probe.js";
import { type Provider, provider, RpcPool } from "./rpc.js";
import { serve } from "./server.js";
import { lookupTableAddress, sharedAddresses, tableTransactions } from "./table.js";
import { Watch } from "./watch.js";

/** What the commands use of the world outside the process. */
export interface Io {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readFile: (path: string) => Promise<string>;
  /** Where log lines go. */
  readonly write: (line: string) => void;
  readonly now: () => number;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Aborts when the keeper is asked to stop. */
  readonly stop: AbortSignal;
  /** The RPC providers at `urls`: real ones unless a test gives its own. */
  readonly providers?: (urls: readonly string[], timeout: number) => Provider[];
  /** Told the address the endpoints listen on, once they do. */
  readonly listening?: (address: { readonly host: string; readonly port: number }) => void;
}

/** How the process ends. */
export const EXIT = { ok: 0, failed: 1, config: 2 } as const;

/** How long a stopping keeper waits for the transactions it sent. */
const SETTLE_FOR = 30_000;

/** Runs the command in `argv` and resolves with the process's exit code. */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  const [command = "run", ...extra] = argv;
  if (extra.length > 0 || (command !== "run" && command !== "table")) {
    bare(io, "usage: keeper [run | table]");
    return EXIT.config;
  }
  let setup: Setup;
  try {
    setup = await prepare(io);
  } catch (error) {
    // Nothing secret is quoted: the secrets' errors never repeat them (`config.ts`).
    bare(io, "the keeper did not start", describe(error));
    return error instanceof ConfigError ? EXIT.config : EXIT.failed;
  }
  try {
    return command === "table" ? await makeTable(setup, io) : await run(setup, io);
  } catch (error) {
    setup.log.error(`${command} failed`, { error: describe(error) });
    return error instanceof ConfigError ? EXIT.config : EXIT.failed;
  }
}

/** What both commands start from. */
interface Setup {
  readonly config: Config;
  readonly secrets: Secrets;
  readonly log: Log;
  readonly signer: Signer;
  readonly chain: Chain;
  readonly metrics: KeeperMetrics;
}

async function prepare(io: Io): Promise<Setup> {
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  const path = io.env["KEEPER_CONFIG"]?.trim() || "keeper.json";
  const config = parseConfig(parseJson(await readText(io, path, "the configuration"), path));
  const secrets = readSecrets(
    await withSecretFiles(io.env, (file) => readText(io, file, "the file of RPC addresses")),
  );
  const log = jsonLog(secrets.rpcUrls, io.write, () => new Date(io.now()));
  const signer = await signerFromBytes(
    keypairBytes(await readText(io, secrets.keypairPath, "the keypair")),
  ).catch(() => {
    throw new ConfigError("the keypair file holds no key pair: its two halves do not match");
  });
  const providers = (io.providers ?? realProviders)(secrets.rpcUrls, config.rpcTimeout);
  const metrics = keeperMetrics(providers.map(({ name }) => name));
  const pool = new RpcPool(providers, {
    now: io.now,
    onError: (name, error) => {
      metrics.rpcErrors.inc({ provider: name });
      log.warn("an RPC request failed", { provider: name, error: describe(error) });
    },
  });
  return {
    config,
    secrets,
    log,
    signer,
    chain: new Chain(pool, config.programAddress),
    metrics,
  };
}

const realProviders = (urls: readonly string[], timeout: number): Provider[] =>
  urls.map((url, i) => provider(`rpc${i + 1}`, url, timeout));

/** Follows the program's accounts until `io.stop` aborts. */
async function run(setup: Setup, io: Io): Promise<number> {
  const { config, log, signer, chain, metrics } = setup;
  if (config.lookupTable === null) {
    throw new ConfigError(
      "lookupTable is not set: make the table with `keeper table`, and put its address in the configuration",
    );
  }
  const executor = new Executor({
    chain,
    signer,
    // The keeper reads the table again when it lists the accounts.
    lookupTables: () => keeper.lookupTables,
    maxPriorityPrice: config.limits.maxPriorityPrice,
    resendEvery: config.intervals.resend,
    sleep: (ms) => io.sleep(ms),
  });
  const keeper = new Keeper({ chain, executor, signer, config, metrics, log, now: io.now });
  const watch = new Watch({ chain, config, metrics, log, now: io.now });
  const canary =
    config.canary.account === null
      ? null
      : new Canary({ chain, config, metrics, log, now: io.now });
  const server = await serve(
    {
      health: () => keeper.health(),
      status: (account) => keeper.status(account),
      metrics: () => metrics.registry.render(),
    },
    config.http.host,
    config.http.port,
  );
  const listening = server.address();
  const port = typeof listening === "object" && listening !== null ? listening.port : 0;
  io.listening?.({ host: config.http.host, port });
  log.info("the keeper started", {
    key: signer.address,
    program: config.programAddress,
    lookupTable: config.lookupTable,
    http: `${config.http.host}:${port}`,
  });
  // The watch and the canary read on loops of their own: a slow read of either never holds a
  // remedy back.
  const loop = async (name: string, tick: () => Promise<void>) => {
    while (!io.stop.aborted) {
      try {
        await tick();
      } catch (error) {
        log.error(`the ${name} failed`, { error: describe(error) });
      }
      await io.sleep(config.intervals.tick, io.stop);
    }
  };
  const watching = loop("watch", () => watch.tick());
  const probing = canary === null ? Promise.resolve() : loop("canary", () => canary.tick());
  try {
    while (!io.stop.aborted) {
      try {
        await keeper.tick();
      } catch (error) {
        log.error("a tick failed", { error: describe(error) });
      }
      await io.sleep(config.intervals.tick, io.stop);
    }
    await Promise.all([watching, probing]);
    log.info("the keeper is stopping: it waits for the transactions it sent");
    // The wait's timer goes when they settle: it would hold the process for the rest of it.
    const settled = new AbortController();
    await Promise.race([keeper.settled(), io.sleep(SETTLE_FOR, settled.signal)]);
    settled.abort();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  log.info("the keeper stopped");
  return EXIT.ok;
}

/**
 * Makes the shared lookup table: the addresses from `config.table`, in a table the keeper's
 * key creates, fills, checks and freezes. Its address goes in the configuration.
 */
async function makeTable(setup: Setup, io: Io): Promise<number> {
  const { config, log, signer, chain } = setup;
  const stored = await chain.read(config.table.reserves);
  const reserves = config.table.reserves.map((address, i) => {
    const found = stored[i];
    if (found === null || found === undefined) {
      throw new ConfigError(`table.reserves[${i}]: there is no account at ${address}`);
    }
    try {
      return { address, reserve: decodeKaminoReserve(found.data) };
    } catch {
      throw new ConfigError(`table.reserves[${i}]: ${address} is not a klend reserve`);
    }
  });
  const addresses = await sharedAddresses({
    market: config.table.market,
    reserves,
    markets: config.table.markets,
  });
  const recentSlot = await chain.slot();
  const { address: table, bump } = await lookupTableAddress(signer.address, recentSlot);
  const steps = tableTransactions({
    table,
    authority: signer.address,
    recentSlot,
    bump,
    addresses,
  });
  const executor = new Executor({
    chain,
    signer,
    lookupTables: () => ({}),
    maxPriorityPrice: config.limits.maxPriorityPrice,
    resendEvery: config.intervals.resend,
    sleep: (ms) => io.sleep(ms),
  });
  log.info("making the lookup table", { lookupTable: table, addresses: addresses.length });
  for (const [i, instructions] of steps.fill.entries()) {
    await landStep(chain, executor, signer, instructions, `step ${i + 1} of ${steps.fill.length}`);
  }
  const held = await chain.lookupTable(table);
  if (held.length !== addresses.length || held.some((at, i) => at !== addresses[i])) {
    throw new Error(`the lookup table ${table} does not hold what was put in it: not frozen`);
  }
  await landStep(chain, executor, signer, steps.freeze, "the freeze");
  log.info("the lookup table is ready: put its address in the configuration as lookupTable", {
    lookupTable: table,
    addresses: addresses.length,
  });
  return EXIT.ok;
}

/** Simulates a step of the table, sends it, and throws unless it landed. */
async function landStep(
  chain: Chain,
  executor: Executor,
  signer: Signer,
  instructions: Parameters<Executor["execute"]>[0],
  what: string,
): Promise<void> {
  const simulation = await chain.simulate({ payer: signer.address, instructions });
  if (!simulation.ok) {
    throw new Error(`${what} of the lookup table would fail: ${describe(simulation.error)}`);
  }
  const sent = await executor.execute(instructions, simulation.units);
  if (sent.status !== "confirmed") {
    const reason =
      sent.status === "failed"
        ? describe(sent.error)
        : sent.status === "unsent" || sent.status === "lost"
          ? sent.reason
          : "its blockhash expired";
    throw new Error(`${what} of the lookup table did not land: ${reason}`);
  }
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
      // In the image, the keeper's user is uid 1000 (README.md, "Container").
      return ": the keeper's user may not read it";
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

/**
 * A keypair's 64 bytes from its file, as `solana-keygen` writes it. An error never quotes
 * the file: it is the key.
 */
export function keypairBytes(text: string): Uint8Array {
  const problem = "the keypair file must hold a list of 64 numbers, as solana-keygen writes it";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigError(problem);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 64 ||
    !parsed.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  ) {
    throw new ConfigError(problem);
  }
  return new Uint8Array(parsed as number[]);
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
