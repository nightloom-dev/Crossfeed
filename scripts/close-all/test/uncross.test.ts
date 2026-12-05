/**
 * Phoenix's uncross crank as close-all sends it, and the simulations close-all reads as out of
 * compute (T-87): the SDK's `uncrossCrankInstruction` and `ranOutOfCompute`, pinned here to the
 * bytes `phoenix-rise-ix` 0.15 builds, which the fork pins
 * (`the_uncross_crank_is_what_the_keeper_and_the_cli_send`), and to the failures the fork saw
 * (`a_reduction_out_of_compute_lands_after_one_crank_per_market`), so a change in the SDK that
 * close-all relies on fails here.
 */
import {
  MAX_COMPUTE_UNITS,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  ranOutOfCompute,
  UNCROSS_MATCHES,
  uncrossCrankInstruction,
} from "@ballast/sdk";
import { AccountRole } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { KEY } from "./fake.js";

describe("the uncross crank", () => {
  it("goes to Eternal with its discriminator and a match limit of 32", () => {
    const crank = uncrossCrankInstruction({ orderbook: KEY(1), splines: KEY(2) });
    expect(crank.programAddress).toBe(PHOENIX_ETERNAL_ADDRESS);
    expect(UNCROSS_MATCHES).toBe(32n);
    expect([...(crank.data ?? [])]).toEqual([
      196, 121, 94, 253, 139, 42, 252, 147, 32, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it("names Phoenix's accounts in its order, the book and its splines last, signing none", () => {
    const crank = uncrossCrankInstruction({ orderbook: KEY(1), splines: KEY(2) });
    expect(crank.accounts).toEqual([
      { address: PHOENIX_ETERNAL_ADDRESS, role: AccountRole.READONLY },
      { address: PHOENIX_LOG_AUTHORITY, role: AccountRole.READONLY },
      { address: PHOENIX_GLOBAL_CONFIG, role: AccountRole.WRITABLE },
      { address: PHOENIX_PERP_ASSET_MAP, role: AccountRole.WRITABLE },
      { address: PHOENIX_GLOBAL_TRADER_INDEX, role: AccountRole.WRITABLE },
      { address: PHOENIX_ACTIVE_TRADER_BUFFER, role: AccountRole.WRITABLE },
      { address: KEY(1), role: AccountRole.WRITABLE },
      { address: KEY(2), role: AccountRole.WRITABLE },
    ]);
  });
});

describe("a simulation out of compute", () => {
  const EXCEEDED = "exceeded CUs meter at BPF instruction";
  const TRUNCATED = "Log truncated";
  const failed = (reason: unknown, logs: readonly string[] = [], units = 900_000) => ({
    error: { InstructionError: [2, reason] },
    logs,
    units,
  });
  const ETERNAL = `Program ${PHOENIX_ETERNAL_ADDRESS}`;

  it("is the runtime's ComputationalBudgetExceeded, whatever the logs", () => {
    expect(ranOutOfCompute(failed("ComputationalBudgetExceeded"))).toBe(true);
  });

  it("is ProgramFailedToComplete with the runtime's line, the logs cut, or every unit used", () => {
    expect(
      ranOutOfCompute(failed("ProgramFailedToComplete", [`${ETERNAL} failed: ${EXCEEDED}`])),
    ).toBe(true);
    expect(ranOutOfCompute(failed("ProgramFailedToComplete", [TRUNCATED]))).toBe(true);
    expect(ranOutOfCompute(failed("ProgramFailedToComplete", [], MAX_COMPUTE_UNITS))).toBe(true);
  });

  it("is not a panic that says so, a program's error, nor a failure outside an instruction", () => {
    expect(
      ranOutOfCompute(failed("ProgramFailedToComplete", [`${ETERNAL} failed: panicked`])),
    ).toBe(false);
    // The line must end the log: a program that prints it is not the runtime.
    expect(
      ranOutOfCompute(failed("ProgramFailedToComplete", [`Program log: ${EXCEEDED}, it says`])),
    ).toBe(false);
    expect(ranOutOfCompute(failed({ Custom: 6_001 }, [TRUNCATED], MAX_COMPUTE_UNITS))).toBe(false);
    expect(ranOutOfCompute({ error: "AccountNotFound", logs: [TRUNCATED], units: 0 })).toBe(false);
    expect(ranOutOfCompute({ error: null, logs: [], units: MAX_COMPUTE_UNITS })).toBe(false);
  });
});
