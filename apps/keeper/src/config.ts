/**
 * The keeper's configuration (ADR 0012, "Reliability and operation"): a JSON file, checked
 * against its schema at start, and the secrets, which come from the environment or from the
 * files it names.
 * Unknown keys, values out of range and a missing secret stop the keeper with the reason.
 *
 * The limits keep the keeper within what the threat model assumes of it (AS-9): every
 * account checked at least once a minute, and a withdrawal's record checked several times
 * within its payout window of 150 slots.
 */
import {
  BALLAST_PROGRAM_ADDRESS,
  JLP_MARKET_ADDRESS,
  JLP_RESERVE_ADDRESS,
  MAX_PRIORITY_PRICE,
  USDC_RESERVE_ADDRESS,
} from "@ballast/sdk";
import { type Address, isAddress } from "@solana/kit";
import { WATCHED_PROGRAMS } from "./watch.js";

/** The watch's own names for the programs it reads whatever the configuration says. */
const WATCHED_NAMES = ["ballast", ...Object.keys(WATCHED_PROGRAMS)];

/** The configuration, its durations in milliseconds. */
export interface Config {
  /** The program whose accounts the keeper serves. */
  readonly programAddress: Address;
  /**
   * The shared address lookup table every remedy is sent with, which `keeper table` made;
   * `null` until it exists. The keeper does not run without one.
   */
  readonly lookupTable: Address | null;
  /** What `keeper table` puts in the table, beyond the programs and Phoenix's globals. */
  readonly table: {
    /** The klend market the accounts lend in. */
    readonly market: Address;
    /** Its reserves the accounts pin. */
    readonly reserves: readonly Address[];
    /** Phoenix markets the accounts trade, by order book. */
    readonly markets: readonly Address[];
  };
  readonly intervals: {
    /** How often every account is checked. */
    readonly check: number;
    /** How soon an account is checked again after a failure that may pass. */
    readonly due: number;
    /** How often an account with a withdrawal's record is checked for its payout. */
    readonly pending: number;
    /** How often the program's accounts are listed again, to find new ones. */
    readonly discover: number;
    /** How often a transaction is sent again while it waits for confirmation. */
    readonly resend: number;
    /** How long the loop sleeps between two looks at what is due. */
    readonly tick: number;
  };
  readonly limits: {
    /** The most transactions waiting for confirmation at once. */
    readonly maxInFlight: number;
    /** The most simulations at once. */
    readonly maxProbes: number;
    /** The most priority fee offered, in micro-lamports per compute unit. */
    readonly maxPriorityPrice: bigint;
    /** The most token accounts the keeper creates for one account in a day (review A-4). */
    readonly rentBudget: number;
  };
  readonly alerts: {
    /** An account out of band for longer than this is an alert. */
    readonly dueAfter: number;
    /** A remedy waiting on a pending withdrawal for longer than this is told to the owner. */
    readonly pendingAfter: number;
    /** Below this many lamports the keeper's key is an alert, and `/health` fails. */
    readonly minBalance: bigint;
  };
  /** What the watch reads (`src/watch.ts`). */
  readonly watch: {
    /** How often the programs' deployments and the multisig are read. */
    readonly every: number;
    /** Programs watched beside Ballast's, those it calls and Lighthouse, by a name for the log. */
    readonly programs: Readonly<Record<string, Address>>;
    /** The multisig that holds the program's upgrade authority (ADR 0014); none until it exists. */
    readonly multisig: Address | null;
  };
  /** The canary this keeper probes (`src/canary.ts`; ADR 0015). */
  readonly canary: {
    /** The team's account whose owner's operations are simulated; none: not probed here. */
    readonly account: Address | null;
    /**
     * How often a round of probes runs: ten minutes at most, so that the thirty minutes
     * `CanaryNotProbed` looks back over hold three rounds (`src/rules.ts`).
     */
    readonly every: number;
    /**
     * What each probe deposits, borrows or withdraws, in base units of the token it moves: a
     * thousand at least, so that the receipts it withdraws are never none.
     */
    readonly amount: bigint;
  };
  /** Where the endpoints listen; port 0 takes any free one. */
  readonly http: { readonly host: string; readonly port: number };
  /** How long one request to an RPC provider may take. */
  readonly rpcTimeout: number;
}

