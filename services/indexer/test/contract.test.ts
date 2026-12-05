/**
 * The API's contract (`openapi.json`; ADR 0017, "API"): real answers, from an indexer that
 * ingested every event vector the program has, are held to the schemas the spec declares for
 * their path and status. Every declared answer is produced at least once, and the spec uses
 * no keyword the check does not enforce.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Answer, type Operational, route } from "../src/api.js";
import type { AccountSummary } from "../src/derive.js";
import { fromHex } from "../src/json.js";
import type { Store } from "../src/store.js";
import { accountOf, KEY } from "./fake.js";
import { type Harness, harness } from "./harness.js";
import { KEEPER, shortStory, story } from "./scenario.js";
import { check, field, resolve, type Schema, unchecked } from "./schema.js";
import { event, rewrite, VECTORS } from "./vectors.js";

interface Operation {
  readonly parameters?: readonly Schema[];
  readonly responses: Readonly<Record<string, Schema>>;
}

const SPEC = JSON.parse(
  readFileSync(new URL("../openapi.json", import.meta.url), "utf8"),
) as Schema & {
  readonly openapi: string;
  readonly paths: Readonly<Record<string, { readonly get?: Operation }>>;
  readonly components: { readonly schemas: Readonly<Record<string, Schema>> };
};

const A = KEY(1);
const B = KEY(2);
const C = KEY(3);

/** An indexer that kept every event vector, both stories, a rollback still unsettled. */
async function populated(): Promise<{ h: Harness; accounts: string[] }> {
  const h = harness();
  const a = await story(A, 0, 1_000n);
  const b = await story(B, 0, 1_003n);
  const short = await shortStory(A, 1, 1_500n);
  const signatures = h.land([...a.steps, ...b.steps, ...short.steps]);
  // Every event the program can emit, its newer versions and an unknown type, on account C.
  const c = await accountOf(C, 0);
  const all = [...VECTORS.events, ...VECTORS.newer];
  for (const [i, one] of all.entries()) {
    const seq = BigInt(i + 1);
    h.chain.land(
      {
        signer: i === 0 ? C : KEEPER,
        account: c,
        events: [rewrite(fromHex(one.data), { account: c, seq })],
      },
      2_000n + BigInt(i),
    );
  }
  const unknown = event("Kamino is opened", { account: c, seq: BigInt(all.length + 1) });
  unknown.set([1, 2, 3, 4, 5, 6, 7, 8], 8);
  h.chain.land({ signer: KEEPER, account: c, events: [unknown] }, 2_100n);
  h.chain.finalized = 1_100n;
  await h.indexer.tick();
  // A rollback on its way: the last transaction of b moved off the fork, a conflict meanwhile.
  const last = signatures[b.steps.length + a.steps.length - 1];
  if (last !== undefined) {
    h.chain.drop(last);
  }
  h.chain.land(
    {
      signer: B,
      account: b.account,
      events: [event("a sell of BTC is placed", { account: b.account, seq: 15n })],
    },
    1_300n,
  );
  await h.indexer.tick();
  return { h, accounts: [a.account, b.account, short.account, c] };
}

function operations(store: Store, healthy: boolean): Operational {
  return {
    health: () => ({
      ok: healthy,
      ...(healthy ? {} : { reason: "no tick ended well for longer than staleAfter" }),
      lastTick: healthy ? new Date(0).toISOString() : null,
      finalizedSlot: healthy ? "1100" : null,
      unsettled: store.counts().unsettled,
      quarantined: 0,
      missing: 0,
    }),
    metrics: () => "# nothing\n",
  };
}

