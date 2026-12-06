/**
 * The run (ADR 0013): read, plan, simulate, and send one transaction at a time, then read
 * again, until nothing is left, the run waits too long, or the owner must act. Every step is
 * safe to stop after, and a later run resumes from what the chain shows.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  compile,
  MAX_COMPUTE_UNITS,
  ranOutOfCompute,
  unitLimit,
} from "@ballast/sdk";
import {
  type Address,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Instruction,
  type Signature,
} from "@solana/kit";
import {
  type Chain,
  decodeTokenAccount,
  payerCannotPay,
  SIMULATION_LIFETIME,
  type Simulated,
} from "./chain.js";
import { describe, tokens } from "./format.js";
import { type Phase, type Plan, type PlanOptions, plan, type Step, type Unit } from "./plan.js";
import { read } from "./reading.js";
import { describeReading, leftovers } from "./report.js";
import type { Signer } from "./signer.js";

/** How the process ends. */
export const EXIT = {
  /** Nothing is left that close-all moves; or, for `plan`, the plan is printed. */
  done: 0,
  /** Something failed: the RPC, a venue's data, or a step, again and again. */
  failed: 1,
  /** The command line or the keypair is wrong, or there is no such account. */
  usage: 2,
  /** The run waits on Phoenix or the payout window longer than allowed, or needs the owner. */
  owner: 3,
} as const;

export interface Outcome {
  readonly code: (typeof EXIT)[keyof typeof EXIT];
  readonly reason: string;
}

/** What the run uses of the world outside it. */
export interface RunIo {
  readonly write: (line: string) => void;
  /** Asks the owner a yes-or-no question; `false` unless they answer yes. */
  readonly ask: (question: string) => Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  /** The phase of the next transaction, just before the run asks about it (the site's steps). */
  readonly next?: (phase: Phase) => void;
  /** A transaction of `phase` landed. */
  readonly landed?: (phase: Phase, signature: string) => void;
}

export interface RunOptions {
  /** Send without asking before each transaction. */
  readonly yes: boolean;
  /** The longest the run waits in a row on Phoenix or the payout window, in milliseconds. */
  readonly wait: number;
  /** The most the priority fee may be, in micro-lamports per compute unit. */
  readonly maxPriorityPrice: bigint;
  readonly slippage?: number;
  readonly topUp?: boolean;
}

/** The most a transaction takes in wire bytes. */
export const MAX_TRANSACTION_SIZE = 1_232;
/** Failed simulations or landings in a row before the run gives up. */
export const MAX_FAILURES = 3;
/** How long the run pauses after a failure before it reads again. */
export const RETRY_MS = 2_000;

/** What a look at the steps found. */
export type Choice =
  | Go
  /** No step goes, and one failed in simulation, otherwise than by waiting: the first that did. */
  | Failure
  /** No step can go now. */
  | { readonly kind: "none" };

/** The first step that goes: the units of it that fit in one transaction. */
export interface Go {
  readonly kind: "go";
  readonly step: Step;
  readonly units: readonly Unit[];
  readonly instructions: readonly Instruction[];
  /** The compute units its simulation used. */
  readonly computeUnits: number;
}

/** A step's try that failed in simulation, otherwise than by waiting. */
export interface Failure {
  readonly kind: "failed";
  readonly step: Step;
  readonly units: readonly Unit[];
  readonly simulated: Simulated;
}

/** What a look at the steps found, and the optional steps' failures it went on past. */
export type Looked = Choice & { readonly skipped: readonly Failure[] };

/**
 * Simulates the steps' tries in order, `payer` paying, and returns the first that goes; if none
 * does, the first failure of a step that is not optional, if any. A failure does not end the
 * look: a later try of the step is another way to take it, and the planner puts after a
 * step only steps that are safe to send whatever became of it (`Plan`). A failure of the
 * payer's ends it, since every transaction would fail alike. A try that runs out of compute
 * is tried lighter first (`lighter`). Throws only if the RPC does.
 */
