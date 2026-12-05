import { BALLAST_PROGRAM_ADDRESS, JLP_MARKET_ADDRESS, MAX_PRIORITY_PRICE } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig, readSecrets, withSecretFiles } from "../src/config.js";
import { KEY } from "./fake.js";

describe("the configuration", () => {
  it("has a default for every key", () => {
    const config = parseConfig({});
    expect(config.programAddress).toBe(BALLAST_PROGRAM_ADDRESS);
    expect(config.lookupTable).toBeNull();
    expect(config.table.market).toBe(JLP_MARKET_ADDRESS);
    expect(config.table.reserves).toHaveLength(2);
    expect(config.table.markets).toEqual([]);
    expect(config.intervals).toEqual({
      check: 30_000,
      due: 5_000,
      pending: 5_000,
      discover: 300_000,
      resend: 2_000,
      tick: 1_000,
    });
    expect(config.limits.maxPriorityPrice).toBe(MAX_PRIORITY_PRICE);
    expect(config.limits.rentBudget).toBe(2);
    expect(config.http).toEqual({ host: "127.0.0.1", port: 9464 });
    expect(config.watch).toEqual({ every: 60_000, programs: {}, multisig: null });
    expect(config.canary).toEqual({ account: null, every: 300_000, amount: 1_000_000n });
  });

  it("takes the canary's account, its round in seconds and its amount in base units", () => {
    const config = parseConfig({ canary: { account: KEY(1), every: 120, amount: 5_000 } });
    expect(config.canary).toEqual({ account: KEY(1), every: 120_000, amount: 5_000n });
  });

  it("takes durations in seconds", () => {
    const config = parseConfig({ intervals: { check: 10, due: 2.5 }, rpcTimeout: 3 });
    expect(config.intervals.check).toBe(10_000);
    expect(config.intervals.due).toBe(2_500);
    expect(config.rpcTimeout).toBe(3_000);
  });

  it.each([
    [{ intervals: { check: 61 } }, /intervals.check must be within \[5, 60\]/],
    [{ intervals: { check: 4 } }, /intervals.check/],
    [{ intervals: { check: 10, due: 11 } }, /intervals.due must be within \[1, 10\]/],
    [{ intervals: { pending: 21 } }, /intervals.pending/],
    [{ limits: { maxInFlight: 0 } }, /limits.maxInFlight/],
    [{ limits: { maxInFlight: 1.5 } }, /whole number/],
    [{ limits: { maxPriorityPrice: "5" } }, /must be a number/],
    [{ http: { port: 70_000 } }, /http.port/],
    [{ http: { host: "" } }, /http.host/],
    [{ canary: { every: 59 } }, /canary.every must be within \[60, 600\]/],
    [{ canary: { every: 601 } }, /canary.every/],
    [{ canary: { amount: 999 } }, /canary.amount must be within \[1000, 1000000000\]/],
    [{ canary: { amount: 1_000_000_001 } }, /canary.amount/],
    [{ canary: { amount: 1_000.5 } }, /canary.amount must be a whole number/],
  ])("refuses a value out of its range: %j", (json, message) => {
    expect(() => parseConfig(json)).toThrow(message);
  });

  it.each([
    [{ checkk: 5 }, /unknown key "checkk"/],
    [{ intervals: { chek: 5 } }, /intervals has an unknown key "chek"/],
    [{ table: { reserve: [] } }, /table has an unknown key "reserve"/],
    [{ canary: { acount: KEY(1) } }, /canary has an unknown key "acount"/],
  ])("refuses a key it does not know: %j", (json, message) => {
    expect(() => parseConfig(json)).toThrow(message);
  });

  it("refuses what is not an address where one is", () => {
    expect(() => parseConfig({ lookupTable: "not-an-address" })).toThrow(/lookupTable must be/);
    expect(() => parseConfig({ canary: { account: "nope" } })).toThrow(/canary.account must be/);
    expect(() => parseConfig({ table: { markets: [KEY(1), 5] } })).toThrow(/table.markets\[1\]/);
    expect(() => parseConfig({ table: { reserves: Array(9).fill(KEY(1)) } })).toThrow(/at most 8/);
  });

  it("refuses what is not an object", () => {
    expect(() => parseConfig([])).toThrow(ConfigError);
    expect(() => parseConfig({ limits: 5 })).toThrow(/limits must be an object/);
  });
});

