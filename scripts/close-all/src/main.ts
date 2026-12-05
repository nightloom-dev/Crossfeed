/**
 * The CLI's process: `node dist/main.js <plan | run> …` (`cli.ts`). Stopping it at any point
 * is safe: every step leaves the account whole, and a later run resumes from the chain.
 */
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { main } from "./cli.js";

/** Asks on the terminal; without one, answers no, so that a pipe never says yes for the owner. */
async function ask(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    process.stdout.write(
      `${question} No: there is no terminal to answer on; --yes sends without asking.\n`,
    );
    return false;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await terminal.question(`${question} [y/N] `)).trim());
  } finally {
    terminal.close();
  }
}

process.exitCode = await main(process.argv.slice(2), {
  readFile: (path) => readFile(path, "utf8"),
  write: (line) => process.stdout.write(`${line}\n`),
  ask,
  sleep: (ms) => delay(ms),
});
