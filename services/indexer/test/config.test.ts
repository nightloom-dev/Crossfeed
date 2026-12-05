/** The configuration and its one secret (ADR 0017, "Operation"). */
import { BALLAST_PROGRAM_ADDRESS, EVENT_AUTHORITY_ADDRESS } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  eventAuthorityOf,
  parseConfig,
  readRpcUrls,
  withSecretFiles,
} from "../src/config.js";
import { jsonLog } from "../src/log.js";

describe("parseConfig", () => {
  it("gives every key a default", () => {
    expect(parseConfig({})).toEqual({
      programAddress: BALLAST_PROGRAM_ADDRESS,
      database: "data/indexer.sqlite",
      poll: 10_000,
      limits: { pageSize: 1_000, fetchAtOnce: 4 },
      staleAfter: 300_000,
      http: { host: "127.0.0.1", port: 8_080, allowOrigin: "*" },
      rpcTimeout: 10_000,
    });
  });

  it("reads the example configuration in the repository", async () => {
    const { readFileSync } = await import("node:fs");
    const example = JSON.parse(
      readFileSync(new URL("../indexer.example.json", import.meta.url), "utf8"),
    ) as unknown;
    expect(parseConfig(example).http.port).toBe(8_080);
  });

  it("takes seconds and gives milliseconds", () => {
    const config = parseConfig({ poll: 2.5, staleAfter: 60, rpcTimeout: 3 });
    expect(config).toMatchObject({ poll: 2_500, staleAfter: 60_000, rpcTimeout: 3_000 });
  });

  it("sends no origin header when allowOrigin is null", () => {
    expect(parseConfig({ http: { allowOrigin: null } }).http.allowOrigin).toBeNull();
    expect(parseConfig({ http: { allowOrigin: "https://app.example" } }).http.allowOrigin).toBe(
      "https://app.example",
    );
  });

  it.each([
    [[], "the configuration must be an object"],
    [{ pol: 10 }, 'the configuration has an unknown key "pol"'],
    [{ limits: { pagesize: 5 } }, 'limits has an unknown key "pagesize"'],
    [{ poll: 0 }, "poll must be within [1, 300], got 0"],
    [{ poll: "10" }, "poll must be a number"],
    [{ limits: { pageSize: 1_001 } }, "limits.pageSize must be within [1, 1000], got 1001"],
    [{ limits: { fetchAtOnce: 1.5 } }, "limits.fetchAtOnce must be a whole number, got 1.5"],
    [{ poll: 60, staleAfter: 120 }, "staleAfter must be within [180, 86400], got 120"],
    [{ http: { port: 70_000 } }, "http.port must be within [0, 65535], got 70000"],
    [{ http: { allowOrigin: "" } }, 'http.allowOrigin must be an origin, "*" or null'],
    [{ programAddress: "not an address" }, "programAddress must be a base58 address"],
    [{ database: "" }, "database must be a non-empty string"],
  ])("refuses %j", (json, message) => {
    expect(() => parseConfig(json)).toThrow(ConfigError);
    expect(() => parseConfig(json)).toThrow(message);
  });
});

describe("eventAuthorityOf", () => {
  it("gives the SDK's event authority for the program", async () => {
    expect(await eventAuthorityOf(BALLAST_PROGRAM_ADDRESS)).toBe(EVENT_AUTHORITY_ADDRESS);
  });
});

describe("the RPC addresses", () => {
  const secret = "https://rpc.example/?api-key=SECRET123";

  it("reads them in order, by commas or lines", () => {
    expect(
      readRpcUrls({ INDEXER_RPC_URLS: `${secret}, https://b.example\nhttp://127.0.0.1:8899\n` }),
    ).toEqual([secret, "https://b.example", "http://127.0.0.1:8899"]);
  });

  it("refuses none, and plain http off this machine, without repeating an address", () => {
    expect(() => readRpcUrls({})).toThrow(ConfigError);
    for (const urls of [`${secret},http://rpc.example/?api-key=SECRET123`, "SECRET123"]) {
      let message = "";
      try {
        readRpcUrls({ INDEXER_RPC_URLS: urls });
      } catch (error) {
        message = error instanceof Error ? error.message : "";
      }
      expect(message).toMatch(/provider \d/);
      expect(message).not.toContain("SECRET123");
    }
  });

  it("reads them from the file INDEXER_RPC_URLS_FILE names", async () => {
    const files: Record<string, string> = { "/run/secrets/rpc": `${secret}\n` };
    const read = async (path: string) => files[path] ?? "";
    const env = await withSecretFiles({ INDEXER_RPC_URLS_FILE: "/run/secrets/rpc" }, read);
    expect(readRpcUrls(env)).toEqual([secret]);
    await expect(
      withSecretFiles(
        { INDEXER_RPC_URLS_FILE: "/run/secrets/rpc", INDEXER_RPC_URLS: secret },
        read,
      ),
    ).rejects.toThrow("both set");
    await expect(withSecretFiles({ INDEXER_RPC_URLS_FILE: "/empty" }, read)).rejects.toThrow(
      "holds no RPC address",
    );
    expect(await withSecretFiles({ INDEXER_RPC_URLS: secret }, read)).toEqual({
      INDEXER_RPC_URLS: secret,
    });
  });

  it("never appear in a log line, whatever quotes them", () => {
    const lines: string[] = [];
    const log = jsonLog(
      [secret],
      (line) => lines.push(line),
      () => new Date(0),
    );
    log.error("failed", { error: new Error(`fetch ${secret} failed`), url: secret, n: 5n });
    expect(lines[0]).not.toContain("SECRET123");
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({
      time: "1970-01-01T00:00:00.000Z",
      level: "error",
      message: "failed",
      error: "fetch [secret] failed",
      url: "[secret]",
      n: "5",
    });
  });
});
