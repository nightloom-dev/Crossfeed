/**
 * The commands (ADR 0013, "Shape"):
 *
 * - `plan` reads the account and prints what it holds, part by part, and the next step with
 *   its simulation. It needs only the owner's address, and sends nothing.
 * - `run` closes everything with the owner's key, one transaction at a time, asking before
 *   each unless given `--yes`.
 *
 * Everything the commands touch outside the process comes through {@link Io}, so the tests
 * run them against a fake chain.
 */
import { findBallastAccountAddress, MAX_PRIORITY_PRICE } from "@ballast/sdk";
import { type Address, createSolanaRpc, isAddress } from "@solana/kit";
import { Chain, type SolanaRpc, WalletError } from "./chain.js";
import { describe, tokens } from "./format.js";
import { VenueDataError } from "./hawkeye.js";
import { plan } from "./plan.js";
import { NoAccount, read } from "./reading.js";
import { describeReading, leftovers } from "./report.js";
import { choose, closeAll, EXIT, type RunIo, walletShort } from "./run.js";
import { KeypairError, keypairBytes, type Signer, signerFromBytes } from "./signer.js";

/** What the commands use of the world outside the process. */
export interface Io extends RunIo {
  readonly readFile: (path: string) => Promise<string>;
  /** The RPC at `url`: a real one unless a test gives its own. */
  readonly rpc?: (url: string) => SolanaRpc;
}

/** The public RPC of Solana's mainnet, used unless the owner names another. */
export const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
/** How long a run waits in a row on Phoenix or the payout window, by default, in seconds. */
export const DEFAULT_WAIT_SECONDS = 300;

export const USAGE = `usage:
  close-all plan (--owner <address> | --keypair <file>) [options]
  close-all run --keypair <file> [options]

plan prints what the Ballast account holds and the next step, and sends nothing.
run closes everything, one transaction at a time, into the owner's wallet.

options:
  --url <rpc>                   the RPC to read and send through (default: ${DEFAULT_RPC_URL})
  --index <n>                   which of the owner's Ballast accounts (default: 0)
  --yes                         send without asking before each transaction
  --top-up                      top up a repayment the account cannot make alone from your USDC
  --no-top-up                   never: repay what the account holds, and stop
  --slippage <bps>              a reduction's worst price from the index (default: the account's)
  --wait <seconds>              how long to wait in a row on Phoenix (default: ${DEFAULT_WAIT_SECONDS})
  --max-priority-price <µlam>   the most priority fee per compute unit (default: ${MAX_PRIORITY_PRICE})

exit codes: 0 done, 1 failed, 2 usage, 3 waiting or needs you; run again to resume.`;

/** A command line the CLI cannot run. */
export class UsageError extends Error {
  override readonly name = "UsageError";
}

interface Args {
  readonly command: "plan" | "run" | "help";
  readonly url: string;
  readonly owner?: Address;
  readonly keypair?: string;
  readonly index: number;
  readonly yes: boolean;
  readonly topUp?: boolean;
  readonly slippage?: number;
  /** In milliseconds. */
  readonly wait: number;
  readonly maxPriorityPrice: bigint;
}

/** Runs the command in `argv` and resolves with the process's exit code. */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  let args: Args;
  try {
    args = parse(argv);
  } catch (error) {
    io.write(`close-all: ${describe(error)}`);
    io.write(USAGE);
    return EXIT.usage;
  }
  if (args.command === "help") {
    io.write(USAGE);
    return EXIT.done;
  }
  try {
    const chain = new Chain((io.rpc ?? ((url) => createSolanaRpc(url) as SolanaRpc))(args.url));
    let signer: Signer | null = null;
    if (args.keypair !== undefined) {
      signer = await signerFromBytes(keypairBytes(await readText(io, args.keypair)));
      if (args.owner !== undefined && args.owner !== signer.address) {
        throw new UsageError(
          `--owner ${args.owner} is not the keypair's address, ${signer.address}`,
        );
      }
    }
    const owner = signer?.address ?? args.owner;
    if (owner === undefined) {
      throw new UsageError("plan needs the owner: --owner <address>, or --keypair <file>");
    }
    const { address } = await findBallastAccountAddress(owner, args.index);
    if (args.command === "plan") {
      return await planCommand(chain, owner, address, args, io);
    }
    if (signer === null) {
      throw new UsageError("run needs the owner's key: --keypair <file>");
    }
    const outcome = await closeAll(
      chain,
      signer,
      address,
      {
        yes: args.yes,
        wait: args.wait,
        maxPriorityPrice: args.maxPriorityPrice,
        ...(args.slippage === undefined ? {} : { slippage: args.slippage }),
        // Asked when it is needed, unless the owner said not to ask anything.
        ...(args.topUp === undefined ? (args.yes ? { topUp: false } : {}) : { topUp: args.topUp }),
      },
      io,
    );
    io.write(
      outcome.code === EXIT.done ? "close-all is done." : `close-all stopped: ${outcome.reason}`,
    );
    return outcome.code;
  } catch (error) {
    if (
      error instanceof UsageError ||
      error instanceof KeypairError ||
      error instanceof NoAccount
    ) {
      io.write(`close-all: ${error.message}`);
      return EXIT.usage;
    }
    if (error instanceof WalletError) {
      io.write(`close-all stopped: ${error.message}`);
      return EXIT.owner;
    }
    const what =
      error instanceof VenueDataError ? "a venue answered what it does not read" : "failed";
    io.write(`close-all ${what}: ${describe(error)}`);
    return EXIT.failed;
  }
}

