/**
 * The keeper's HTTP endpoints (ADR 0012, "Observability" and "What the owner hears"):
 * `/health` for the orchestrator, `/metrics` for Prometheus, and `/accounts/{address}` for
 * an account's state as the keeper last found it. They tell nothing the chain does not: an
 * account's state is public, and the key's balance is on the chain.
 */
import { createServer, type Server } from "node:http";
import { type Address, isAddress } from "@solana/kit";
import type { AccountStatus, Health } from "./keeper.js";

/** What the endpoints read. */
export interface Endpoints {
  health(): Health;
  status(address: Address): AccountStatus | undefined;
  metrics(): string;
}

/** An answer, before it is written. */
export interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: string;
}

const JSON_TYPE = "application/json; charset=utf-8";
/** Prometheus' text format. */
const METRICS_TYPE = "text/plain; version=0.0.4; charset=utf-8";

const json = (status: number, value: unknown): Answer => ({
  status,
  type: JSON_TYPE,
  body: `${JSON.stringify(value)}\n`,
});

/** The answer to `method` on `path`. */
export function route(endpoints: Endpoints, method: string, path: string): Answer {
  if (method !== "GET" && method !== "HEAD") {
    return json(405, { error: "only GET" });
  }
  const pathname = path.split("?", 1)[0] ?? "";
  if (pathname === "/health") {
    const health = endpoints.health();
    return json(health.ok ? 200 : 503, health);
  }
  if (pathname === "/metrics") {
    return { status: 200, type: METRICS_TYPE, body: endpoints.metrics() };
  }
  const account = /^\/accounts\/([^/]+)$/.exec(pathname)?.[1];
  if (account !== undefined) {
    if (!isAddress(account)) {
      return json(400, { error: "not an address" });
    }
    const status = endpoints.status(account);
    return status === undefined
      ? json(404, { error: "the keeper does not follow this account" })
      : json(200, status);
  }
  return json(404, { error: "not found" });
}

/** Serves the endpoints on `host:port`; resolves once it listens. */
export async function serve(endpoints: Endpoints, host: string, port: number): Promise<Server> {
  const server = createServer((request, response) => {
    let answer: Answer;
    try {
      answer = route(endpoints, request.method ?? "GET", request.url ?? "/");
    } catch {
      answer = json(500, { error: "the keeper failed to answer" });
    }
    response.writeHead(answer.status, {
      "content-type": answer.type,
      "cache-control": "no-store",
    });
    response.end(request.method === "HEAD" ? undefined : answer.body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}
