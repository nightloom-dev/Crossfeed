/**
 * The program is the evaluator (ADR 0012, "The program is the evaluator"). The keeper never
 * decides from its own reading of the venues: it simulates a remedy exactly as it would send
 * it, and reads the program's answer. A wrong guess costs a simulation.
 */
import { type ProgramErrorName, ranOutOfCompute, type Simulation } from "@ballast/sdk";
import type { Instruction } from "@solana/kit";
import { PROBE_ORDER, type RemedyName } from "./remedies.js";

/** What a simulation says of a transaction. */
export type Answer =
  /** Every instruction ran: the program would act. */
  | { readonly kind: "runs"; readonly units: number }
  /** The program refused, with one of its errors. */
  | {
      readonly kind: "refused";
      readonly error: ProgramErrorName;
      /** The failing instruction's place in the transaction, if the error says. */
      readonly at: number | undefined;
    }
  /** Something else failed it: a venue's own error, or the runtime's. */
  | {
      readonly kind: "failed";
      readonly at: number | undefined;
      readonly reason: string;
      readonly logs: readonly string[];
      /**
       * It ran out of compute units, as the SDK's `ranOutOfCompute` reads a simulation run with
       * the SDK's limit (T-87): the keeper names none.
       */
      readonly outOfCompute: boolean;
    };

/** The answer a simulation gives. */
export function answerOf(simulation: Simulation): Answer {
  if (simulation.ok) {
    return { kind: "runs", units: simulation.units };
  }
  const at = failedInstruction(simulation.error);
  if (simulation.programError !== undefined) {
    return { kind: "refused", error: simulation.programError.name, at };
  }
  return {
    kind: "failed",
    at,
    reason: describe(simulation.error),
    logs: simulation.logs,
    outOfCompute: ranOutOfCompute(simulation),
  };
}

/** What the program says an account needs, after the keeper asked it. */
export type Verdict =
  /** The program runs `remedy`: send `instructions`, which used `units` in simulation. */
  | {
      readonly kind: "send";
      readonly remedy: RemedyName;
      readonly instructions: readonly Instruction[];
      readonly units: number;
    }
  /** The rule finds nothing to do. */
  | { readonly kind: "inBand" }
  /** Every remedy answered that the rule names another action: one no instruction runs. */
  | { readonly kind: "noInstruction" }
  /** The rule names `remedy`, which waits for a pending withdrawal to finish. */
  | { readonly kind: "waiting"; readonly remedy: RemedyName }
  /** The mode in force is not `Protect`. */
  | { readonly kind: "off" }
  /**
   * `remedy` ran out of compute units: for `reduceTrading`, books a fast move left crossed
   * (T-87), which Phoenix's uncross crank clears.
   */
  | { readonly kind: "outOfCompute"; readonly remedy: RemedyName; readonly reason: string }
  /** `remedy` failed otherwise: a venue does what the program does not expect. */
  | { readonly kind: "broken"; readonly remedy: RemedyName; readonly reason: string };

export interface ProbeInput {
  /** The instructions of a transaction that runs `remedy`, as it would be sent. */
  readonly transaction: (remedy: RemedyName) => readonly Instruction[];
  readonly simulate: (instructions: readonly Instruction[]) => Promise<Simulation>;
  /** The remedy to ask about first: the one the account needed last. */
  readonly first?: RemedyName | undefined;
}

/**
 * Asks the program about each remedy in turn, `first` first, then in {@link PROBE_ORDER},
 * until one answers anything but "another remedy". In band that is the first question.
 * Throws only if the RPC does.
 */
export async function probe(input: ProbeInput): Promise<Verdict> {
  const order =
    input.first === undefined
      ? PROBE_ORDER
      : [input.first, ...PROBE_ORDER.filter((remedy) => remedy !== input.first)];
  for (const remedy of order) {
    const instructions = input.transaction(remedy);
    const answer = answerOf(await input.simulate(instructions));
    if (answer.kind === "runs") {
      return { kind: "send", remedy, instructions, units: answer.units };
    }
    if (answer.kind === "failed") {
      return {
        kind: answer.outOfCompute ? "outOfCompute" : "broken",
        remedy,
        reason: answer.reason,
      };
    }
    switch (answer.error) {
      case "OtherRemedy":
        continue;
      case "NotTriggered":
        return { kind: "inBand" };
      case "AutopilotOff":
        return { kind: "off" };
      case "WithdrawalPending":
        return { kind: "waiting", remedy };
      default:
        return { kind: "broken", remedy, reason: answer.error };
    }
  }
  return { kind: "noInstruction" };
}

/** The place of the instruction a transaction error names: `{ InstructionError: [i, …] }`. */
export function failedInstruction(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("InstructionError" in error)) {
    return undefined;
  }
  const [at] = (error as { readonly InstructionError: readonly [unknown, unknown] })
    .InstructionError;
  return typeof at === "number" || typeof at === "bigint" ? Number(at) : undefined;
}

/** A transaction error in one short line, for logs and the status endpoint. */
export function describe(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  try {
    const text = JSON.stringify(error, (_, value: unknown) =>
      typeof value === "bigint" ? Number(value) : value,
    );
    return text.length > 200 ? `${text.slice(0, 199)}…` : text;
  } catch {
    return String(error);
  }
}