/** What the environment holds: never written to a file or the log. */
export interface Secrets {
  /** RPC providers' addresses, in order of preference; their API keys are in them. */
  readonly rpcUrls: readonly string[];
  /** The path of the keeper's keypair file. */
  readonly keypairPath: string;
}

/** A configuration the keeper refuses to start with, and why. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const SECOND = 1_000;

/**
 * The configuration in `json`, a parsed file. Every key has a default; a key the schema does
 * not know is an error, so a misspelt one never silently does nothing.
 */
export function parseConfig(json: unknown): Config {
  const root = record(json, "the configuration");
  known(root, "the configuration", [
    "programAddress",
    "lookupTable",
    "table",
    "intervals",
    "limits",
    "alerts",
    "watch",
    "canary",
    "http",
    "rpcTimeout",
  ]);
  const intervals = group(root, "intervals", [
    "check",
    "due",
    "pending",
    "discover",
    "resend",
    "tick",
  ]);
  const limits = group(root, "limits", [
    "maxInFlight",
    "maxProbes",
    "maxPriorityPrice",
    "rentBudget",
  ]);
  const alerts = group(root, "alerts", ["dueAfter", "pendingAfter", "minBalance"]);
  const watch = group(root, "watch", ["every", "programs", "multisig"]);
  const canary = group(root, "canary", ["account", "every", "amount"]);
  const http = group(root, "http", ["host", "port"]);
  const table = group(root, "table", ["market", "reserves", "markets"]);

  // AS-9: every account at least once a minute.
  const check = seconds(intervals, "intervals.check", { default: 30, min: 5, max: 60 });
  const programAddress = addressOf(root, "programAddress", BALLAST_PROGRAM_ADDRESS);
  const config: Config = {
    programAddress,
    lookupTable: optionalAddress(root, "lookupTable"),
    table: {
      market: addressOf(table, "table.market", JLP_MARKET_ADDRESS),
      reserves: addresses(table, "table.reserves", 8, [JLP_RESERVE_ADDRESS, USDC_RESERVE_ADDRESS]),
      markets: addresses(table, "table.markets", 8, []),
    },
    intervals: {
      check,
      due: seconds(intervals, "intervals.due", { default: 5, min: 1, max: check / SECOND }),
      // At least three checks within the payout window of 150 slots, about a minute.
      pending: seconds(intervals, "intervals.pending", { default: 5, min: 1, max: 20 }),
      discover: seconds(intervals, "intervals.discover", { default: 300, min: 30, max: 3_600 }),
      resend: seconds(intervals, "intervals.resend", { default: 2, min: 1, max: 10 }),
      tick: seconds(intervals, "intervals.tick", { default: 1, min: 0.1, max: 5 }),
    },
    limits: {
      maxInFlight: integer(limits, "limits.maxInFlight", { default: 8, min: 1, max: 64 }),
      maxProbes: integer(limits, "limits.maxProbes", { default: 8, min: 1, max: 64 }),
      maxPriorityPrice: BigInt(
        integer(limits, "limits.maxPriorityPrice", {
          default: Number(MAX_PRIORITY_PRICE),
          min: 0,
          max: 1_000_000,
        }),
      ),
      rentBudget: integer(limits, "limits.rentBudget", { default: 2, min: 0, max: 10 }),
    },
    alerts: {
      dueAfter: seconds(alerts, "alerts.dueAfter", { default: 120, min: 10, max: 3_600 }),
      pendingAfter: seconds(alerts, "alerts.pendingAfter", {
        default: 600,
        min: 60,
        max: 86_400,
      }),
      minBalance: BigInt(
        integer(alerts, "alerts.minBalance", {
          default: 50_000_000,
          min: 0,
          max: Number.MAX_SAFE_INTEGER,
        }),
      ),
    },
    watch: {
      every: seconds(watch, "watch.every", { default: 60, min: 10, max: 3_600 }),
      programs: namedAddresses(watch, "watch.programs", 16, {
        names: WATCHED_NAMES,
        addresses: [programAddress, ...Object.values(WATCHED_PROGRAMS)],
      }),
      multisig: optionalAddress(watch, "watch.multisig"),
    },
    canary: {
      account: optionalAddress(canary, "canary.account"),
      every: seconds(canary, "canary.every", { default: 300, min: 60, max: 600 }),
      // One whole token of six decimals, JLP's and USDC's: a dollar or a few.
      amount: BigInt(
        integer(canary, "canary.amount", { default: 1_000_000, min: 1_000, max: 1_000_000_000 }),
      ),
    },
    http: {
      host: text(http, "http.host", "127.0.0.1"),
      port: integer(http, "http.port", { default: 9464, min: 0, max: 65_535 }),
    },
    rpcTimeout: seconds(root, "rpcTimeout", { default: 10, min: 1, max: 60 }),
  };
  return config;
}

