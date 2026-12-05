/**
 * The indexer's configuration (ADR 0017, "Operation"): a JSON file, checked against its
 * schema at start, and its one secret, the RPC addresses, from the environment or from the
 * file it names, as a secret manager mounts it. There is no key: the indexer never signs.
 * Unknown keys, values out of range and a missing secret stop it with the reason.
 */
import { BALLAST_PROGRAM_ADDRESS } from "@ballast/sdk";
import { type Address, getProgramDerivedAddress, isAddress } from "@solana/kit";

export interface Config {
  /** The program whose events are indexed. */
  readonly programAddress: Address;
  /** The SQLite file. */
  readonly database: string;
  /** How long a tick waits after the last, in milliseconds. */
  readonly poll: number;
  readonly limits: {
    /** Signatures one listing asks for: nodes allow 1,000 at most. */
    readonly pageSize: number;
    /** Transactions fetched at once. */
    readonly fetchAtOnce: number;
  };
  /** `/health` fails when no tick ended well for this long, in milliseconds. */
  readonly staleAfter: number;
  readonly http: {
    readonly host: string;
    readonly port: number;
    /** The `Access-Control-Allow-Origin` of the API's answers; `null` sends none. */
    readonly allowOrigin: string | null;
  };
  /** How long one request to an RPC provider may take, in milliseconds. */
  readonly rpcTimeout: number;
}

/** A configuration the indexer refuses to start with, and why. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const SECOND = 1_000;
const KEYS = [
  "programAddress",
  "database",
  "poll",
  "limits",
  "staleAfter",
  "http",
  "rpcTimeout",
] as const;

/** The configuration in `json`, a parsed file. Every key has a default; an unknown one is an error. */
export function parseConfig(json: unknown): Config {
  const root = record(json, "the configuration");
  known(root, "the configuration", KEYS);
  const limits = group(root, "limits", ["pageSize", "fetchAtOnce"]);
  const http = group(root, "http", ["host", "port", "allowOrigin"]);
  const poll = seconds(root, "poll", { default: 10, min: 1, max: 300 });
  const origin = field(http, "allowOrigin");
  if (origin !== undefined && origin !== null && (typeof origin !== "string" || origin === "")) {
    throw new ConfigError('http.allowOrigin must be an origin, "*" or null');
  }
  return {
    programAddress: addressOf(root, "programAddress", BALLAST_PROGRAM_ADDRESS),
    database: text(root, "database", "data/indexer.sqlite"),
    poll,
    limits: {
      pageSize: integer(limits, "limits.pageSize", { default: 1_000, min: 1, max: 1_000 }),
      fetchAtOnce: integer(limits, "limits.fetchAtOnce", { default: 4, min: 1, max: 32 }),
    },
    // Several ticks may fail in a row before the indexer is called stale.
    staleAfter: seconds(root, "staleAfter", {
      default: 300,
      min: (poll * 3) / SECOND,
      max: 86_400,
    }),
    http: {
      host: text(http, "http.host", "127.0.0.1"),
      port: integer(http, "http.port", { default: 8_080, min: 0, max: 65_535 }),
      allowOrigin: origin === undefined ? "*" : origin,
    },
    rpcTimeout: seconds(root, "rpcTimeout", { default: 10, min: 1, max: 60 }),
  };
}

/** The program's event authority: its address of `"__event_authority"` (ADR 0005). */
export async function eventAuthorityOf(program: Address): Promise<Address> {
  const [address] = await getProgramDerivedAddress({
    programAddress: program,
    seeds: ["__event_authority"],
  });
  return address;
}

/**
 * The RPC addresses in `env`: `INDEXER_RPC_URLS`, separated by commas or lines, in order of
 * preference. {@link withSecretFiles} first takes them from a file.
 */
export function readRpcUrls(env: Readonly<Record<string, string | undefined>>): string[] {
  const urls = (field(env, "INDEXER_RPC_URLS") ?? "")
    .split(/[,\n]/)
    .map((url) => url.trim())
    .filter((url) => url.length > 0);
  if (urls.length === 0) {
    throw new ConfigError(
      "INDEXER_RPC_URLS is not set: one RPC address or more, comma-separated, or INDEXER_RPC_URLS_FILE, a file that holds them",
    );
  }
  for (const [i, url] of urls.entries()) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      // The address itself may hold a key: it is not repeated.
      throw new ConfigError(`INDEXER_RPC_URLS: provider ${i + 1} is not a URL`);
    }
    if (parsed.protocol !== "https:" && !isLocal(parsed.hostname)) {
      throw new ConfigError(`INDEXER_RPC_URLS: provider ${i + 1} must be an https address`);
    }
  }
  return urls;
}

/**
 * `env` with `INDEXER_RPC_URLS` read from the file `INDEXER_RPC_URLS_FILE` names, when that
 * is set: secret managers give secrets as files. One of the two variables, not both.
 */
export async function withSecretFiles(
  env: Readonly<Record<string, string | undefined>>,
  read: (path: string) => Promise<string>,
): Promise<Readonly<Record<string, string | undefined>>> {
  const path = field(env, "INDEXER_RPC_URLS_FILE")?.trim() ?? "";
  if (path.length === 0) {
    return env;
  }
  if ((field(env, "INDEXER_RPC_URLS")?.trim() ?? "").length > 0) {
    throw new ConfigError("INDEXER_RPC_URLS and INDEXER_RPC_URLS_FILE are both set: set one");
  }
  const urls = await read(path);
  if (urls.trim().length === 0) {
    throw new ConfigError(`INDEXER_RPC_URLS_FILE: ${path} holds no RPC address`);
  }
  return { ...env, INDEXER_RPC_URLS: urls };
}

function isLocal(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function field<T>(value: Readonly<Record<string, T>>, key: string): T | undefined {
  return value[key];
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

function group(root: Record<string, unknown>, key: string, keys: readonly string[]) {
  const value = field(root, key);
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
  const found = field(value, keyOf(path)) ?? range.default;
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
  const found = field(value, keyOf(path)) ?? fallback;
  if (typeof found !== "string" || found.length === 0) {
    throw new ConfigError(`${path} must be a non-empty string`);
  }
  return found;
}

function addressOf(value: Record<string, unknown>, path: string, fallback: Address): Address {
  const found = field(value, keyOf(path)) ?? fallback;
  if (typeof found !== "string" || !isAddress(found)) {
    throw new ConfigError(`${path} must be a base58 address`);
  }
  return found;
}

/** The last part of a dotted path: the key in its object. */
function keyOf(path: string): string {
  return path.slice(path.lastIndexOf(".") + 1);
}
