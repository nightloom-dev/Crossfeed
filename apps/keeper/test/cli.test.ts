/**
 * The keeper's commands as the process runs them, against a fake chain: what they refuse to
 * start with, `keeper table`, and `keeper run` with its endpoints.
 */
import { KLEND_PROGRAM_ADDRESS, SYSTEM_PROGRAM_ADDRESS } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import { CANARY_OPERATIONS } from "../src/canary.js";
import { EXIT, type Io, keypairBytes, main } from "../src/cli.js";
import { FakeChain, KEY, ORDERBOOK } from "./fake.js";
import {
  CANARY,
  CANARY_OWNER,
  Clock,
  keypairFile,
  putCanary,
  TABLE,
  testChain,
  testSigner,
  testTableAddresses,
} from "./harness.js";

const SECRET_URL = "https://rpc.invalid/?api-key=SECRET";

/** An `Io` over files held in memory and a fake chain's RPC. */
function io(
  files: Record<string, string>,
  chain: FakeChain,
  options: { readonly clock?: Clock; readonly stop?: AbortSignal; readonly env?: object } = {},
) {
  const lines: string[] = [];
  const clock = options.clock ?? new Clock(Number(chain.time) * 1_000);
  const listening: Array<{ host: string; port: number }> = [];
  const value: Io = {
    env: { KEEPER_RPC_URLS: SECRET_URL, KEEPER_KEYPAIR: "key.json", ...options.env },
    readFile: async (path) => {
      const found = files[path];
      if (found === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }
      return found;
    },
    write: (line) => lines.push(line),
    now: () => clock.now,
    sleep: clock.sleep,
    stop: options.stop ?? new AbortController().signal,
    providers: () => [{ name: "rpc1", rpc: chain.rpc() }],
    listening: (address) => listening.push(address),
  };
  return { io: value, lines, clock, listening };
}

const keyFile = async (seed = 7) => JSON.stringify([...(await keypairFile(seed))]);

