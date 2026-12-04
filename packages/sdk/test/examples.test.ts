/** The examples of `examples/` run: what the README shows is what works. */
import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { crashOfFebruary } from "../examples/crash-test.js";
import { latestEvents } from "../examples/history.js";
import { sendAsOwner } from "../examples/owner-transaction.js";
import { applySettingsInstruction } from "../src/index.js";

const PAYER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const ACCOUNT = address("JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG");

/** An RPC whose simulation says `simulation`, and where what is sent is confirmed. */
function chain(simulation: object) {
  const sent: string[] = [];
  const answer = (value: unknown) => () => ({ send: async () => value });
  const rpc = {
    getLatestBlockhash: answer({
      value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 10n },
    }),
    simulateTransaction: answer({ value: simulation }),
    getRecentPrioritizationFees: answer([{ slot: 1n, prioritizationFee: 1_000n }]),
    sendTransaction: (wire: string) => ({
      send: async () => {
        sent.push(wire);
        return "5".repeat(88);
      },
    }),
    getSignatureStatuses: answer({ value: [{ confirmationStatus: "confirmed" }] }),
    getBlockHeight: answer(1n),
    getSignaturesForAddress: answer([]),
  } as unknown as Parameters<typeof sendAsOwner>[0] & Parameters<typeof latestEvents>[0];
  return { rpc, sent };
}

describe("the examples", () => {
  it("replay February 2026: the autopilot acts, and its account is not liquidated", async () => {
    const lines = await crashOfFebruary();
    const guarded = lines.filter((line) => line.includes("the guarded account"));
    expect(guarded.length).toBeGreaterThan(0);
    expect(guarded.every((line) => line.includes("the autopilot: "))).toBe(true);
  });

  it("take an owner's transaction to its landing, and send nothing that would fail", async () => {
    const instructions = [applySettingsInstruction({ account: ACCOUNT })];
    const sign = async (unsigned: Uint8Array) => unsigned;
    const fine = chain({ err: null, logs: [], unitsConsumed: 20_000n });
    expect(await sendAsOwner(fine.rpc, sign, PAYER, instructions)).toEqual({ status: "confirmed" });
    expect(fine.sent).toHaveLength(1);
    const refused = chain({ err: { InstructionError: [1, { Custom: 0xba110101 }] }, logs: [] });
    await expect(sendAsOwner(refused.rpc, sign, PAYER, instructions)).rejects.toThrow(
      "refused: MissingSignature",
    );
    expect(refused.sent).toEqual([]);
  });

  it("list an account's latest events, none for an account nothing happened to", async () => {
    expect(await latestEvents(chain({}).rpc, ACCOUNT)).toEqual([]);
  });
});
