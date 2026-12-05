/**
 * The keeper's process: `node dist/main.js [run | table]` (`cli.ts`). It stops on SIGINT or
 * SIGTERM, after the transactions it sent have landed or expired, 30 seconds at most: once
 * `main` returns, the process exits, though a transaction still waits to land.
 */
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { main } from "./cli.js";

const stopping = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => stopping.abort());
}

const code = await main(process.argv.slice(2), {
  env: process.env,
  readFile: (path) => readFile(path, "utf8"),
  write: (line) => process.stdout.write(`${line}\n`),
  now: () => Date.now(),
  sleep: (ms, signal) =>
    delay(ms, undefined, signal === undefined ? {} : { signal }).catch(() => undefined),
  stop: stopping.signal,
});
// After the log's last line is written: a pipe may still hold it.
process.stdout.write("", () => process.exit(code));
