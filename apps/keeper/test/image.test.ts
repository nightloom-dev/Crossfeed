/**
 * The keeper's image (`Dockerfile`), run as `README.md` ("Container") says: as `node`, on a
 * read-only file system, without capabilities, with its configuration and secrets in mounted
 * files; once with `docker run`, once with `compose.example.yaml`. It reads a fake RPC on this
 * machine (`--network host`) that serves a program without accounts, the lookup table and the
 * key's balance.
 *
 * `make keeper-image` builds the image and names it in `KEEPER_IMAGE`; without that, the tests
 * are skipped. They need Docker on Linux, with Compose.
 */
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getAddressDecoder, getBase64Decoder } from "@solana/kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KEY, lookupTableBytes } from "./fake.js";
import { keypairFile, TABLE } from "./harness.js";

// biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
const IMAGE = process.env["KEEPER_IMAGE"];
const EXAMPLE = fileURLToPath(new URL("../compose.example.yaml", import.meta.url));
const docker = promisify(execFile);
/** The port the image's health check asks: the configuration's default. */
const HTTP = "http://127.0.0.1:9464";
/** Stands for the API key an RPC address holds: it must never reach the log. */
const API_KEY = "IMAGESECRET";
const LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
/** The key's balance the fake RPC answers: enough, unless a test lowers it. */
const ENOUGH = 1_000_000_000;

/** A JSON-RPC server with what a keeper without accounts asks; other methods are errors. */
function fakeRpc(balance: () => number): Server {
  const table = getBase64Decoder().decode(lookupTableBytes([KEY(1), KEY(2)]));
  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case "getProgramAccounts":
        return [];
      case "getMultipleAccounts":
        return {
          context: { slot: 1_000 },
          value: (params[0] as string[]).map((address) =>
            address === TABLE
              ? {
                  data: [table, "base64"],
                  executable: false,
                  lamports: 10_000_000,
                  owner: LOOKUP_TABLE_PROGRAM,
                  rentEpoch: 0,
                  space: 120,
                }
              : null,
          ),
        };
      case "getBalance":
        return { context: { slot: 1_000 }, value: balance() };
      case "getSlot":
        return 1_000;
      default:
        return undefined;
    }
  };
  return createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      const { id, method, params } = JSON.parse(body) as {
        id: unknown;
        method: string;
        params: unknown[];
      };
      const result = answer(method, params ?? []);
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(
          result === undefined
            ? { jsonrpc: "2.0", id, error: { code: -32601, message: `${method} is not served` } }
            : { jsonrpc: "2.0", id, result },
        ),
      );
    });
  });
}

/** Docker's answer, or its failure with the exit code. */
async function inDocker(...args: string[]): Promise<{ code: number; out: string }> {
  try {
    const { stdout, stderr } = await docker("docker", args, { timeout: 120_000 });
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failed.code === "number" ? failed.code : -1,
      out: (failed.stdout ?? "") + (failed.stderr ?? ""),
    };
  }
}

