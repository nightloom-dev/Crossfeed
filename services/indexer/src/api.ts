/**
 * The API (`ballast-plan.md` 6.3; ADR 0017, "API"): an account's history and metrics and the
 * global metrics, read only, under versioned paths. Its contract is `openapi.json` beside
 * this package; the contract tests hold real answers to it.
 *
 * Every answer comes from the store as the last tick left it. `?commitment=finalized` reads
 * only what is finalized; the default, `confirmed`, also what may still be rolled back, each
 * item saying which it is. 64-bit values are decimal strings.
 */
import { isAddress } from "@solana/kit";
import type { RecordKind, Store, View } from "./store.js";

/** An answer, before it is written. */
export interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: string;
}

/** The endpoints outside the versioned API, for the operator. */
export interface Operational {
  /** `/health`: whether ingestion keeps up, and why not. */
  health(): { readonly ok: boolean } & Record<string, unknown>;
  /** `/metrics`, in Prometheus' text format. */
  metrics(): string;
}

const JSON_TYPE = "application/json; charset=utf-8";
const METRICS_TYPE = "text/plain; version=0.0.4; charset=utf-8";
/** The most items a page holds, and how many it holds unless asked. */
export const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;

/** The lists under an account, by their path. */
const LISTS: Readonly<Record<string, RecordKind>> = {
  events: "event",
  protections: "protection",
  withdrawals: "withdrawal",
  settings: "settings",
};

const json = (status: number, body: string): Answer => ({ status, type: JSON_TYPE, body });
const problem = (status: number, error: string): Answer => json(status, JSON.stringify({ error }));

/** A request the API refuses, with the status it answers. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The answer to `method` on `url` (its path and query). */
export function route(store: Store, ops: Operational, method: string, url: string): Answer {
  if (method !== "GET" && method !== "HEAD") {
    return problem(405, "only GET and HEAD");
  }
  let parsed: URL;
  try {
    parsed = new URL(url, "http://indexer.invalid");
  } catch {
    return problem(400, "not a URL");
  }
  try {
    return answer(store, ops, parsed.pathname, parsed.searchParams);
  } catch (error) {
    if (error instanceof Refused) {
      return problem(error.status, error.message);
    }
    throw error;
  }
}

function answer(store: Store, ops: Operational, path: string, query: URLSearchParams): Answer {
  if (path === "/health") {
    only(query, []);
    const health = ops.health();
    return json(health.ok ? 200 : 503, JSON.stringify(health));
  }
  if (path === "/metrics") {
    only(query, []);
    return { status: 200, type: METRICS_TYPE, body: ops.metrics() };
  }
  if (path === "/v1/metrics") {
    only(query, ["commitment"]);
    const body = store.globals(viewOf(query));
    if (body === undefined) {
      throw new Refused(503, "the indexer has not finished its first tick");
    }
    return json(200, body);
  }
  if (path === "/v1/accounts") {
    only(query, ["commitment", "owner", "after", "limit"]);
    const owner = addressParam(query, "owner");
    const after = addressParam(query, "after");
    const limit = limitOf(query);
    const items = store.accountPage(viewOf(query), {
      limit,
      ...(owner === undefined ? {} : { owner }),
      ...(after === undefined ? {} : { after }),
    });
    const last =
      items.length === limit
        ? (JSON.parse(items[items.length - 1] ?? "{}") as {
            address?: string;
          })
        : null;
    return page(items, last?.address ?? null);
  }
  const match = /^\/v1\/accounts\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
  const address = match?.[1];
  if (match === null || address === undefined) {
    throw new Refused(404, "no such path");
  }
  if (!isAddress(address)) {
    throw new Refused(400, "not an address");
  }
  const list = match[2];
  const kind = list === undefined ? undefined : LISTS[list];
  if (list !== undefined && kind === undefined) {
    throw new Refused(404, "no such path");
  }
  only(query, kind === undefined ? ["commitment"] : ["commitment", "before", "limit"]);
  const view = viewOf(query);
  const summary = store.summary(view, address);
  if (summary === undefined) {
    throw new Refused(404, "no events of this account are indexed");
  }
  if (kind === undefined) {
    return json(200, summary);
  }
  const limit = limitOf(query);
  const before = seqParam(query, "before");
  const items = store.recordPage(view, address, kind, {
    limit,
    ...(before === undefined ? {} : { before }),
  });
  return page(
    items.map((item) => item.body),
    items.length === limit ? (items[items.length - 1]?.seq ?? null) : null,
  );
}

/** A page of items, already JSON, and the cursor of the next one. */
function page(items: readonly string[], next: string | null): Answer {
  return json(200, `{"items":[${items.join(",")}],"next":${JSON.stringify(next)}}`);
}

/** Refuses a parameter not in `allowed`, or one given twice: a misspelt one never does nothing. */
function only(query: URLSearchParams, allowed: readonly string[]): void {
  const seen = new Set<string>();
  for (const key of query.keys()) {
    if (!allowed.includes(key)) {
      throw new Refused(400, `unknown parameter "${key}"`);
    }
    if (seen.has(key)) {
      throw new Refused(400, `parameter "${key}" given twice`);
    }
    seen.add(key);
  }
}

function viewOf(query: URLSearchParams): View {
  const value = query.get("commitment") ?? "confirmed";
  if (value !== "confirmed" && value !== "finalized") {
    throw new Refused(400, "commitment must be confirmed or finalized");
  }
  return value;
}

function limitOf(query: URLSearchParams): number {
  const value = query.get("limit");
  if (value === null) {
    return DEFAULT_LIMIT;
  }
  const limit = /^[0-9]{1,3}$/.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > MAX_LIMIT) {
    throw new Refused(400, `limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }
  return limit;
}

function addressParam(query: URLSearchParams, name: string): string | undefined {
  const value = query.get(name);
  if (value === null) {
    return undefined;
  }
  if (!isAddress(value)) {
    throw new Refused(400, `${name} must be an address`);
  }
  return value;
}

function seqParam(query: URLSearchParams, name: string): bigint | undefined {
  const value = query.get(name);
  if (value === null) {
    return undefined;
  }
  if (!/^[0-9]{1,20}$/.test(value) || BigInt(value) > 0xffff_ffff_ffff_ffffn) {
    throw new Refused(400, `${name} must be a seq, a whole number`);
  }
  return BigInt(value);
}
