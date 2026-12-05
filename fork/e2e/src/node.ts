/**
 * The fork's JSON-RPC node (ADR 0018) as a child process: `ballast-fork-rpc` on a free port of
 * loopback, with the program's SBF build deployed at the address the program declares.
 *
 * It needs the mainnet snapshot (`make fork-snapshot`) and the build (`make sbf`), which are
 * fetched and built, never committed: without them the tests skip.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** The repository's root. */
export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** How long the node may take to load the snapshot and start answering. */
const START_TIMEOUT = 120_000;

/** The snapshot's directory: `BALLAST_FORK_SNAPSHOT`, as the node reads it, or the default. */
function snapshotDir(): string {
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  return process.env["BALLAST_FORK_SNAPSHOT"] ?? path.join(ROOT, "fork/snapshot");
}

/** The program's build: `BALLAST_PROGRAM_SO`, as the fork's Rust tests read it, or `make sbf`'s. */
export function programPath(): string {
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  return process.env["BALLAST_PROGRAM_SO"] ?? path.join(ROOT, "target/deploy/ballast_program.so");
}

/** What the node needs and this machine lacks, with how to get it; empty when nothing. */
export function missing(): string[] {
  const manifest = path.join(snapshotDir(), "manifest.json");
  return [
    ...(existsSync(manifest) ? [] : [`the mainnet snapshot (${manifest}): make fork-snapshot`]),
    ...(existsSync(programPath()) ? [] : [`the program's build (${programPath()}): make sbf`]),
  ];
}

/**
 * The address the program declares, as the Makefile reads it: the node deploys the build
 * there, so that a client whose address differs from the program's fails here.
 */
export function declaredProgramId(): string {
  const source = readFileSync(path.join(ROOT, "programs/ballast/src/lib.rs"), "utf8");
  const found = /declare_id!\("([1-9A-HJ-NP-Za-km-z]+)"\)/.exec(source)?.[1];
  if (found === undefined) {
    throw new Error("programs/ballast/src/lib.rs declares no program id");
  }
  return found;
}

/** Builds the node once; cargo does nothing when it is up to date. */
export function buildNode(): string {
  execFileSync(
    "cargo",
    ["build", "--package", "ballast-fork", "--locked", "--bin", "ballast-fork-rpc"],
    {
      cwd: ROOT,
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  const target = process.env["CARGO_TARGET_DIR"] ?? path.join(ROOT, "target");
  return path.join(target, "debug", "ballast-fork-rpc");
}

/** A running node: its address, and how to stop it. */
export interface RunningNode {
  readonly url: string;
  stop(): Promise<void>;
}

/** Starts the node at `binary`, and resolves once it says it listens. */
export function startNode(binary: string): Promise<RunningNode> {
  const child = spawn(
    binary,
    ["--port", "0", "--deploy", `${declaredProgramId()}=${programPath()}`],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  const errors: string[] = [];
  createInterface({ input: child.stderr }).on("line", (line) => {
    errors.push(line);
  });
  return new Promise<RunningNode>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`the node did not listen within ${START_TIMEOUT / 1_000} s`));
    }, START_TIMEOUT);
    const failed = (why: string) => {
      clearTimeout(timer);
      reject(new Error(`the node did not start: ${why}\n${errors.join("\n")}`));
    };
    child.once("error", (error) => failed(error.message));
    child.once("exit", (code, signal) => failed(`it exited (${signal ?? code})`));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const url = /^listening on (http:\/\/\S+)$/.exec(line)?.[1];
      if (url !== undefined) {
        clearTimeout(timer);
        child.removeAllListeners("exit");
        resolve({ url, stop: () => stop(child) });
      }
    });
  });
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
  });
}