async function until(check: () => Promise<boolean>, what: string, seconds = 60): Promise<void> {
  for (let i = 0; i < seconds * 4; i += 1) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${what} never happened`);
}

/** A line of the keeper's log: one JSON object. */
interface LogLine {
  readonly message?: unknown;
  readonly key?: unknown;
  readonly [field: string]: unknown;
}

/** The log's lines, parsed. */
function lines(log: string): LogLine[] {
  return log
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as LogLine);
}

/** The address of the key `keypairFile(seed)` holds: its last 32 bytes. */
async function addressOf(seed: number): Promise<string> {
  return getAddressDecoder().decode((await keypairFile(seed)).slice(32));
}

describe.skipIf(IMAGE === undefined)("the keeper's image", () => {
  const image = IMAGE ?? "";
  const name = `keeper-image-test-${process.pid}`;
  let balance = ENOUGH;
  let rpc: Server;
  let rpcUrl: string;
  let dir: string;

  /** Writes `files` under `dir`, readable by the container's user, who is not this one. */
  const write = async (files: Array<[string, string]>) => {
    for (const [file, text] of files) {
      await writeFile(join(dir, file), text, { mode: 0o644 });
    }
  };
  const keyText = async (seed: number) => JSON.stringify([...(await keypairFile(seed))]);
  const config = JSON.stringify({ lookupTable: TABLE, intervals: { check: 5, tick: 0.2 } });

  /** Compose with the example as it is, and this test's changes to it in `compose/test.yaml`. */
  const compose = (...args: string[]) =>
    inDocker(
      "compose",
      "--project-name",
      name,
      "--project-directory",
      join(dir, "compose"),
      "--file",
      EXAMPLE,
      "--file",
      join(dir, "compose", "test.yaml"),
      ...args,
    );

  beforeAll(async () => {
    rpc = fakeRpc(() => balance);
    await new Promise<void>((resolve) => rpc.listen(0, "127.0.0.1", resolve));
    const address = rpc.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    rpcUrl = `http://127.0.0.1:${port}/?api-key=${API_KEY}`;
    // The key is a test's, and the directory goes when the tests end.
    dir = await mkdtemp(join(tmpdir(), "keeper-image-"));
    await chmod(dir, 0o755);
    for (const sub of ["secrets", "compose", "compose/secrets"]) {
      await mkdir(join(dir, sub), { mode: 0o755 });
    }
    await write([
      ["keeper.json", config],
      ["secrets/rpc-urls", `${rpcUrl}\n`],
      ["secrets/keypair.json", await keyText(7)],
    ]);
  });

  afterAll(async () => {
    await inDocker("rm", "--force", name);
    if (dir !== undefined) {
      await compose("down", "--timeout", "5");
    }
    await new Promise((resolve) => rpc?.close(resolve));
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs as node, from one file, with a health check", async () => {
    const { code, out } = await inDocker(
      "image",
      "inspect",
      "--format",
      "{{.Config.User}} {{json .Config.Entrypoint}} {{json .Config.Cmd}} {{json .Config.Healthcheck.Test}}",
      image,
    );
    expect(code).toBe(0);
    expect(out).toMatch(/^node \["node","\/app\/main\.js"\] \["run"\] \["CMD","node"/);
    expect(out).toContain(`${HTTP}/health`);
  });

  it("refuses to start without its secrets, with the configuration's exit code", async () => {
    const { code, out } = await inDocker(
      "run",
      "--rm",
      "--volume",
      `${join(dir, "keeper.json")}:/config/keeper.json:ro`,
      image,
    );
    expect(code).toBe(2);
    expect(out).toMatch(/KEEPER_RPC_URLS is not set/);
  });

  it("starts from files, becomes healthy, and stops when asked", { timeout: 180_000 }, async () => {
    const started = await inDocker(
      "run",
      "--detach",
      "--name",
      name,
      "--network",
      "host",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      // The image's own health check, asked every second instead of every 30, after a
      // second instead of a minute (0 would keep the image's minute).
      "--health-interval",
      "1s",
      "--health-start-period",
      "1s",
      "--volume",
      `${join(dir, "keeper.json")}:/config/keeper.json:ro`,
      "--volume",
      `${join(dir, "secrets")}:/run/secrets:ro`,
      "--env",
      "KEEPER_RPC_URLS_FILE=/run/secrets/rpc-urls",
      "--env",
      "KEEPER_KEYPAIR=/run/secrets/keypair.json",
      image,
    );
    expect(started.code, started.out).toBe(0);
    const health = async () =>
      (await inDocker("inspect", "--format", "{{.State.Health.Status}}", name)).out.trim();
    await until(async () => (await health()) === "healthy", "a healthy keeper");

    const answer = await fetch(`${HTTP}/health`);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ ok: true, accounts: 0 });
    expect(await (await fetch(`${HTTP}/metrics`)).text()).toMatch(/^keeper_ticks_total \d+$/m);

    // The user and the file system the process sees.
    const inside = await inDocker(
      "exec",
      name,
      "node",
      "-e",
      "try { require('fs').writeFileSync('/app/main.js', '') } catch (e) { console.log(process.getuid(), e.code) }",
    );
    expect(inside.out.trim()).toBe("1000 EROFS");

    // Nothing is in flight: the keeper stops at once, long before Docker would kill it.
    const asked = Date.now();
    const stopped = await inDocker("stop", "--time", "40", name);
    expect(stopped.code, stopped.out).toBe(0);
    expect(Date.now() - asked).toBeLessThan(10_000);
    const exit = await inDocker("inspect", "--format", "{{.State.ExitCode}}", name);
    expect(exit.out.trim()).toBe("0");
    const logs = (await inDocker("logs", name)).out;
    expect(logs).toMatch(/"the keeper started"/);
    expect(logs).toMatch(/"accounts listed"/);
    expect(logs).toMatch(/"the keeper stopped"/);
    expect(logs).not.toContain(API_KEY);
  });

  it("runs under Compose as compose.example.yaml says: a provider down, a new key, a low balance", {
    timeout: 180_000,
  }, async () => {
    // The example's files, in a directory of their own. The first provider refuses every
    // connection: the keeper reads from the second.
    await write([
      ["compose/keeper.json", config],
      ["compose/secrets/rpc-urls", `http://127.0.0.1:1/\n${rpcUrl}\n`],
      ["compose/secrets/keypair.json", await keyText(7)],
      // The fake RPC is on this machine's loopback: the host's network, so no port to
      // publish. The image's health check every second, after a second: failures in its
      // start period do not count, and 0s would keep the image's minute.
      [
        "compose/test.yaml",
        [
          "services:",
          "  keeper:",
          `    image: ${image}`,
          "    network_mode: host",
          "    ports: !reset []",
          "    healthcheck:",
          "      interval: 1s",
          "      start_period: 1s",
          "",
        ].join("\n"),
      ],
    ]);
    const up = await compose("up", "--detach", "--wait", "--wait-timeout", "60");
    expect(up.code, up.out).toBe(0);
    const health = await fetch(`${HTTP}/health`);
    expect(health.status).toBe(200);
    const metrics = await (await fetch(`${HTTP}/metrics`)).text();
    expect(metrics).toMatch(/^keeper_rpc_errors_total\{provider="rpc1"\} [1-9]\d*$/m);
    expect(metrics).toMatch(/^keeper_rpc_errors_total\{provider="rpc2"\} 0$/m);

    // The runbook's rotation (README.md, "The key"): a new key's file, and a restart. The
    // new key is low on SOL: the keeper says so, and Docker sees it unhealthy.
    balance = 1_000;
    await write([["compose/secrets/keypair.json", await keyText(8)]]);
    const restarted = await compose("restart", "keeper");
    expect(restarted.code, restarted.out).toBe(0);
    const id = (await compose("ps", "--quiet", "keeper")).out.trim();
    const state = async () =>
      (await inDocker("inspect", "--format", "{{.State.Health.Status}}", id)).out.trim();
    await until(async () => (await state()) === "unhealthy", "an unhealthy keeper");
    const low = await fetch(`${HTTP}/health`);
    expect(low.status).toBe(503);
    expect(await low.json()).toMatchObject({ ok: false, reasons: ["the key holds 1000 lamports"] });

    const stopped = await compose("stop", "keeper");
    expect(stopped.code, stopped.out).toBe(0);
    expect((await inDocker("inspect", "--format", "{{.State.ExitCode}}", id)).out.trim()).toBe("0");
    const log = (await compose("logs", "--no-log-prefix", "keeper")).out;
    const started = lines(log).filter((line) => line.message === "the keeper started");
    expect(started.map((line) => line.key)).toEqual([await addressOf(7), await addressOf(8)]);
    expect(lines(log)).toContainEqual(
      expect.objectContaining({ level: "alert", kind: "lowBalance", lamports: "1000" }),
    );
    expect(log).toMatch(/"the keeper stopped"/);
    expect(log).not.toContain(API_KEY);
    balance = ENOUGH;
  });
});