/**
 * The secrets in `env`: `KEEPER_RPC_URLS`, separated by commas or lines, and `KEEPER_KEYPAIR`.
 * {@link withSecretFiles} first takes the addresses from a file, where a secret manager puts them.
 */
export function readSecrets(env: Readonly<Record<string, string | undefined>>): Secrets {
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  const urls = (env["KEEPER_RPC_URLS"] ?? "")
    .split(/[,\n]/)
    .map((url) => url.trim())
    .filter((url) => url.length > 0);
  if (urls.length === 0) {
    throw new ConfigError(
      "KEEPER_RPC_URLS is not set: one RPC address or more, comma-separated, or KEEPER_RPC_URLS_FILE, a file that holds them",
    );
  }
  for (const [i, url] of urls.entries()) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      // The address itself may hold a key: it is not repeated.
      throw new ConfigError(`KEEPER_RPC_URLS: provider ${i + 1} is not a URL`);
    }
    if (parsed.protocol !== "https:" && !isLocal(parsed.hostname)) {
      throw new ConfigError(`KEEPER_RPC_URLS: provider ${i + 1} must be an https address`);
    }
  }
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  const keypairPath = env["KEEPER_KEYPAIR"]?.trim() ?? "";
  if (keypairPath.length === 0) {
    throw new ConfigError("KEEPER_KEYPAIR is not set: the path of the keeper's keypair file");
  }
  return { rpcUrls: urls, keypairPath };
}

/**
 * `env` with `KEEPER_RPC_URLS` read from the file `KEEPER_RPC_URLS_FILE` names, when that is
 * set. Secret managers give secrets as files: Docker's and Kubernetes' secrets, and the drivers
 * that mount a cloud store's. The keypair is a file already (`KEEPER_KEYPAIR`). One of the two
 * variables, not both; `read` reads a file, and refuses one it cannot read.
 */
export async function withSecretFiles(
  env: Readonly<Record<string, string | undefined>>,
  read: (path: string) => Promise<string>,
): Promise<Readonly<Record<string, string | undefined>>> {
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  const path = env["KEEPER_RPC_URLS_FILE"]?.trim() ?? "";
  if (path.length === 0) {
    return env;
  }
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  if ((env["KEEPER_RPC_URLS"]?.trim() ?? "").length > 0) {
    throw new ConfigError("KEEPER_RPC_URLS and KEEPER_RPC_URLS_FILE are both set: set one");
  }
  const urls = await read(path);
  if (urls.trim().length === 0) {
    throw new ConfigError(`KEEPER_RPC_URLS_FILE: ${path} holds no RPC address`);
  }
  return { ...env, KEEPER_RPC_URLS: urls };
}

function isLocal(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

function known(value: Record<string, unknown>, what: string, keys: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      throw new ConfigError(`${what} has an unknown key "${key}"; known: ${keys.join(", ")}`);
    }
  }
}

