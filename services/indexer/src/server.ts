/**
 * The API's HTTP server, on `node:http` alone (ADR 0017, "API"). It answers what `route`
 * gives and logs nothing about who asked (ADR 0017, "Privacy"): no address, no path, no
 * header is kept.
 */
import { createServer, type Server } from "node:http";
import { type Answer, type Operational, route } from "./api.js";
import type { Store } from "./store.js";

export interface ServeOptions {
  readonly host: string;
  readonly port: number;
  /** `Access-Control-Allow-Origin`, for the web app on another origin; `null` sends none. */
  readonly allowOrigin: string | null;
}

/** Serves the API on `host:port`; resolves once it listens. */
export async function serve(
  store: Store,
  ops: Operational,
  options: ServeOptions,
): Promise<Server> {
  const server = createServer((request, response) => {
    let answer: Answer;
    try {
      answer = route(store, ops, request.method ?? "GET", request.url ?? "/");
    } catch {
      answer = {
        status: 500,
        type: "application/json; charset=utf-8",
        body: JSON.stringify({ error: "the indexer failed to answer" }),
      };
    }
    response.writeHead(answer.status, {
      "content-type": answer.type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(answer.status === 405 ? { allow: "GET, HEAD" } : {}),
      ...(options.allowOrigin === null
        ? {}
        : { "access-control-allow-origin": options.allowOrigin }),
    });
    response.end(request.method === "HEAD" ? undefined : answer.body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}