/** Prints the account part by part, and what the next step would be. Sends nothing. */
async function planCommand(
  chain: Chain,
  owner: Address,
  address: Address,
  args: Args,
  io: Io,
): Promise<number> {
  const reading = await read(chain, owner, address);
  describeReading(reading).forEach((line) => {
    io.write(line);
  });
  const planned = plan(reading, {
    ...(args.slippage === undefined ? {} : { slippage: args.slippage }),
    ...(args.topUp === undefined ? {} : { topUp: args.topUp }),
  });
  const choice = await choose(chain, owner, planned.steps);
  const labels = (units: readonly { readonly label: string }[]) =>
    units.forEach((unit) => {
      io.write(`    - ${unit.label}`);
    });
  for (const skip of choice.skipped) {
    io.write(`Not now, and close-all goes on without it: ${describe(skip.simulated.error)}`);
    labels(skip.units);
  }
  if (choice.kind === "go") {
    io.write(
      `Next (${choice.step.phase}): one transaction, which passes in simulation, using ${choice.computeUnits} compute units:`,
    );
    labels(choice.units);
    return EXIT.done;
  }
  if (choice.kind === "failed") {
    const short = walletShort(
      choice.simulated,
      choice.units.flatMap((unit) => unit.instructions),
    );
    io.write(
      short === undefined
        ? `Next (${choice.step.phase}) would fail: ${describe(choice.simulated.error)}`
        : `Next (${choice.step.phase}) needs SOL in your wallet ${owner} ${short === "fee" ? "for its fee" : "for the rent of the token accounts it creates, or for its own rent"}, which it has too little of (${describe(choice.simulated.error)}):`,
    );
    labels(choice.units);
    return EXIT.done;
  }
  const { end } = planned;
  switch (end.kind) {
    case "done":
      io.write("Nothing is left that close-all moves.");
      leftovers(reading).forEach((line) => {
        io.write(`  - ${line}`);
      });
      break;
    case "wait":
      io.write(`Next: wait, as ${end.reason}.`);
      break;
    case "stop":
      io.write(`Next: you must act: ${end.reason}.`);
      break;
    case "topUp":
      io.write(
        `Next: the account holds ${tokens(end.held, end.mint)} of its debt of ${tokens(end.debt, end.mint)}. Run with --top-up to send ${tokens(end.shortfall, end.mint)} from your wallet, which holds ${tokens(end.wallet, end.mint)}, or with --no-top-up to repay what the account holds.`,
      );
  }
  return EXIT.done;
}

/** The command line, checked. Throws {@link UsageError}. */
export function parse(argv: readonly string[]): Args {
  const [command, ...rest] = argv;
  if (command === "help" || command === "--help" || command === "-h") {
    return {
      command: "help",
      url: DEFAULT_RPC_URL,
      index: 0,
      yes: false,
      wait: 0,
      maxPriorityPrice: 0n,
    };
  }
  if (command !== "plan" && command !== "run") {
    throw new UsageError(command === undefined ? "no command" : `no command ${command}`);
  }
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] as string;
    if (["--yes", "--top-up", "--no-top-up"].includes(arg)) {
      flags.add(arg);
      continue;
    }
    const takes = [
      "--url",
      "--owner",
      "--keypair",
      "--index",
      "--slippage",
      "--wait",
      "--max-priority-price",
    ];
    const value = rest[i + 1];
    if (!takes.includes(arg)) {
      throw new UsageError(`no option ${arg}`);
    }
    if (value === undefined || value.startsWith("--")) {
      throw new UsageError(`${arg} needs a value`);
    }
    if (values.has(arg)) {
      throw new UsageError(`${arg} is given twice`);
    }
    values.set(arg, value);
    i += 1;
  }
  if (flags.has("--top-up") && flags.has("--no-top-up")) {
    throw new UsageError("--top-up and --no-top-up say opposite things");
  }
  const owner = values.get("--owner");
  if (owner !== undefined && !isAddress(owner)) {
    throw new UsageError(`--owner ${owner} is not an address`);
  }
  const keypair = values.get("--keypair");
  if (command === "run" && keypair === undefined) {
    throw new UsageError("run needs the owner's key: --keypair <file>");
  }
  if (command === "plan" && keypair === undefined && owner === undefined) {
    throw new UsageError("plan needs the owner: --owner <address>, or --keypair <file>");
  }
  const slippage = values.get("--slippage");
  return {
    command,
    url: values.get("--url") ?? DEFAULT_RPC_URL,
    ...(owner === undefined ? {} : { owner }),
    ...(keypair === undefined ? {} : { keypair }),
    index: integer(values.get("--index") ?? "0", "--index", 0, 0xffff),
    yes: flags.has("--yes"),
    ...(flags.has("--top-up") ? { topUp: true } : flags.has("--no-top-up") ? { topUp: false } : {}),
    ...(slippage === undefined ? {} : { slippage: integer(slippage, "--slippage", 0, 5_000) }),
    wait: integer(values.get("--wait") ?? `${DEFAULT_WAIT_SECONDS}`, "--wait", 0, 86_400) * 1_000,
    maxPriorityPrice: BigInt(
      integer(
        values.get("--max-priority-price") ?? `${MAX_PRIORITY_PRICE}`,
        "--max-priority-price",
        0,
        10_000_000,
      ),
    ),
  };
}

function integer(text: string, option: string, min: number, max: number): number {
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new UsageError(`${option} takes a whole number from ${min} to ${max}, not ${text}`);
  }
  return value;
}

async function readText(io: Io, path: string): Promise<string> {
  try {
    return await io.readFile(path);
  } catch {
    throw new KeypairError(`the keypair file was not read from ${path}`);
  }
}