/** Polls `check` until it holds. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`${what} never happened`);
}

describe("the keeper refuses to start", () => {
  it("with an unknown command", async () => {
    const { io: world, lines } = io({}, new FakeChain());
    expect(await main(["start"], world)).toBe(EXIT.config);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ level: "error", message: /usage/ });
  });

  it("without its configuration, or with one that is not JSON", async () => {
    const chain = new FakeChain();
    expect(await main([], io({}, chain).io)).toBe(EXIT.config);
    const { io: world, lines } = io({ "keeper.json": "{" }, chain);
    expect(await main([], world)).toBe(EXIT.config);
    expect(lines.join()).toMatch(/keeper.json is not JSON/);
  });

  it("with a keypair file it cannot read, and never quotes it", async () => {
    const chain = new FakeChain();
    for (const key of ['[1, 2, "SECRETBYTES"]', "SECRETBYTES", JSON.stringify(Array(63).fill(9))]) {
      const { io: world, lines } = io({ "keeper.json": "{}", "key.json": key }, chain);
      expect(await main([], world)).toBe(EXIT.config);
      expect(lines.join()).toMatch(/keypair file must hold a list of 64 numbers/);
      expect(lines.join()).not.toMatch(/SECRETBYTES|9,9/);
    }
    // 64 numbers whose public half is not the private half's.
    const { io: world, lines } = io(
      { "keeper.json": "{}", "key.json": JSON.stringify(Array(64).fill(9)) },
      chain,
    );
    expect(await main([], world)).toBe(EXIT.config);
    expect(lines.join()).toMatch(/its two halves do not match/);
    expect(lines.join()).not.toMatch(/9,9/);
  });

  it("to run without a lookup table", async () => {
    const { io: world, lines } = io(
      { "keeper.json": "{}", "key.json": await keyFile() },
      new FakeChain(),
    );
    expect(await main(["run"], world)).toBe(EXIT.config);
    expect(lines.join()).toMatch(/lookupTable is not set/);
  });

  it("with a file of RPC addresses it cannot read, and never quotes the environment", async () => {
    const { io: world, lines } = io({ "keeper.json": "{}" }, new FakeChain(), {
      env: { KEEPER_RPC_URLS: "", KEEPER_RPC_URLS_FILE: "/run/secrets/rpc" },
    });
    expect(await main([], world)).toBe(EXIT.config);
    expect(lines.join()).toMatch(/the file of RPC addresses was not read from \/run\/secrets\/rpc/);
  });

  it("says why a file was not read, by the system's code, and never what the error quoted", async () => {
    const reasons: Array<[string, RegExp]> = [
      ["EACCES", /the keypair was not read from key.json: the keeper's user may not read it/],
      ["EPERM", /the keypair was not read from key.json: the keeper's user may not read it/],
      ["ENOENT", /the keypair was not read from key.json: there is no such file/],
      ["EISDIR", /the keypair was not read from key.json: it is a directory/],
      ["EIO", /the keypair was not read from key.json \(EIO\)/],
    ];
    for (const [code, said] of reasons) {
      const { io: world, lines } = io({ "keeper.json": "{}" }, new FakeChain());
      const failing: Io = {
        ...world,
        readFile: async (path) => {
          if (path === "key.json") {
            throw Object.assign(new Error(`${code}: SECRETBYTES`), { code });
          }
          return world.readFile(path);
        },
      };
      expect(await main([], failing)).toBe(EXIT.config);
      expect(lines.join()).toMatch(said);
      expect(lines.join()).not.toMatch(/SECRETBYTES/);
    }
  });

  it("reads the configuration where KEEPER_CONFIG says", async () => {
    const { io: world, lines } = io({ "elsewhere.json": "{" }, new FakeChain(), {
      env: { KEEPER_CONFIG: "elsewhere.json" },
    });
    expect(await main([], world)).toBe(EXIT.config);
    expect(lines.join()).toMatch(/elsewhere.json is not JSON/);
  });
});

describe("keeper table", () => {
  it("makes, checks and freezes the table, and says its address", async () => {
    const chain = await testChain();
    const signer = await testSigner(7);
    chain.stored.set(signer.address, {
      owner: SYSTEM_PROGRAM_ADDRESS,
      data: new Uint8Array(),
      lamports: 1_000_000_000n,
    });
    const config = JSON.stringify({ table: { markets: [ORDERBOOK] } });
    const { io: world, lines } = io({ "keeper.json": config, "key.json": await keyFile() }, chain);
    expect(await main(["table"], world)).toBe(EXIT.ok);
    const ready = lines
      .map((line) => JSON.parse(line))
      .find((line) => /is ready/.test(line.message));
    const table = chain.table(ready?.lookupTable);
    expect(table?.frozen).toBe(true);
    expect(table?.addresses).toEqual(await testTableAddresses());
    expect(chain.landed.at(-1)).toContain("freezeLookupTable");
  });

  it("refuses a reserve that is not one", async () => {
    const chain = await testChain();
    const config = JSON.stringify({ table: { reserves: [KEY(55)] } });
    const { io: world, lines } = io({ "keeper.json": config, "key.json": await keyFile() }, chain);
    expect(await main(["table"], world)).toBe(EXIT.config);
    expect(lines.join()).toMatch(/table.reserves\[0\]: there is no account/);
  });
});

describe("keeper run", () => {
  it("follows the accounts, serves its endpoints, and stops when asked", async () => {
    const chain = await testChain();
    const signer = await testSigner(7);
    chain.stored.set(signer.address, {
      owner: SYSTEM_PROGRAM_ADDRESS,
      data: new Uint8Array(),
      lamports: 1_000_000_000n,
    });
    const A = KEY(101);
    await chain.account(A, {}, { rule: "topUpTrading" });
    // A program the watch reads, beside the accounts.
    chain.deploy(KLEND_PROGRAM_ADDRESS, KEY(102), 500n, KEY(103));
    const stop = new AbortController();
    const config = JSON.stringify({ lookupTable: TABLE, http: { port: 0 } });
    const {
      io: world,
      lines,
      listening,
      clock,
    } = io({ "keeper.json": config, "key.json": await keyFile() }, chain, { stop: stop.signal });
    const running = main([], world);
    await until(() => chain.landed.length === 1, "the top-up");
    expect(chain.landed[0]).toContain("topUpTrading");
    const port = listening[0]?.port;
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    const status = await (await fetch(`http://127.0.0.1:${port}/accounts/${A}`)).json();
    expect(status).toMatchObject({ account: A, outcome: "landed" });
    const metrics = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
    expect(metrics).toMatch(
      /keeper_transactions_total\{status="confirmed",what="topUpTrading"\} 1/,
    );
    expect(metrics).toMatch(/keeper_program_deployed_slot\{program="klend"\} 500/);
    await clock.advance(1_000);
    stop.abort();
    expect(await running).toBe(EXIT.ok);
    expect(lines.map((line) => JSON.parse(line).message)).toContain("the keeper stopped");
    // Nothing was in flight: no timer is left to hold the process for the 30 seconds.
    expect(clock.sleeping).toBe(0);
  });

  it("probes the canary on a loop of its own, once one is configured", async () => {
    const chain = await testChain();
    const signer = await testSigner(7);
    chain.stored.set(signer.address, {
      owner: SYSTEM_PROGRAM_ADDRESS,
      data: new Uint8Array(),
      lamports: 1_000_000_000n,
    });
    await putCanary(chain);
    const stop = new AbortController();
    const config = JSON.stringify({
      lookupTable: TABLE,
      http: { port: 0 },
      canary: { account: CANARY },
    });
    const { io: world, listening } = io(
      { "keeper.json": config, "key.json": await keyFile() },
      chain,
      { stop: stop.signal },
    );
    const running = main([], world);
    const probes = () => chain.simulatedPayers.filter((payer) => payer === CANARY_OWNER).length;
    // Each operation alone, on the fake's one market.
    await until(() => probes() === CANARY_OPERATIONS.length, "a round of the canary's probes");
    const port = listening[0]?.port;
    let metrics = "";
    for (let i = 0; i < 100 && !/keeper_canary_rounds_total 1/.test(metrics); i += 1) {
      metrics = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
    }
    expect(metrics).toMatch(/keeper_canary_rounds_total 1/);
    expect(metrics).toMatch(/keeper_canary_operation\{operation="repay",state="runs"\} 1/);
    stop.abort();
    expect(await running).toBe(EXIT.ok);
    // The canary's probes are simulations: nothing of the owner's was sent.
    expect(chain.payers).not.toContain(CANARY_OWNER);
  });

  it("never writes an RPC's address, which holds its key", async () => {
    const chain = await testChain();
    const stop = new AbortController();
    const config = JSON.stringify({ lookupTable: TABLE, http: { port: 0 } });
    const { io: world, lines } = io({ "keeper.json": config, "key.json": await keyFile() }, chain, {
      stop: stop.signal,
    });
    // The fake's errors do not quote the address; a provider that does.
    const quoting: Io = {
      ...world,
      providers: () => [
        {
          name: "rpc1",
          rpc: new Proxy(
            {},
            {
              get: () => () => ({
                send: async () => {
                  throw new Error(`request to ${SECRET_URL} failed`);
                },
              }),
            },
          ) as never,
        },
      ],
    };
    const running = main([], quoting);
    await until(() => lines.some((line) => /RPC request failed/.test(line)), "a failed request");
    stop.abort();
    expect(await running).toBe(EXIT.ok);
    expect(lines.join("\n")).not.toMatch(/SECRET/);
    expect(lines.join("\n")).toMatch(/\[secret\]/);
  });
});

describe("the keypair file", () => {
  it("is read as solana-keygen writes it", async () => {
    const bytes = await keypairFile(3);
    expect(keypairBytes(JSON.stringify([...bytes]))).toEqual(bytes);
  });
});
