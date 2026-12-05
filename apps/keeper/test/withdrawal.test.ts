import { type AutopilotWithdrawal, findProgramError, type Simulation } from "@ballast/sdk";
import type { Address, Instruction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { finishStep, payoutAccount } from "../src/withdrawal.js";
import { KEY } from "./fake.js";

const ASSOCIATED = KEY(1);
const OTHER = KEY(2);
const record = { amount: 100n } as AutopilotWithdrawal;

describe("the payout account", () => {
  it("is the associated account when it holds the amount", () => {
    const holdings = [
      { address: OTHER, amount: 100n },
      { address: ASSOCIATED, amount: 100n },
    ];
    expect(payoutAccount(record, holdings, ASSOCIATED)).toBe(ASSOCIATED);
  });

  it("is another account of the PDA's that holds it", () => {
    const holdings = [
      { address: ASSOCIATED, amount: 99n },
      { address: OTHER, amount: 150n },
    ];
    expect(payoutAccount(record, holdings, ASSOCIATED)).toBe(OTHER);
  });

  it("is the associated account when none holds it: where the crank pays", () => {
    expect(payoutAccount(record, [{ address: OTHER, amount: 1n }], ASSOCIATED)).toBe(ASSOCIATED);
    expect(payoutAccount(record, [], ASSOCIATED)).toBe(ASSOCIATED);
  });
});

/** A simulation refused with `code`, read as the SDK reads one. */
const refused = (code: number): Simulation => {
  const error = { InstructionError: [0, { Custom: code }] };
  return { ok: false, error, programError: findProgramError(error), logs: [] };
};
const runs: Simulation = { ok: true, units: 9_000, payerAfter: null, logs: [] };
const NOT_PAID = 0xba11_0708;

/** A second step whose first simulation answers `first`, and after the crank `after`. */
function step(first: Simulation, after: Simulation = runs) {
  const asked: string[] = [];
  const finish = (payout: Address): Instruction[] => [{ programAddress: payout }];
  return {
    asked,
    run: () =>
      finishStep({
        simulate: async (instructions) => {
          const cranked = instructions.length === 2;
          asked.push(cranked ? "crank+finish" : "finish");
          return cranked ? after : first;
        },
        finish,
        crankAndFinish: () => [{ programAddress: KEY(9) }, ...finish(ASSOCIATED)],
        payout: OTHER,
      }),
  };
}

describe("the second step", () => {
  it("sends the finish when it runs", async () => {
    const s = step(runs);
    expect(await s.run()).toMatchObject({ kind: "send", crank: false, units: 9_000 });
    expect(s.asked).toEqual(["finish"]);
  });

  it("cranks the queue while the payout is in it", async () => {
    const s = step(refused(NOT_PAID));
    expect(await s.run()).toMatchObject({ kind: "send", crank: true });
    expect(s.asked).toEqual(["finish", "crank+finish"]);
  });

  it("waits while the crank cannot pay it yet", async () => {
    expect(await step(refused(NOT_PAID), refused(NOT_PAID)).run()).toEqual({ kind: "queued" });
  });

  it("tells a crank that fails as broken: without budget it pays nothing, it does not fail", async () => {
    expect(await step(refused(NOT_PAID), refused(6_001)).run()).toMatchObject({ kind: "broken" });
  });

  it.each([
    [0xba11_0709, { kind: "windowOpen" }],
    [0xba11_0707, { kind: "none" }],
    [0xba11_010f, { kind: "broken", reason: "WrongTokenAccount" }],
  ])("reads the program's refusal %s", async (code, expected) => {
    expect(await step(refused(code)).run()).toEqual(expected);
  });
});