export async function choose(
  chain: Chain,
  payer: Address,
  steps: readonly Step[],
): Promise<Looked> {
  let failed: Failure | undefined;
  const skipped: Failure[] = [];
  for (const step of steps) {
    for (const attempt of step.tries) {
      const units = pack(payer, attempt.units);
      const instructions = units.flatMap((unit) => unit.instructions);
      const simulated = await chain.simulate(
        payer,
        instructions,
        attempt.expect === undefined ? [] : [attempt.expect.account],
      );
      if (!simulated.ok) {
        const refusal = simulated.programError?.name;
        if (refusal !== undefined && attempt.notYet?.includes(refusal)) {
          continue;
        }
        const code = refusal === undefined ? customCode(simulated.error) : undefined;
        if (code !== undefined && attempt.venueNotYet?.includes(code)) {
          continue;
        }
        let failure: Failure = { kind: "failed", step, units, simulated };
        if (attempt.expect === undefined && ranOutOfCompute(simulated)) {
          const instead = await lighter(chain, payer, failure);
          if (instead.kind === "go") {
            return { ...instead, skipped };
          }
          failure = instead;
        }
        if (
          walletShort(
            failure.simulated,
            failure.units.flatMap((unit) => unit.instructions),
          ) !== undefined
        ) {
          return { ...failure, skipped };
        }
        if (step.optional === true) {
          skipped.push(failure);
        } else {
          failed ??= failure;
        }
        continue;
      }
      if (attempt.expect !== undefined) {
        const after = simulated.accounts[0];
        const held =
          after === null || after === undefined
            ? null
            : decodeTokenAccount(attempt.expect.account, after);
        if ((held?.amount ?? 0n) < attempt.expect.atLeast) {
          continue;
        }
      }
      return { kind: "go", step, units, instructions, computeUnits: simulated.units, skipped };
    }
  }
  return failed === undefined ? { kind: "none", skipped } : { ...failed, skipped };
}

/**
 * For a try that ran out of compute, `failure` (T-87): its first unit alone, if others were
 * packed with it, since units that each fit may not fit together; and, if that alone runs out
 * too, the uncross crank the planner gave it, in its place. The first of them that goes; if
 * none does, the failure of the last one simulated. A try that must leave an account holding
 * something is not tried lighter: its expectation is of all its units.
 */
async function lighter(chain: Chain, payer: Address, failure: Failure): Promise<Go | Failure> {
  const { step, units } = failure;
  const [first] = units;
  if (first === undefined) {
    return failure;
  }
  let last = failure;
  if (units.length > 1) {
    const alone = await chain.simulate(payer, first.instructions);
    if (alone.ok) {
      return {
        kind: "go",
        step,
        units: [first],
        instructions: first.instructions,
        computeUnits: alone.units,
      };
    }
    last = { kind: "failed", step, units: [first], simulated: alone };
    if (!ranOutOfCompute(alone)) {
      return last;
    }
  }
  const crank = first.uncross;
  if (crank === undefined) {
    return last;
  }
  const cranked = await chain.simulate(payer, crank.instructions);
  return cranked.ok
    ? {
        kind: "go",
        step,
        units: [crank],
        instructions: crank.instructions,
        computeUnits: cranked.units,
      }
    : { kind: "failed", step, units: [crank], simulated: cranked };
}

/**
 * What a simulation of `instructions` failed for want of, of the payer's SOL: the fee
 * (`payerCannotPay`); or rent, the payer's own, which it must keep, or that of an account a
 * `CreateIdempotent` creates, which the System program refuses with its
 * `ResultWithNegativeLamports` (custom error 1). `undefined` for a failure of another kind.
 */
export function walletShort(
  simulated: Simulated,
  instructions: readonly Instruction[],
): "fee" | "rent" | undefined {
  const { error, failedAt } = simulated;
  if (payerCannotPay(error)) {
    return "fee";
  }
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  if ("InsufficientFundsForRent" in error) {
    return "rent";
  }
  const instruction = failedAt === null ? undefined : instructions[failedAt];
  return instruction?.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS &&
    customCode(error) === SYSTEM_NEGATIVE_LAMPORTS
    ? "rent"
    : undefined;
}

/** The custom error code an instruction failed with, as the RPC gives it; `undefined` for any other failure. */
export function customCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const failure = (error as { readonly InstructionError?: unknown }).InstructionError;
  const reason: unknown = Array.isArray(failure) ? failure[1] : undefined;
  const custom =
    typeof reason === "object" && reason !== null
      ? (reason as { readonly Custom?: unknown }).Custom
      : undefined;
  return typeof custom === "number" || typeof custom === "bigint" ? Number(custom) : undefined;
}

/** What the wallet's SOL falls short of, as the CLI says it after "too little SOL". */
export const SHORT_OF = {
  fee: "to pay the next transaction's fee",
  rent: "for the rent of the token accounts the next transaction creates, which comes back when close-all closes them, or for its own rent",
} as const;

/** The System program's `ResultWithNegativeLamports`: a transfer of more than the payer holds. */
const SYSTEM_NEGATIVE_LAMPORTS = 1;

/**
 * The first of `units`, in order, that fit in one transaction `payer` signs, with its compute
 * budget and priority fee. Throws if the first does not fit alone.
 */