/** The spec's path template that `pathname` is an instance of. */
function templateOf(pathname: string): string | undefined {
  return Object.keys(SPEC.paths).find((template) =>
    new RegExp(`^${template.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(pathname),
  );
}

/** Holds `answer` to the schema the spec gives for its path and status; returns that pair. */
function conforms(url: string, answer: Answer): string {
  const pathname = new URL(url, "http://indexer.invalid").pathname;
  const template = templateOf(pathname);
  expect(template, `${pathname} is not in the spec`).toBeDefined();
  const declared = SPEC.paths[template ?? ""]?.get?.responses[String(answer.status)] ?? {};
  expect(declared, `${template} declares no ${answer.status}`).not.toEqual({});
  const ref = field(declared, "$ref");
  const response = typeof ref === "string" ? resolve(SPEC, ref) : declared;
  const content = field(response, "content") as Readonly<Record<string, { schema: Schema }>>;
  const [type, media] = Object.entries(content)[0] ?? [];
  expect(answer.type.split(";")[0]).toBe(type);
  if (type === "application/json") {
    const problems = check(JSON.parse(answer.body), media?.schema ?? {}, SPEC);
    expect(problems, `${url} (${answer.status})`).toEqual([]);
  }
  return `${template} ${answer.status}`;
}

describe("the spec", () => {
  it("is OpenAPI 3.1, and uses only keywords the contract test checks", () => {
    expect(SPEC.openapi).toBe("3.1.0");
    const parameterSchemas = Object.values(SPEC.paths)
      .flatMap((path) => path.get?.parameters ?? [])
      .map((parameter) => field(parameter, "schema"));
    expect(Object.values(SPEC.components.schemas).flatMap((one) => unchecked(one))).toEqual([]);
    expect(unchecked(parameterSchemas)).toEqual([]);
  });

  it("names only paths under /v1, but for the operator's two", () => {
    for (const path of Object.keys(SPEC.paths)) {
      expect(path.startsWith("/v1/") || path === "/health" || path === "/metrics").toBe(true);
    }
  });
});

describe("the check itself", () => {
  const root = { components: { schemas: { N: { type: "integer", minimum: 0 } } } };
  const object = {
    type: "object",
    required: ["a"],
    additionalProperties: false,
    properties: { a: { $ref: "#/components/schemas/N" }, b: { type: ["string", "null"] } },
  };

  it("passes what conforms", () => {
    expect(check({ a: 1, b: null }, object, root)).toEqual([]);
  });

  it("catches a wrong type, a missing or extra key, a range, a pattern and an ambiguous oneOf", () => {
    expect(check({ a: "1" }, object, root)).toHaveLength(1);
    expect(check({}, object, root)).toEqual(['$: "a" is missing']);
    expect(check({ a: 1, c: 2 }, object, root)).toEqual(['$: "c" is not in the schema']);
    expect(check({ a: -1 }, object, root)).toEqual(["$.a: -1 is below 0"]);
    expect(check("x1", { type: "string", pattern: "^[0-9]+$" }, root)).toHaveLength(1);
    expect(check(1, { oneOf: [{ type: "integer" }, { type: "number" }] }, root)).toHaveLength(1);
    expect(check("b", { enum: ["a"] }, root)).toHaveLength(1);
    expect(check([1, "x"], { type: "array", items: { type: "integer" } }, root)).toHaveLength(1);
  });

  it("refuses a keyword it does not enforce", () => {
    expect(unchecked({ type: "string", format: "date-time" })).toEqual(["$.format"]);
  });
});

describe("real answers", () => {
  it("conform to the spec, every declared answer among them", async () => {
    const { h, accounts } = await populated();
    const covered = new Set<string>();
    const get = (url: string, ops = operations(h.store, true)) => {
      const answer = route(h.store, ops, "GET", url);
      covered.add(conforms(url, answer));
      return answer;
    };

    for (const commitment of ["confirmed", "finalized"]) {
      get(`/v1/metrics?commitment=${commitment}`);
      get(`/v1/accounts?commitment=${commitment}`);
      for (const account of accounts) {
        const found = get(`/v1/accounts/${account}?commitment=${commitment}`);
        if (found.status !== 200) {
          continue;
        }
        for (const list of ["events", "protections", "withdrawals", "settings"]) {
          // Every page, seven at a time.
          let next: string | null = null;
          do {
            const before: string = next === null ? "" : `&before=${next}`;
            const answer = get(
              `/v1/accounts/${account}/${list}?commitment=${commitment}&limit=7${before}`,
            );
            next = (JSON.parse(answer.body) as { next: string | null }).next;
          } while (next !== null);
        }
      }
    }
    let after: string | null = null;
    do {
      const answer = get(`/v1/accounts?limit=1${after === null ? "" : `&after=${after}`}`);
      after = (JSON.parse(answer.body) as { next: string | null }).next;
    } while (after !== null);
    get(`/v1/accounts?owner=${A}`);

    // What is refused.
    get("/v1/metrics?commitment=processed");
    get("/v1/accounts?limit=0");
    get("/v1/accounts/not-an-address");
    get(`/v1/accounts/${KEY(99)}`);
    for (const list of ["events", "protections", "withdrawals", "settings"]) {
      get(`/v1/accounts/${accounts[0]}/${list}?before=x`);
      get(`/v1/accounts/${KEY(99)}/${list}`);
    }
    // Before the first tick, and an indexer that does not keep up.
    const empty = harness();
    const answer = route(empty.store, operations(empty.store, true), "GET", "/v1/metrics");
    covered.add(conforms("/v1/metrics", answer));
    get("/health");
    get("/health", operations(h.store, false));
    get("/metrics");

    const declared = Object.entries(SPEC.paths).flatMap(([path, methods]) =>
      Object.keys(methods.get?.responses ?? {}).map((status) => `${path} ${status}`),
    );
    expect([...covered].sort()).toEqual(declared.sort());
  });

  it("carry every event type, through the vectors", async () => {
    const { h, accounts } = await populated();
    const names = new Set<string>();
    for (const account of accounts) {
      for (const one of h.store.recordPage("confirmed", account, "event", { limit: 1_000 })) {
        names.add((JSON.parse(one.body) as { event: { name: string } }).event.name);
      }
    }
    expect([...names].sort()).toEqual([
      "FundsMoved",
      "OrderSent",
      "Protected",
      "SettingsChanged",
      "Unknown",
      "VenueOpened",
      "WithdrawalFinished",
      "WithdrawalUnpaid",
    ]);
    const summary = JSON.parse(h.store.summary("confirmed", accounts[1] ?? "") ?? "{}");
    expect((summary as AccountSummary).events.conflicts).toBe(1);
  });
});
