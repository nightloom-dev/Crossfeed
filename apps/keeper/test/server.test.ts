import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import type { AccountStatus, Health } from "../src/keeper.js";
import { type Endpoints, route, serve } from "../src/server.js";
import { KEY } from "./fake.js";

const A = KEY(101);
const healthy: Health = {
  ok: true,
  reasons: [],
  accounts: 1,
  oldestCheckSeconds: 3,
  balanceLamports: "5",
};
const status: AccountStatus = {
  account: A,
  outcome: "inBand",
  detail: {},
  since: "2027-01-15T08:00:00.000Z",
  outOfBandSince: null,
  checkedAt: "2027-01-15T08:00:03.000Z",
};

const endpoints = (health: Health = healthy): Endpoints => ({
  health: () => health,
  status: (address) => (address === A ? status : undefined),
  metrics: () => "keeper_ticks_total 1\n",
});

describe("the endpoints", () => {
  it("/health answers 200 while healthy, 503 otherwise, with the reasons", () => {
    expect(route(endpoints(), "GET", "/health")).toMatchObject({ status: 200 });
    const sick = route(endpoints({ ...healthy, ok: false, reasons: ["low"] }), "GET", "/health");
    expect(sick.status).toBe(503);
    expect(JSON.parse(sick.body)).toMatchObject({ ok: false, reasons: ["low"] });
  });

  it("/metrics answers in Prometheus' text format", () => {
    const answer = route(endpoints(), "GET", "/metrics?x=1");
    expect(answer).toMatchObject({ status: 200, body: "keeper_ticks_total 1\n" });
    expect(answer.type).toMatch(/^text\/plain; version=0.0.4/);
  });

  it("/accounts/{address} answers with the account's state, or 404, or 400", () => {
    expect(JSON.parse(route(endpoints(), "GET", `/accounts/${A}`).body)).toEqual(status);
    expect(route(endpoints(), "GET", `/accounts/${KEY(5)}`).status).toBe(404);
    expect(route(endpoints(), "GET", "/accounts/nope").status).toBe(400);
  });

  it("answer nothing else", () => {
    expect(route(endpoints(), "GET", "/").status).toBe(404);
    expect(route(endpoints(), "GET", `/accounts/${A}/more`).status).toBe(404);
    expect(route(endpoints(), "POST", "/health").status).toBe(405);
  });

  it("are served over HTTP", async () => {
    let broken = false;
    const server = await serve(
      {
        ...endpoints(),
        health: () => {
          if (broken) {
            throw new Error("boom");
          }
          return healthy;
        },
      },
      "127.0.0.1",
      0,
    );
    const { port } = server.address() as AddressInfo;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual(healthy);
      const head = await fetch(`http://127.0.0.1:${port}/health`, { method: "HEAD" });
      expect(await head.text()).toBe("");
      broken = true;
      expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(500);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
