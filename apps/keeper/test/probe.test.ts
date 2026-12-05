import { findProgramError, type Simulation } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import { answerOf, describe as describeError, failedInstruction, probe } from "../src/probe.js";
import type { RemedyName } from "../src/remedies.js";

/** A simulation refused with `code` at instruction 2, read as the SDK reads one. */
const refused = (code: number): Simulation => {
  const error = { InstructionError: [2, { Custom: code }] };
  return { ok: false, error, programError: findProgramError(error), logs: [] };
};
const runs: Simulation = { ok: true, units: 42_000, payerAfter: null, logs: [] };

const CODES = {
  AutopilotOff: 0xba11_0700,
  NotTriggered: 0xba11_0701,
  OtherRemedy: 0xba11_0702,
  WithdrawalPending: 0xba11_0706,
  NotHealthier: 0xba11_0604,
};

/** A probe whose simulations answer from `answers`, by remedy. */
async function probeWith(
  answers: Partial<Record<RemedyName, Simulation>>,
  first?: RemedyName,
): Promise<{ verdict: Awaited<ReturnType<typeof probe>>; asked: RemedyName[] }> {
  const asked: RemedyName[] = [];
  const verdict = await probe({
    transaction: (remedy) => [{ programAddress: remedy as never }],
    simulate: async ([instruction]) => {
      const remedy = instruction?.programAddress as unknown as RemedyName;
      asked.push(remedy);
      return answers[remedy] ?? refused(CODES.OtherRemedy);
    },
    first,
  });
  return { verdict, asked };
}

describe("the program's answer", () => {
  it("names the program's refusal from the SDK's table of errors", () => {
    expect(answerOf(refused(CODES.NotTriggered))).toEqual({
      kind: "refused",
      error: "NotTriggered",
      at: 2,
    });
  });

  it("is a failure for anything the program did not say", () => {
    expect(answerOf(refused(6_001))).toMatchObject({ kind: "failed", at: 2 });
    expect(answerOf(runs)).toEqual({ kind: "runs", units: 42_000 });
  });

  it("finds the failing instruction's place", () => {
    expect(failedInstruction({ InstructionError: [3n, "X"] })).toBe(3);
    expect(failedInstruction("AccountNotFound")).toBeUndefined();
  });

  it("is described in one short line", () => {
    expect(describeError({ a: 1n })).toBe('{"a":1}');
    expect(describeError("x".repeat(500)).length).toBe(500);
    expect(describeError({ long: "x".repeat(500) }).length).toBe(200);
  });
});

describe("the probe", () => {
  it("asks in order until a remedy runs", async () => {
    const { verdict, asked } = await probeWith({ repayLending: runs });
    expect(verdict).toMatchObject({ kind: "send", remedy: "repayLending", units: 42_000 });
    expect(asked).toEqual(["topUpTrading", "reduceTrading", "repayLending"]);
  });

  it("asks the remedy needed last first", async () => {
    const { asked } = await probeWith({ returnExcess: runs }, "returnExcess");
    expect(asked).toEqual(["returnExcess"]);
  });

  it.each([
    [CODES.NotTriggered, { kind: "inBand" }],
    [CODES.AutopilotOff, { kind: "off" }],
    [CODES.WithdrawalPending, { kind: "waiting", remedy: "topUpTrading" }],
    [CODES.NotHealthier, { kind: "broken", remedy: "topUpTrading", reason: "NotHealthier" }],
  ])("stops at the first answer but another remedy: %s", async (code, expected) => {
    const { verdict, asked } = await probeWith({ topUpTrading: refused(code) });
    expect(verdict).toEqual(expected);
    expect(asked).toEqual(["topUpTrading"]);
  });

  it("tells when every remedy names another: an action no instruction runs", async () => {
    const { verdict, asked } = await probeWith({});
    expect(verdict).toEqual({ kind: "noInstruction" });
    expect(asked).toHaveLength(4);
  });

  it("tells a venue's failure as broken", async () => {
    const { verdict } = await probeWith({ topUpTrading: refused(6_001) });
    expect(verdict).toMatchObject({ kind: "broken", remedy: "topUpTrading" });
  });
});
