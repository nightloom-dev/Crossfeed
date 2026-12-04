import { SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, SolanaError } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { findProgramError } from "../src/index.js";

const NOT_THE_OWNER = 0xba110106;

describe("findProgramError", () => {
  it("reads a @solana/kit custom instruction error", () => {
    const error = new SolanaError(SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, {
      code: NOT_THE_OWNER,
      index: 0,
    });
    expect(findProgramError(error)?.name).toBe("NotTheOwner");
  });

  it("reads it as the cause of another error, as a failed preflight wraps it", () => {
    const cause = new SolanaError(SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, {
      code: NOT_THE_OWNER,
      index: 1,
    });
    expect(findProgramError(new Error("preflight failed", { cause }))?.name).toBe("NotTheOwner");
  });

  it("reads a transaction's meta.err, with the code as a number or a bigint", () => {
    expect(findProgramError({ InstructionError: [0, { Custom: NOT_THE_OWNER }] })?.name).toBe(
      "NotTheOwner",
    );
    expect(
      findProgramError({ InstructionError: [0n, { Custom: BigInt(NOT_THE_OWNER) }] })?.name,
    ).toBe("NotTheOwner");
  });

  it("reads log lines", () => {
    const logs = [
      "Program Ba11ast1111111111111111111111111111111111111 invoke [1]",
      "Program Ba11ast1111111111111111111111111111111111111 failed: custom program error: 0xba110106",
    ];
    expect(findProgramError(logs)?.name).toBe("NotTheOwner");
  });

  it("finds nothing in a venue's own error or another kind of failure", () => {
    expect(findProgramError({ InstructionError: [0, { Custom: 6017 }] })).toBeUndefined();
    expect(findProgramError({ InstructionError: [0, "InvalidAccountData"] })).toBeUndefined();
    expect(findProgramError(new Error("network down"))).toBeUndefined();
    expect(findProgramError(null)).toBeUndefined();
  });
});
