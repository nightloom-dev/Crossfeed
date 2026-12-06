/**
 * A transaction's way from the click to its landing, with the RPC and the wallet faked.
 */
import {
  applySettingsInstruction,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  findProgramError,
  KLEND_PROGRAM_ADDRESS,
  unitLimit,
} from "@ballast/sdk";
import { createI18n } from "@ballast/ui";
import { address, getAddressEncoder } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import { WrongWallet } from "../src/wallet.js";

vi.stubGlobal("location", { origin: "https://app.example" });
const { problemOf, problemText, reportOf, run } = await import("../src/tx.js");
type On = Parameters<typeof run>[0];

const PAYER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const INSTRUCTIONS = [
  applySettingsInstruction({ account: address("JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG") }),
];
const SIGNATURE = "5".repeat(88);

/** An RPC whose simulation and landing say what they are given. */
function rpcSaying(
  simulation: object,
  status: object | null = { confirmationStatus: "confirmed" },
) {
  const sent: string[] = [];
  const rpc = {
    getLatestBlockhash: () => ({
      send: async () => ({
        value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 10n },
      }),
    }),
    simulateTransaction: () => ({ send: async () => ({ value: simulation }) }),
    sendTransaction: (wire: string) => ({
      send: async () => {
        sent.push(wire);
        return SIGNATURE;
      },
    }),
    getSignatureStatuses: () => ({ send: async () => ({ value: [status] }) }),
    getBlockHeight: () => ({ send: async () => 11n }),
  } as unknown as On["rpc"];
  return { rpc, sent };
}
const OK = { err: null, logs: [], unitsConsumed: 20_000n };
const sign = async (unsigned: Uint8Array) => unsigned;