describe("the secrets", () => {
  const env = {
    KEEPER_RPC_URLS: "https://a.example/?key=1, https://b.example",
    KEEPER_KEYPAIR: "k.json",
  };

  it("are the providers, in order, and the keypair's path", () => {
    expect(readSecrets(env)).toEqual({
      rpcUrls: ["https://a.example/?key=1", "https://b.example"],
      keypairPath: "k.json",
    });
  });

  it("allow plain http only to this machine", () => {
    expect(readSecrets({ ...env, KEEPER_RPC_URLS: "http://127.0.0.1:8899" }).rpcUrls).toHaveLength(
      1,
    );
    expect(() => readSecrets({ ...env, KEEPER_RPC_URLS: "http://rpc.example/?key=1" })).toThrow(
      /provider 1 must be an https address/,
    );
  });

  it("are never repeated in an error", () => {
    for (const urls of ["https://ok.example,not a url?key=SECRET", "http://rpc.example/SECRET"]) {
      try {
        readSecrets({ ...env, KEEPER_RPC_URLS: urls });
        expect.unreachable();
      } catch (error) {
        expect(String(error)).not.toMatch(/SECRET/);
      }
    }
  });

  it("are required", () => {
    expect(() => readSecrets({ KEEPER_KEYPAIR: "k.json" })).toThrow(/KEEPER_RPC_URLS is not set/);
    expect(() => readSecrets({ KEEPER_RPC_URLS: "https://a.example" })).toThrow(
      /KEEPER_KEYPAIR is not set/,
    );
  });
});

describe("the secrets in files", () => {
  const files: Record<string, string> = {
    "/run/secrets/rpc": "https://a.example/?key=1\nhttps://b.example\n",
    "/run/secrets/empty": " \n",
  };
  const read = async (path: string) => {
    const found = files[path];
    if (found === undefined) {
      throw new ConfigError(`the file of RPC addresses was not read from ${path}`);
    }
    return found;
  };

  it("give the providers by line, as a secret manager mounts them", async () => {
    const env = await withSecretFiles(
      { KEEPER_RPC_URLS_FILE: "/run/secrets/rpc", KEEPER_KEYPAIR: "k.json" },
      read,
    );
    expect(readSecrets(env)).toEqual({
      rpcUrls: ["https://a.example/?key=1", "https://b.example"],
      keypairPath: "k.json",
    });
  });

  it("leave the environment as it is without a file", async () => {
    const env = { KEEPER_RPC_URLS: "https://a.example", KEEPER_KEYPAIR: "k.json" };
    expect(await withSecretFiles(env, read)).toBe(env);
  });

  it("are one source, not two", async () => {
    await expect(
      withSecretFiles(
        { KEEPER_RPC_URLS: "https://a.example", KEEPER_RPC_URLS_FILE: "/run/secrets/rpc" },
        read,
      ),
    ).rejects.toThrow(/both set/);
  });

  it("refuse a file that is missing or empty, and name only its path", async () => {
    await expect(withSecretFiles({ KEEPER_RPC_URLS_FILE: "/nowhere" }, read)).rejects.toThrow(
      /was not read from \/nowhere/,
    );
    await expect(
      withSecretFiles({ KEEPER_RPC_URLS_FILE: "/run/secrets/empty" }, read),
    ).rejects.toThrow(/\/run\/secrets\/empty holds no RPC address/);
  });
});

describe("the example configuration", () => {
  it("is one the keeper accepts, with the defaults", async () => {
    const { readFile } = await import("node:fs/promises");
    const example = JSON.parse(
      await readFile(new URL("../keeper.example.json", import.meta.url), "utf8"),
    );
    expect(parseConfig(example)).toEqual(parseConfig({}));
  });
});
