/**
 * The commands (ADR 0017, "Operation"), through `main` with the world outside faked: the
 * configuration and its secret from files, `run` serving the API between ticks until it is
 * stopped, `rebuild` from nothing, `rederive` without the chain, and the exit codes.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, type Io, main } from "../src/cli.js";
import { Store } from "../src/store.js";
import { FakeChain, KEY } from "./fake.js";
import { shortStory, story } from "./scenario.js";

const SECRET = "https://rpc.example/?api-key=SECRET123";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "indexer-cli-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface World {
  readonly io: Io;
  readonly lines: string[];
  readonly stop: AbortController;
  /** The fake clock, in Unix milliseconds. */
  now: number;
  /** Called at each pause between ticks, with how many came before. */
  between?: (pause: number, base: string) => Promise<void> | void;
}

function world(
  chain: FakeChain,
  options: { readonly config?: unknown; readonly env?: Record<string, string> } = {},
): World {
  const files: Record<string, string> = {
    "indexer.json": JSON.stringify(
      options.config ?? { database: join(dir, "indexer.sqlite"), http: { port: 0 } },
    ),
    "/run/secrets/rpc": `${SECRET}\n`,
  };
  const lines: string[] = [];
  const stop = new AbortController();
  let base = "";
  let pauses = 0;
  const state: World = {
    lines,
    stop,
    now: Date.UTC(2026, 11, 5),
    io: {
      env: options.env ?? { INDEXER_RPC_URLS_FILE: "/run/secrets/rpc" },
      readFile: async (path) => {
        const found = files[path];
        if (found === undefined) {
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        }
        return found;
      },
      write: (line) => lines.push(line),
      now: () => state.now,
      sleep: async (ms, signal) => {
        if (ms !== 10_000 || signal?.aborted === true) {
          return;
        }
        // A pause between ticks: the test looks, then lets time pass or stops.
        await state.between?.(pauses, base);
        pauses += 1;
      },
      stop: stop.signal,
      providers: (urls) => urls.map((_, i) => ({ name: `rpc${i + 1}`, rpc: chain.rpc() })),
      listening: ({ port }) => {
        base = `http://127.0.0.1:${port}`;
      },
    },
  };
  return state;
}

function logged(lines: readonly string[]): { level: string; message: string }[] {
  return lines.map((line) => JSON.parse(line) as { level: string; message: string });
}

describe("main", () => {
  it("refuses an unknown command", async () => {
    const w = world(new FakeChain());
    expect(await main(["serve"], w.io)).toBe(EXIT.config);
    expect(logged(w.lines)[0]?.message).toBe("usage: indexer [run | rebuild | rederive]");
  });

  it("refuses to start without its configuration, saying where it looked", async () => {
    const w = world(new FakeChain(), {
      env: { INDEXER_CONFIG: "/etc/indexer.json", INDEXER_RPC_URLS: SECRET },
    });
    expect(await main([], w.io)).toBe(EXIT.config);
    expect(w.lines[0]).toContain("the configuration was not read from /etc/indexer.json");
  });

  it("refuses to start without RPC addresses, and never quotes one", async () => {
    const none = world(new FakeChain(), { env: {} });
    expect(await main(["run"], none.io)).toBe(EXIT.config);
    const plain = world(new FakeChain(), {
      env: { INDEXER_RPC_URLS: "http://rpc.example/?api-key=SECRET123" },
    });
    expect(await main(["run"], plain.io)).toBe(EXIT.config);
    expect(plain.lines.join("\n")).not.toContain("SECRET123");
  });

  it("refuses a store of another version, and names the way out", async () => {
    const path = join(dir, "indexer.sqlite");
    const old = new Store(path);
    old.setMeta("schema", "0");
    old.close();
    const w = world(new FakeChain());
    expect(await main(["run"], w.io)).toBe(EXIT.config);
    expect(w.lines[0]).toContain("run `rebuild`");
  });
});

