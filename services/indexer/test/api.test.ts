/**
 * The API's rules (ADR 0017, "API"): read only, versioned paths, strict parameters, pages
 * that cover a list once, and both commitments.
 */
import type { Server } from "node:http";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MAX_LIMIT, type Operational, route } from "../src/api.js";
import { serve } from "../src/server.js";
import { KEY } from "./fake.js";
import { type Harness, harness } from "./harness.js";
import { shortStory, story } from "./scenario.js";

const A = KEY(1);
const B = KEY(2);

const OPS: Operational = {
  health: () => ({ ok: true }),
  metrics: () => "indexer_ticks_total 1\n",
};

let h: Harness;
let accounts: string[];

beforeAll(async () => {
  h = harness();
  const a = await story(A, 0, 1_000n);
  const b = await shortStory(B, 0, 1_003n);
  const c = await shortStory(A, 1, 1_500n);
  h.land([...a.steps, ...b.steps, ...c.steps]);
  h.chain.finalized = 1_100n;
  await h.indexer.tick();
  accounts = [a.account, b.account, c.account];
});

function get(url: string) {
  const answer = route(h.store, OPS, "GET", url);
  return {
    ...answer,
    json: answer.type.startsWith("application/json") ? JSON.parse(answer.body) : null,
  };
}

describe("route", () => {
  it("answers only GET and HEAD", () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
      expect(route(h.store, OPS, method, "/v1/metrics").status).toBe(405);
    }
    expect(route(h.store, OPS, "HEAD", "/v1/metrics").status).toBe(200);
  });

  it("knows only versioned paths, and the operator's two", () => {
    expect(get("/metrics").status).toBe(200);
    expect(get("/health").status).toBe(200);
    for (const path of [
      "/",
      "/v2/metrics",
      "/metrics/",
      "/v1",
      "/v1/accounts/x/y/z",
      "/accounts",
    ]) {
      expect(get(path).status, path).toBe(404);
    }
    expect(get(`/v1/accounts/${accounts[0]}/secrets`).status).toBe(404);
  });

  it("refuses an unknown, repeated or out-of-range parameter, never ignoring one", () => {
    expect(get("/v1/metrics?comitment=finalized").json).toEqual({
      error: 'unknown parameter "comitment"',
    });
    expect(get("/v1/metrics?commitment=finalized&commitment=confirmed").status).toBe(400);
    expect(get("/v1/accounts?limit=101").status).toBe(400);
    expect(get("/v1/accounts?limit=1.5").status).toBe(400);
    expect(get("/v1/accounts?owner=nope").status).toBe(400);
    expect(get(`/v1/accounts/${accounts[0]}?limit=1`).status).toBe(400);
    expect(get(`/v1/accounts/${accounts[0]}/events?before=-1`).status).toBe(400);
    expect(get(`/v1/accounts/${accounts[0]}/events?before=18446744073709551616`).status).toBe(400);
    expect(get(`/v1/accounts/${accounts[0]}/events?before=18446744073709551615`).status).toBe(200);
    expect(get(`/v1/accounts/${accounts[0]}/events?limit=${MAX_LIMIT}`).status).toBe(200);
  });

  it("pages an account's events newest first, each once", () => {
    const seen: string[] = [];
    let next: string | null = null;
    do {
      const page = get(
        `/v1/accounts/${accounts[0]}/events?limit=4${next === null ? "" : `&before=${next}`}`,
      ).json as { items: { seq: string }[]; next: string | null };
      seen.push(...page.items.map((one) => one.seq));
      next = page.next;
    } while (next !== null);
    expect(seen).toEqual(Array.from({ length: 15 }, (_, i) => String(15 - i)));
  });

  it("pages accounts by address, and filters them by owner", () => {
    const first = get("/v1/accounts?limit=2").json as {
      items: { address: string }[];
      next: string;
    };
    const second = get(`/v1/accounts?limit=2&after=${first.next}`).json as typeof first;
    const all = [...first.items, ...second.items].map((one) => one.address);
    expect(all).toEqual([...accounts].sort());
    expect(second.next).toBeNull();
    const owned = get(`/v1/accounts?owner=${A}`).json as typeof first;
    expect(owned.items.map((one) => one.address).sort()).toEqual([accounts[0], accounts[2]].sort());
  });

  it("serves the finalized view on request, and says each item's commitment", () => {
    const confirmed = get(`/v1/accounts/${accounts[0]}`).json as { events: { count: number } };
    const finalized = get(`/v1/accounts/${accounts[0]}?commitment=finalized`)
      .json as typeof confirmed;
    expect(confirmed.events.count).toBe(15);
    expect(finalized.events.count).toBe(11);
    const items = (
      get(`/v1/accounts/${accounts[0]}/events`).json as {
        items: { commitment: string }[];
      }
    ).items.map((one) => one.commitment);
    expect(new Set(items)).toEqual(new Set(["confirmed", "finalized"]));
    // The account created after the finalized slot is in the confirmed view only.
    expect(get(`/v1/accounts/${accounts[2]}?commitment=finalized`).status).toBe(404);
    expect(get(`/v1/accounts/${accounts[2]}`).status).toBe(200);
  });

  it("answers 503 for the metrics until the first tick wrote them", () => {
    const empty = harness();
    expect(route(empty.store, OPS, "GET", "/v1/metrics").status).toBe(503);
  });

  it("answers 503 on /health when ingestion does not keep up", () => {
    const stale: Operational = { ...OPS, health: () => ({ ok: false, reason: "stale" }) };
    expect(route(h.store, stale, "GET", "/health").status).toBe(503);
  });
});

describe("serve", () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((resolve) =>
      server === null ? resolve() : server.close(() => resolve()),
    );
    server = null;
  });

  async function start(allowOrigin: string | null, ops: Operational = OPS): Promise<string> {
    server = await serve(h.store, ops, { host: "127.0.0.1", port: 0, allowOrigin });
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return `http://127.0.0.1:${port}`;
  }

  it("answers over HTTP, uncached, with the origin it allows", async () => {
    const base = await start("https://app.example");
    const response = await fetch(`${base}/v1/accounts/${accounts[0]}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.example");
    expect(((await response.json()) as { address: string }).address).toBe(accounts[0]);
  });

  it("sends no origin header when none is allowed, and no body to HEAD", async () => {
    const base = await start(null);
    const response = await fetch(`${base}/v1/metrics`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(await response.text()).toBe("");
  });

  it("says what it allows when refusing a method", async () => {
    const base = await start("*");
    const response = await fetch(`${base}/v1/metrics`, { method: "POST", body: "{}" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });

  it("answers 500, saying nothing more, when answering fails", async () => {
    const base = await start("*", {
      ...OPS,
      health: () => {
        throw new Error("the store is gone at /secret/path");
      },
    });
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('{"error":"the indexer failed to answer"}');
  });
});