/** The object at `root[key]`, `{}` if absent, with only `keys` in it. */
function group(
  root: Record<string, unknown>,
  key: string,
  keys: readonly string[],
): Record<string, unknown> {
  const value = root[key];
  if (value === undefined) {
    return {};
  }
  const found = record(value, key);
  known(found, key, keys);
  return found;
}

interface Range {
  readonly default: number;
  readonly min: number;
  readonly max: number;
}

function numberOf(value: Record<string, unknown>, path: string, range: Range): number {
  const found = value[keyOf(path)] ?? range.default;
  if (typeof found !== "number" || !Number.isFinite(found)) {
    throw new ConfigError(`${path} must be a number`);
  }
  if (found < range.min || found > range.max) {
    throw new ConfigError(`${path} must be within [${range.min}, ${range.max}], got ${found}`);
  }
  return found;
}

function integer(value: Record<string, unknown>, path: string, range: Range): number {
  const found = numberOf(value, path, range);
  if (!Number.isInteger(found)) {
    throw new ConfigError(`${path} must be a whole number, got ${found}`);
  }
  return found;
}

/** A duration given in seconds, in milliseconds. */
function seconds(value: Record<string, unknown>, path: string, range: Range): number {
  return Math.round(numberOf(value, path, range) * SECOND);
}

function text(value: Record<string, unknown>, path: string, fallback: string): string {
  const found = value[keyOf(path)] ?? fallback;
  if (typeof found !== "string" || found.length === 0) {
    throw new ConfigError(`${path} must be a non-empty string`);
  }
  return found;
}

function addressOf(value: Record<string, unknown>, path: string, fallback: Address): Address {
  const found = value[keyOf(path)] ?? fallback;
  if (typeof found !== "string" || !isAddress(found)) {
    throw new ConfigError(`${path} must be a base58 address`);
  }
  return found;
}

function optionalAddress(value: Record<string, unknown>, path: string): Address | null {
  const found = value[keyOf(path)] ?? null;
  if (found === null) {
    return null;
  }
  if (typeof found !== "string" || !isAddress(found)) {
    throw new ConfigError(`${path} must be a base58 address`);
  }
  return found;
}

function addresses(
  value: Record<string, unknown>,
  path: string,
  most: number,
  fallback: readonly Address[],
): Address[] {
  const found = value[keyOf(path)] ?? fallback;
  if (!Array.isArray(found) || found.length > most) {
    throw new ConfigError(`${path} must be a list of at most ${most} addresses`);
  }
  return found.map((item, i) => {
    if (typeof item !== "string" || !isAddress(item)) {
      throw new ConfigError(`${path}[${i}] must be a base58 address`);
    }
    return item;
  });
}

/**
 * An object from names to addresses, each named once. A name is a metric's label and a log's
 * field: a letter, then letters and digits, 32 at most. None of `taken`'s names or addresses.
 */
function namedAddresses(
  value: Record<string, unknown>,
  path: string,
  most: number,
  taken: { readonly names: readonly string[]; readonly addresses: readonly Address[] },
): Record<string, Address> {
  const entries = Object.entries(record(value[keyOf(path)] ?? {}, path));
  if (entries.length > most) {
    throw new ConfigError(`${path} must name at most ${most} addresses`);
  }
  const named: Record<string, Address> = {};
  for (const [name, found] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(name)) {
      throw new ConfigError(
        `${path}: the name "${name}" must be a letter, then letters or digits, 32 at most`,
      );
    }
    if (taken.names.includes(name)) {
      throw new ConfigError(`${path}.${name}: the watch reads it already`);
    }
    if (typeof found !== "string" || !isAddress(found)) {
      throw new ConfigError(`${path}.${name} must be a base58 address`);
    }
    if (taken.addresses.includes(found) || Object.values(named).includes(found)) {
      throw new ConfigError(`${path}.${name}: the watch reads ${found} already`);
    }
    named[name] = found;
  }
  return named;
}

/** The last part of a dotted path: the key in its object. */
function keyOf(path: string): string {
  return path.slice(path.lastIndexOf(".") + 1);
}