describe("run", () => {
  it("indexes, serves the API between ticks, and stops when asked", async () => {
    const chain = new FakeChain();
    const { account, steps } = await story(KEY(1), 0, 1_000n);
    for (const step of steps) {
      chain.land(step.spec, step.slot);
    }
    chain.finalized = 2_000n;
    const w = world(chain);
    const seen: { health?: unknown; summary?: unknown; metrics?: string } = {};
    w.between = async (_, base) => {
      seen.health = await (await fetch(`${base}/health`)).json();
      seen.summary = await (await fetch(`${base}/v1/accounts/${account}`)).json();
      seen.metrics = await (await fetch(`${base}/metrics`)).text();
      w.stop.abort();
    };

    expect(await main([], w.io)).toBe(EXIT.ok);

    expect(seen.health).toMatchObject({
      ok: true,
      unsettled: 0,
      missing: 0,
      finalizedSlot: "2000",
    });
    expect(seen.summary).toMatchObject({ address: account, owner: KEY(1) });
    expect(seen.metrics).toContain('indexer_ticks_total{result="ok"} 1');
    expect(seen.metrics).toContain("indexer_accounts 1");
    expect(seen.metrics).toContain('indexer_rpc_errors_total{provider="rpc1"} 0');
    const messages = logged(w.lines).map((line) => line.message);
    expect(messages).toEqual(["the indexer started", "a tick", "the indexer stopped"]);
    expect(w.lines.join("\n")).not.toContain("SECRET123");
  });

  it("calls itself unhealthy once no tick ended well for staleAfter, and recovers", async () => {
    const chain = new FakeChain();
    for (const step of (await shortStory(KEY(1), 0, 1_000n)).steps) {
      chain.land(step.spec, step.slot);
    }
    chain.finalized = 2_000n;
    const w = world(chain);
    const statuses: number[] = [];
    w.between = async (pause, base) => {
      statuses.push((await fetch(`${base}/health`)).status);
      if (pause === 0) {
        // The node goes down for every round of the next ticks.
        chain.fail("getSlot", ...Array.from({ length: 8 }, () => new Error("down")));
      }
      if (pause === 1) {
        // Five minutes pass with every tick failing.
        w.now += 301_000;
      }
      if (pause === 2) {
        chain.recover();
      }
      if (pause === 3) {
        w.stop.abort();
      }
      w.now += 10_000;
    };

    expect(await main(["run"], w.io)).toBe(EXIT.ok);

    expect(statuses).toEqual([200, 200, 503, 200]);
    const failed = logged(w.lines).filter((line) => line.level === "error");
    expect(failed.map((line) => line.message)).toEqual([
      "a tick failed: the next one goes on from what is kept",
      "a tick failed: the next one goes on from what is kept",
    ]);
  });
});

describe("rebuild and rederive", () => {
  it("rebuilds from nothing, and derives again without the chain", async () => {
    const chain = new FakeChain();
    const { account, steps } = await story(KEY(1), 0, 1_000n);
    for (const step of steps) {
      chain.land(step.spec, step.slot);
    }
    chain.finalized = 2_000n;

    const first = world(chain);
    expect(await main(["rebuild"], first.io)).toBe(EXIT.ok);
    const store = new Store(join(dir, "indexer.sqlite"));
    const built = store.dump();
    expect(store.summary("finalized", account)).toBeDefined();
    store.close();

    // Without RPC addresses: rederive never reads the chain.
    const offline = world(new FakeChain(), { env: {} });
    expect(await main(["rederive"], offline.io)).toBe(EXIT.ok);
    expect(logged(offline.lines)[0]).toMatchObject({
      message: "derived again from the events kept",
      accounts: 1,
    });

    const again = world(chain);
    expect(await main(["rebuild"], again.io)).toBe(EXIT.ok);
    const rebuilt = new Store(join(dir, "indexer.sqlite"));
    expect(rebuilt.dump()).toEqual(built);
    rebuilt.close();
  });

  it("fails a rebuild no provider answers, with exit code 1", async () => {
    const chain = new FakeChain();
    chain.fail("getSlot", ...Array.from({ length: 4 }, () => new Error("down")));
    const w = world(chain);
    expect(await main(["rebuild"], w.io)).toBe(EXIT.failed);
    expect(logged(w.lines).at(-1)?.message).toBe("rebuild failed");
  });
});
