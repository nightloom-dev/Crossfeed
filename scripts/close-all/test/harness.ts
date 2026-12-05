/**
 * What the tests share: an owner with a Ballast account on a fake chain, and the run or the
 * command line driven against it, with what they print and ask recorded. A sleep moves the
 * chain on, a slot each 400 milliseconds, so that waiting has the effect it has on mainnet.
 */
import type { Address } from "@solana/kit";
import { Chain } from "../src/chain.js";
import { type Io, main } from "../src/cli.js";
import { read } from "../src/reading.js";
import { closeAll, type Outcome, type RunOptions } from "../src/run.js";
import type { Signer } from "../src/signer.js";
import {
  FakeChain,
  keypairFile,
  type Opened,
  openAccount,
  type Setup,
  testSigner,
} from "./fake.js";

/** The seed of the owner's key in every test. */
export const OWNER_SEED = 7;

export interface Scene {
  readonly chain: FakeChain;
  readonly signer: Signer;
  readonly opened: Opened;
}

/** A fake chain holding a Ballast account of the owner's, as `setup` says. */
export async function scene(
  setup: Omit<Setup, "owner"> = {},
  prepare: (chain: FakeChain) => Promise<void> | void = () => {},
): Promise<Scene> {
  const chain = new FakeChain();
  await prepare(chain);
  const signer = await testSigner(OWNER_SEED);
  const opened = await openAccount(chain, { owner: signer, ...setup });
  return { chain, signer, opened };
}

/** What a run or a command printed and asked. */
export interface Recorded {
  readonly lines: string[];
  readonly questions: string[];
}

/** The world outside the run: lines and questions recorded, answers given in order, sleeps moving the chain. */
export function io(
  chain: FakeChain,
  answers: boolean[] = [],
  onSleep: (ms: number) => void = () => {},
): Io & Recorded {
  const lines: string[] = [];
  const questions: string[] = [];
  return {
    lines,
    questions,
    write: (line) => {
      lines.push(line);
    },
    ask: async (question) => {
      questions.push(question);
      return answers.shift() ?? false;
    },
    sleep: async (ms) => {
      chain.advance(BigInt(Math.ceil(ms / 400)));
      onSleep(ms);
    },
    readFile: async (path) => {
      if (path === "owner.json") {
        return JSON.stringify([...(await keypairFile(OWNER_SEED))]);
      }
      throw new Error(`ENOENT: no such file, open '${path}'`);
    },
    rpc: () => chain.rpc(),
  };
}

/** Runs close-all on the scene's account, sending without asking unless told otherwise. */
export async function run(
  { chain, signer, opened }: Scene,
  options: Partial<RunOptions> = {},
  answers: boolean[] = [],
  onSleep?: (ms: number) => void,
): Promise<Recorded & { readonly outcome: Outcome }> {
  const world = io(chain, answers, onSleep);
  const outcome = await closeAll(
    new Chain(chain.rpc()),
    signer,
    opened.address,
    { yes: true, wait: 300_000, maxPriorityPrice: 50_000n, ...options },
    world,
  );
  return { outcome, lines: world.lines, questions: world.questions };
}

/** Runs the command line against the scene's chain. */
export async function command(
  chain: FakeChain,
  argv: readonly string[],
  answers: boolean[] = [],
): Promise<Recorded & { readonly code: number }> {
  const world = io(chain, answers);
  const code = await main(argv, world);
  return { code, lines: world.lines, questions: world.questions };
}

/** One reading of the scene's account, as the run reads it. */
export function reading({ chain, signer, opened }: Scene, address: Address = opened.address) {
  return read(new Chain(chain.rpc()), signer.address, address);
}