export function pack(payer: Address, units: readonly Unit[]): Unit[] {
  const packed: Unit[] = [];
  for (const unit of units) {
    if (
      !fits(
        payer,
        [...packed, unit].flatMap((u) => u.instructions),
      )
    ) {
      break;
    }
    packed.push(unit);
  }
  const [first] = units;
  if (packed.length === 0 && first !== undefined) {
    throw new Error(`"${first.label}" does not fit in a transaction`);
  }
  return packed;
}

function fits(payer: Address, instructions: readonly Instruction[]): boolean {
  try {
    const bytes = compile({
      payer,
      instructions,
      lifetime: SIMULATION_LIFETIME,
      units: MAX_COMPUTE_UNITS,
      price: 1n,
    });
    return bytes.length <= MAX_TRANSACTION_SIZE;
  } catch {
    return false;
  }
}

/** How a send ended. */
type Sent =
  | { readonly status: "confirmed"; readonly signature: Signature }
  | { readonly status: "failed"; readonly signature: Signature; readonly reason: string }
  | { readonly status: "expired"; readonly signature: Signature }
  | { readonly status: "unsent"; readonly reason: string };

/** Signs and sends `instructions`, which used `computeUnits` in simulation, and waits for how it ends. */
async function send(
  chain: Chain,
  signer: Signer,
  instructions: readonly Instruction[],
  computeUnits: number,
  maxPriorityPrice: bigint,
  sleep: (ms: number) => Promise<void>,
): Promise<Sent> {
  let signed: Uint8Array;
  let lastValidBlockHeight: bigint;
  try {
    const lifetime = await chain.blockhash();
    lastValidBlockHeight = lifetime.lastValidBlockHeight;
    const price = await chain.priorityPrice(instructions, maxPriorityPrice);
    signed = await signer.sign(
      compile({
        payer: signer.address,
        instructions,
        lifetime,
        units: unitLimit(computeUnits),
        price,
      }),
    );
  } catch (error) {
    return { status: "unsent", reason: describe(error) };
  }
  if (signed.length > MAX_TRANSACTION_SIZE) {
    return { status: "unsent", reason: `${signed.length} bytes: more than a transaction holds` };
  }
  const signature = getSignatureFromTransaction(getTransactionDecoder().decode(signed));
  try {
    await chain.send(signed);
  } catch (error) {
    return { status: "unsent", reason: describe(error) };
  }
  const landing = await chain.confirm(signature, lastValidBlockHeight, async (ms) => {
    await sleep(ms);
    // The same bytes again: a node may have dropped them, and they land only once.
    await chain.send(signed).catch(() => undefined);
  });
  return landing.status === "failed"
    ? { status: "failed", signature, reason: describe(landing.error) }
    : { status: landing.status, signature };
}

/** The labels of what a transaction does, a line each. */
const labelled = (units: readonly Unit[]) => units.map((unit) => `    - ${unit.label}`);

/**
 * Closes everything the owner `signer` has in the Ballast account at `address`, one step at a
 * time. Throws only if the RPC does, or a venue answers what the CLI does not read.
 */