describe("run", () => {
  it("simulates, has the wallet sign, sends and waits for the confirmation", async () => {
    const { rpc, sent } = rpcSaying(OK);
    const phases: string[] = [];
    const end = await run({ rpc, sign }, PAYER, INSTRUCTIONS, (state) => phases.push(state.phase));
    expect(end).toEqual({ phase: "confirmed", busy: false, signature: SIGNATURE });
    expect(phases).toEqual(["awaitingSignature", "sent"]);
    expect(sent).toHaveLength(1);
  });

  it("tells what the transaction costs before the wallet is asked", async () => {
    const { rpc } = rpcSaying(OK);
    Object.assign(rpc, {
      getRecentPrioritizationFees: () => ({
        send: async () => [{ slot: 1n, prioritizationFee: 1_000_000n }],
      }),
    });
    const fees: (bigint | undefined)[] = [];
    await run({ rpc, sign }, PAYER, INSTRUCTIONS, (state) => fees.push(state.fee));
    // The signature's 5,000 lamports, and the SDK's ceiling of 50,000 micro-lamports a unit.
    expect(fees[0]).toBe(5_000n + (BigInt(unitLimit(20_000)) * 50_000n) / 1_000_000n);
    expect(fees[1]).toBeUndefined();
  });

  it("offers the priority fee recent transactions paid, and none when the RPC tells none", async () => {
    const priced = (wire: string | undefined) =>
      Buffer.from(wire ?? "", "base64")
        .toString("hex")
        .includes("03d204000000000000");
    const plain = rpcSaying(OK);
    await run({ rpc: plain.rpc, sign }, PAYER, INSTRUCTIONS, () => {});
    expect(priced(plain.sent[0])).toBe(false);
    const busy = rpcSaying(OK);
    Object.assign(busy.rpc, {
      getRecentPrioritizationFees: () => ({
        send: async () => [{ slot: 1n, prioritizationFee: 1_234n }],
      }),
    });
    await run({ rpc: busy.rpc, sign }, PAYER, INSTRUCTIONS, () => {});
    expect(priced(busy.sent[0])).toBe(true);
  });

  it("asks the wallet nothing when the simulation fails, and names the program's error", async () => {
    const { rpc, sent } = rpcSaying({
      err: { InstructionError: [1, { Custom: 0xba110101 }] },
      logs: [],
    });
    const signing = vi.fn(sign);
    const end = await run({ rpc, sign: signing }, PAYER, INSTRUCTIONS, () => {});
    expect(end).toMatchObject({
      phase: "failed",
      landed: false,
      problem: { kind: "program", error: { name: "MissingSignature" } },
    });
    expect(signing).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("tells a simulation that ran out of compute units apart: a crossed book can be cleared", async () => {
    const { rpc, sent } = rpcSaying({
      err: { InstructionError: [2, "ComputationalBudgetExceeded"] },
      logs: [],
      unitsConsumed: 1_400_000n,
    });
    const signing = vi.fn(sign);
    expect(await run({ rpc, sign: signing }, PAYER, INSTRUCTIONS, () => {})).toEqual({
      phase: "failed",
      busy: false,
      landed: false,
      problem: { kind: "compute" },
    });
    expect(signing).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("keeps what the chain said when the error is not the program's", async () => {
    const missing = rpcSaying({ err: "ProgramAccountNotFound", logs: [] });
    expect(await run({ rpc: missing.rpc, sign }, PAYER, INSTRUCTIONS, () => {})).toMatchObject({
      problem: { kind: "chain", code: "ProgramAccountNotFound" },
    });
    const { rpc } = rpcSaying({
      err: { InstructionError: [1n, "ProgramAccountNotFound"] },
      logs: [],
    });
    expect(await run({ rpc, sign }, PAYER, INSTRUCTIONS, () => {})).toMatchObject({
      problem: { kind: "chain", code: '{"InstructionError":[1,"ProgramAccountNotFound"]}' },
    });
  });

  it("sends nothing when the owner refuses to sign", async () => {
    const { rpc, sent } = rpcSaying(OK);
    const refuse = async () => Promise.reject(new Error("User rejected the request."));
    expect(await run({ rpc, sign: refuse }, PAYER, INSTRUCTIONS, () => {})).toEqual({
      phase: "rejected",
      busy: false,
    });
    expect(sent).toEqual([]);
  });

  it("says when the wallet connected isn't the payer, and sends nothing", async () => {
    const { rpc, sent } = rpcSaying(OK);
    const other = async () =>
      Promise.reject(new WrongWallet("the connected wallet isn't the signer"));
    expect(await run({ rpc, sign: other }, PAYER, INSTRUCTIONS, () => {})).toEqual({
      phase: "failed",
      busy: false,
      problem: { kind: "wallet" },
      landed: false,
    });
    expect(sent).toEqual([]);
  });

  it("hands a transaction to its co-signer as the instructions alone, and the RPC sends nothing", async () => {
    const { rpc, sent } = rpcSaying(OK);
    const handed: Uint8Array[] = [];
    const fees: (bigint | undefined)[] = [];
    const submit = async (signed: Uint8Array) => {
      handed.push(signed);
      return SIGNATURE as never;
    };
    const end = await run({ rpc, sign, submit }, PAYER, INSTRUCTIONS, (state) =>
      fees.push(state.fee),
    );
    expect(end).toEqual({ phase: "confirmed", busy: false, signature: SIGNATURE });
    expect(sent).toEqual([]);
    expect(handed).toHaveLength(1);
    // No compute budget: its program's address is nowhere in the transaction.
    expect(Buffer.from(handed[0] ?? []).toString("hex")).not.toContain(
      Buffer.from(getAddressEncoder().encode(COMPUTE_BUDGET_PROGRAM_ADDRESS)).toString("hex"),
    );
    // One signature, the payer's: 5,000 lamports and no priority fee.
    expect(fees[0]).toBe(5_000n);
  });

  it("says why a co-signer did not take the transaction", async () => {
    const { rpc } = rpcSaying(OK);
    const submit = async () => Promise.reject(new Error("Phoenix API /send: HTTP 403"));
    expect(await run({ rpc, sign, submit }, PAYER, INSTRUCTIONS, () => {})).toEqual({
      phase: "failed",
      busy: false,
      landed: false,
      problem: {
        kind: "chain",
        code: "Phoenix API /send: HTTP 403",
        short: "Phoenix API /send: HTTP 403",
      },
    });
  });

  it("tells a transaction that failed on the chain from one that never landed", async () => {
    const failed = rpcSaying(OK, { err: { InstructionError: [2, { Custom: 0xba110003 }] } });
    expect(await run({ rpc: failed.rpc, sign }, PAYER, INSTRUCTIONS, () => {})).toMatchObject({
      phase: "failed",
      landed: true,
      problem: { kind: "program", error: { name: "ZeroAmount" } },
    });
    const lost = rpcSaying(OK, null);
    expect(await run({ rpc: lost.rpc, sign }, PAYER, INSTRUCTIONS, () => {})).toMatchObject({
      phase: "expired",
    });
  });
});

describe("run, when the RPC stops answering once the wallet has signed", () => {
  /** A wallet that signs: filler where the payer's signature goes, so the transaction names it. */
  const signing = async (unsigned: Uint8Array) => {
    const signed = unsigned.slice();
    signed.fill(7, 1, 65);
    return signed;
  };

  it("asks again, and the transaction lands", async () => {
    const { rpc } = rpcSaying(OK);
    let refused = 0;
    const flaky = {
      ...rpc,
      sendTransaction: (wire: string) => ({
        send: async () => {
          if (refused++ < 1) {
            throw new Error("429 Too Many Requests");
          }
          return rpc.sendTransaction(wire as never).send();
        },
      }),
    } as unknown as On["rpc"];
    expect((await run({ rpc: flaky, sign: signing }, PAYER, INSTRUCTIONS, () => {})).phase).toBe(
      "confirmed",
    );
  });

  it('keeps the signature and says the outcome isn\'t known: never "try again"', async () => {
    const { rpc } = rpcSaying(OK);
    const silent = {
      ...rpc,
      sendTransaction: () => ({
        send: async () => {
          throw new Error("504");
        },
      }),
      getSignatureStatuses: () => ({
        send: async () => {
          throw new Error("504");
        },
      }),
    } as unknown as On["rpc"];
    vi.useFakeTimers();
    const ending = run({ rpc: silent, sign: signing }, PAYER, INSTRUCTIONS, () => {});
    await vi.runAllTimersAsync();
    const end = await ending;
    vi.useRealTimers();
    expect(end).toMatchObject({ phase: "failed", busy: false, problem: { kind: "unknown" } });
    expect(end.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{43,88}$/u);
    expect(problemText(createI18n("en"), { kind: "unknown" })).toMatch(/Check it on Solscan/u);
  });
});

describe("a wallet short of SOL", () => {
  it("is named for what it is, from the runtime's error or the system program's log", () => {
    expect(problemOf(undefined, "InsufficientFundsForFee")).toEqual({ kind: "sol" });
    expect(problemOf(undefined, { InsufficientFundsForRent: { account_index: 0 } })).toEqual({
      kind: "sol",
    });
    expect(
      problemOf(undefined, { InstructionError: [0, { Custom: 1 }] }, [
        "Transfer: insufficient lamports 1000, need 2039280",
      ]),
    ).toEqual({ kind: "sol" });
    expect(problemText(createI18n("en"), { kind: "sol" })).toMatch(/enough SOL/u);
  });
});

describe("problemText", () => {
  const i18n = createI18n("en");
  const said = (name: string) => {
    // The program's errors by name are in its logs: "... failed: <Name>".
    const error = [...Array(0x800).keys()]
      .map((code) => findProgramError({ InstructionError: [0, { Custom: 0xba110000 + code }] }))
      .find((one) => one?.name === name);
    if (error === undefined) {
      throw new Error(`the program has no error ${name}`);
    }
    return problemText(i18n, { kind: "program", error });
  };

  it("says what a refusal the owner can act on means, and names the rest by their code", () => {
    expect(said("AboveLendingTrigger")).toBe(said("AboveBorrowCap"));
    expect(said("AboveBorrowCap")).toContain("too close to liquidation");
    expect(said("BelowTradingMinimum")).toContain("margin level");
    expect(said("PriceChecksMissing")).toContain("Kamino data is out of date");
    // Every name the texts are chosen by is one the program has: `said` throws otherwise.
    for (const name of ["WithdrawalPending", "NotTheOwner", "VenueNotOpen", "SettingsNotDue"]) {
      expect(said(name)).not.toContain(name);
    }
    expect(said("MathOverflow")).toContain("send us the code below");
  });
});

describe("reportOf", () => {
  const i18n = createI18n("en");

  it("is a code to send for what the page can't explain, nothing for what it can", () => {
    expect(reportOf({ kind: "rpc" })).toBeNull();
    const custom = problemOf(undefined, { InstructionError: [0, { Custom: 6001 }] });
    expect(reportOf(custom)).toEqual({
      short: "6001",
      full: '{"InstructionError":[0,{"Custom":6001}]}',
    });
  });

  it("names the venue that refused, from the simulation's logs", () => {
    const logs = [
      `Program ${KLEND_PROGRAM_ADDRESS} invoke [2]`,
      "Program log: AnchorError occurred. Error Code: InvalidAccountOwner. Error Number: 6003. Error Message: Invalid account owner.",
      `Program ${KLEND_PROGRAM_ADDRESS} failed: custom program error: 0x1773`,
    ];
    const problem = problemOf(undefined, { InstructionError: [0, { Custom: 6003 }] }, logs);
    expect(reportOf(problem)?.short).toBe("Kamino · InvalidAccountOwner");
    expect(problemText(i18n, problem)).toContain("send us the code below");
  });

  it("says what a venue's refusal the owner can act on means, with no code", () => {
    const logs = [
      "Program log: AnchorError occurred. Error Code: ReserveStale. Error Number: 6009. Error Message: Reserve state needs to be refreshed.",
      `Program ${KLEND_PROGRAM_ADDRESS} failed: custom program error: 0x1779`,
    ];
    const problem = problemOf(undefined, { InstructionError: [0, { Custom: 6009 }] }, logs);
    expect(reportOf(problem)).toBeNull();
    expect(problemText(i18n, problem)).toContain("Kamino data is out of date");
    expect(problemText(i18n, problem, true)).toContain("Only its fee was spent");
  });
});