export async function closeAll(
  chain: Chain,
  signer: Signer,
  address: Address,
  options: RunOptions,
  io: RunIo,
): Promise<Outcome> {
  let failures = 0;
  let waited = 0;
  let topUp = options.topUp;
  /** The optional steps already said to fail, by their labels: each is said once. */
  const noted = new Set<string>();
  const unfilled = new Map<number, number>();
  const cancelled = new Set<number>();
  /** Positions before a reduction that landed, by asset: the next reading says if it filled. */
  let reduced = new Map<number, bigint>();
  /** Uncross cranks that landed, by asset, since a reduction of its position last did. */
  const uncrossed = new Map<number, number>();
  for (let round = 0; ; round += 1) {
    const reading = await read(chain, signer.address, address);
    for (const [asset, before] of reduced) {
      const now = reading.phoenix?.markets.find(({ market }) => market.assetId === asset)?.position
        .baseLots;
      unfilled.set(asset, now === before ? (unfilled.get(asset) ?? 0) + 1 : 0);
    }
    reduced = new Map();
    if (round === 0) {
      describeReading(reading).forEach((line) => {
        io.write(line);
      });
    }
    const options_: PlanOptions = {
      ...(options.slippage === undefined ? {} : { slippage: options.slippage }),
      ...(topUp === undefined ? {} : { topUp }),
      unfilled,
      cancelled,
      uncrossed,
    };
    const planned: Plan = plan(reading, options_);
    const choice = await choose(chain, signer.address, planned.steps);
    for (const skip of choice.skipped) {
      const said = skip.units.map((unit) => unit.label).join("; ");
      if (!noted.has(said)) {
        noted.add(said);
        io.write(`· Not now, and close-all goes on without it: ${describe(skip.simulated.error)}`);
        labelled(skip.units).forEach((line) => {
          io.write(line);
        });
      }
    }
    if (choice.kind === "failed") {
      const short = walletShort(
        choice.simulated,
        choice.units.flatMap((unit) => unit.instructions),
      );
      if (short !== undefined) {
        return {
          code: EXIT.owner,
          reason: `your wallet ${signer.address} has too little SOL ${SHORT_OF[short]} (${describe(choice.simulated.error)}): send it some SOL, and run again`,
        };
      }
      failures += 1;
      io.write(`× A step would fail: ${describe(choice.simulated.error)}`);
      labelled(choice.units).forEach((line) => {
        io.write(line);
      });
      choice.simulated.logs.slice(-5).forEach((line) => {
        io.write(`      ${line}`);
      });
      if (failures >= MAX_FAILURES) {
        return {
          code: EXIT.failed,
          reason: `the step's simulation failed ${failures} times in a row: ${describe(choice.simulated.error)}`,
        };
      }
      await io.sleep(RETRY_MS);
      continue;
    }
    if (choice.kind === "go") {
      io.write(`→ The next transaction (${choice.step.phase}):`);
      io.next?.(choice.step.phase);
      labelled(choice.units).forEach((line) => {
        io.write(line);
      });
      if (!options.yes && !(await io.ask("Sign and send it?"))) {
        return {
          code: EXIT.owner,
          reason: "stopped before the transaction, as you answered; run again to resume",
        };
      }
      const sent = await send(
        chain,
        signer,
        choice.instructions,
        choice.computeUnits,
        options.maxPriorityPrice,
        io.sleep,
      );
      if (sent.status === "confirmed") {
        io.write(`✓ Landed: ${sent.signature}`);
        io.landed?.(choice.step.phase, sent.signature);
        failures = 0;
        waited = 0;
        for (const unit of choice.units) {
          const asset = unit.market?.assetId;
          if (asset === undefined) {
            continue;
          }
          switch (unit.market?.action) {
            case "cancel":
              cancelled.add(asset);
              break;
            case "uncross":
              uncrossed.set(asset, (uncrossed.get(asset) ?? 0) + 1);
              break;
            case "reduce": {
              uncrossed.delete(asset);
              const position = reading.phoenix?.markets.find(
                ({ market }) => market.assetId === asset,
              )?.position.baseLots;
              if (position !== undefined) {
                reduced.set(asset, position);
              }
            }
          }
        }
        continue;
      }
      failures += 1;
      io.write(
        sent.status === "failed"
          ? `× It failed on the chain: ${sent.reason} (${sent.signature})`
          : sent.status === "expired"
            ? `× Its blockhash expired before it landed: nothing happened (${sent.signature})`
            : `× It was not sent: ${sent.reason}`,
      );
      if (failures >= MAX_FAILURES) {
        return { code: EXIT.failed, reason: `${failures} transactions in a row did not land` };
      }
      await io.sleep(RETRY_MS);
      continue;
    }
    const { end } = planned;
    switch (end.kind) {
      case "done": {
        io.write("Nothing is left that close-all moves: everything is in your wallet.");
        leftovers(reading).forEach((line) => {
          io.write(`  - ${line}`);
        });
        return { code: EXIT.done, reason: "nothing is left to close" };
      }
      case "stop":
        return { code: EXIT.owner, reason: end.reason };
      case "topUp": {
        topUp = await io.ask(
          `The account holds ${tokens(end.held, end.mint)} of its debt of ${tokens(end.debt, end.mint)}. Send ${tokens(end.shortfall, end.mint)} from your wallet, which holds ${tokens(end.wallet, end.mint)}, to repay all of it?`,
        );
        continue;
      }
      case "wait": {
        // A round that only waits ends a row of failures: the next look is at a new state.
        failures = 0;
        const left = options.wait - waited;
        if (left <= 0) {
          return {
            code: EXIT.owner,
            reason: `${end.reason}. Waited ${Math.round(waited / 1_000)} s; run again later, and close-all resumes from what the chain shows`,
          };
        }
        const ms = Math.min(end.ms, left);
        io.write(`… ${end.reason}: looking again in ${Math.ceil(ms / 1_000)} s`);
        await io.sleep(ms);
        waited += ms;
      }
    }
  }
}
