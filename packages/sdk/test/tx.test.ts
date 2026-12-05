/**
 * Transactions: what is compiled, what a simulation reports, how a sent transaction ends.
 * The RPC is faked: nothing here touches the network.
 */
import {
  address,
  type Blockhash,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Signature,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  applySettingsInstruction,
  BALLAST_PROGRAM_ADDRESS,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  compile,
  computeUnitLimitInstruction,
  computeUnitPriceInstruction,
  confirmTransaction,
  EVENT_AUTHORITY_ADDRESS,
  MAX_COMPUTE_UNITS,
  MAX_PRIORITY_PRICE,
  priorityPrice,
  ranOutOfCompute,
  simulate,
  type TransactionPlan,
  transactionFee,
  unitLimit,
} from "../src/index.js";

const PAYER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const ACCOUNT = address("JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG");
const TABLE = address("US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx");
const SIGNATURE = "5".repeat(88) as Signature;
const plan: TransactionPlan = {
  payer: PAYER,
  instructions: [applySettingsInstruction({ account: ACCOUNT })],
  lifetime: {
    blockhash: "11111111111111111111111111111111" as Blockhash,
    lastValidBlockHeight: 100n,
  },
};
const toHex = (bytes: unknown) => Buffer.from(bytes as Uint8Array).toString("hex");
/** The compiled message of a transaction in wire bytes, which must be of version 0. */
const message = (wire: Uint8Array) => {
  const compiled = getCompiledTransactionMessageDecoder().decode(
    getTransactionDecoder().decode(wire).messageBytes,
  );
  if (compiled.version !== 0) {
    throw new Error(`a version ${compiled.version} message`);
  }
  return compiled;
};

describe("the compute budget", () => {
  it("encodes its two instructions as the Compute Budget program reads them", () => {
    expect(toHex(computeUnitLimitInstruction(200_000).data)).toBe("02400d0300");
    expect(toHex(computeUnitPriceInstruction(5_000n).data)).toBe("038813000000000000");
    expect(() => computeUnitLimitInstruction(-1)).toThrow(RangeError);
  });

  it("leaves room over what a simulation used, within the most a transaction may ask", () => {
    expect(unitLimit(100_000)).toBe(111_000);
    expect(unitLimit(MAX_COMPUTE_UNITS)).toBe(MAX_COMPUTE_UNITS);
  });
});

describe("priorityPrice", () => {
  const asked: unknown[] = [];
  const recent = (fees: readonly number[]) =>
    ({
      getRecentPrioritizationFees: (addresses: unknown) => ({
        send: async () => {
          asked.push(addresses);
          return fees.map((fee, slot) => ({ slot: BigInt(slot), prioritizationFee: BigInt(fee) }));
        },
      }),
    }) as unknown as Parameters<typeof priorityPrice>[0];

  it("offers what was enough in three of four recent blocks", async () => {
    expect(await priorityPrice(recent([40, 0, 10, 20]), plan.instructions)).toBe(20n);
    expect(await priorityPrice(recent([7]), plan.instructions)).toBe(7n);
    expect(await priorityPrice(recent([0, 0, 0, 900]), plan.instructions)).toBe(0n);
  });

  it("offers nothing when the node knows no recent block, and never more than the most", async () => {
    expect(await priorityPrice(recent([]), plan.instructions)).toBe(0n);
    expect(await priorityPrice(recent([9_000_000]), plan.instructions)).toBe(MAX_PRIORITY_PRICE);
    expect(await priorityPrice(recent([9_000_000]), plan.instructions, 5n)).toBe(5n);
  });

  it("asks about the accounts the instructions write to, each once", async () => {
    asked.length = 0;
    await priorityPrice(recent([]), [...plan.instructions, ...plan.instructions]);
    expect(asked).toEqual([[ACCOUNT]]);
  });
});

describe("transactionFee", () => {
  it("is the signature's fee, and the priority fee for the whole limit, rounded up", () => {
    expect(transactionFee(200_000, 0n)).toBe(5_000n);
    expect(transactionFee(400_000, MAX_PRIORITY_PRICE)).toBe(25_000n);
    expect(transactionFee(1, 1n)).toBe(5_001n);
  });
});

describe("compile", () => {
  it("makes an unsigned version 0 transaction: the budget, then the instructions", () => {
    const wire = compile({ ...plan, units: 50_000, price: 7n });
    const { signatures } = getTransactionDecoder().decode(wire);
    expect(signatures).toEqual({ [PAYER]: null });
    const compiled = message(wire);
    expect(compiled.staticAccounts[0]).toBe(PAYER);
    expect(compiled.lifetimeToken).toBe(plan.lifetime.blockhash);
    const programs = compiled.instructions.map(
      (instruction) => compiled.staticAccounts[instruction.programAddressIndex],
    );
    expect(programs).toEqual([
      COMPUTE_BUDGET_PROGRAM_ADDRESS,
      COMPUTE_BUDGET_PROGRAM_ADDRESS,
      BALLAST_PROGRAM_ADDRESS,
    ]);
  });

  it("asks for the most compute units and no priority fee unless told", () => {
    const [limit, ...rest] = message(compile(plan)).instructions;
    expect(toHex(limit?.data)).toBe("02c05c1500");
    expect(rest).toHaveLength(1);
  });

  it("takes accounts from a lookup table, but never a signer or a program", () => {
    const compiled = message(
      compile({ ...plan, lookupTables: { [TABLE]: [ACCOUNT, EVENT_AUTHORITY_ADDRESS, PAYER] } }),
    );
    expect(compiled.staticAccounts[0]).toBe(PAYER);
    expect([...compiled.staticAccounts].sort()).toEqual(
      [PAYER, COMPUTE_BUDGET_PROGRAM_ADDRESS, BALLAST_PROGRAM_ADDRESS].sort(),
    );
    expect(compiled.addressTableLookups).toEqual([
      { lookupTableAddress: TABLE, writableIndexes: [0], readonlyIndexes: [1] },
    ]);
  });
});

describe("simulate", () => {
  const rpcSaying = (value: object) =>
    ({
      simulateTransaction: (_wire: string, config: object) => ({
        send: async () => {
          expect(config).toMatchObject({ sigVerify: false, replaceRecentBlockhash: true });
          return { value };
        },
      }),
    }) as unknown as Parameters<typeof simulate>[0];

  it("reports the compute units a transaction used and what its payer is left with", async () => {
    const rpc = rpcSaying({
      err: null,
      logs: ["Program log: ok"],
      unitsConsumed: 31_337n,
      accounts: [{ lamports: 990_000n }],
    });
    expect(await simulate(rpc, plan)).toEqual({
      ok: true,
      units: 31_337,
      payerAfter: 990_000n,
      logs: ["Program log: ok"],
    });
  });

  it("names the program's error when the program refused", async () => {
    const err = { InstructionError: [1, { Custom: 0xba110101 }] };
    const refused = await simulate(rpcSaying({ err, logs: null, unitsConsumed: 900n }), plan);
    expect(refused).toMatchObject({
      ok: false,
      error: err,
      programError: { name: "MissingSignature" },
      logs: [],
      units: 900,
    });
  });

  it("keeps an error that is not the program's as the RPC gave it", async () => {
    const refused = await simulate(rpcSaying({ err: "AccountNotFound", logs: [] }), plan);
    expect(refused).toMatchObject({ ok: false, error: "AccountNotFound", programError: undefined });
  });
});

describe("ranOutOfCompute", () => {
  const failed = (reason: unknown, logs: readonly string[] = [], units = 300_000) => ({
    error: { InstructionError: [2, reason] },
    logs,
    units,
  });

  it("knows the meter running dry at a call, and inside a program by the runtime's line", () => {
    expect(ranOutOfCompute(failed("ComputationalBudgetExceeded"))).toBe(true);
    expect(
      ranOutOfCompute(
        failed("ProgramFailedToComplete", [
          "Program 111 failed: exceeded CUs meter at BPF instruction",
        ]),
      ),
    ).toBe(true);
  });

  it("takes cut logs, or every unit of the limit used, for the same", () => {
    expect(ranOutOfCompute(failed("ProgramFailedToComplete", ["Log truncated"]))).toBe(true);
    expect(ranOutOfCompute(failed("ProgramFailedToComplete", [], 1_400_000))).toBe(true);
    expect(ranOutOfCompute(failed("ProgramFailedToComplete", [], 900_000), 900_000)).toBe(true);
  });

  it("does not take a panic with its logs whole, or another failure, for want of compute", () => {
    expect(
      ranOutOfCompute(failed("ProgramFailedToComplete", ["Program log: panicked at src/lib.rs"])),
    ).toBe(false);
    expect(ranOutOfCompute(failed({ Custom: 0xba110101 }))).toBe(false);
    expect(ranOutOfCompute({ error: "AccountNotFound", logs: [] })).toBe(false);
  });
});

describe("confirmTransaction", () => {
  /** An RPC that answers with each status in turn, at the block heights given. */
  const rpcSeeing = (statuses: readonly unknown[], heights: readonly bigint[]) => {
    const waits: number[] = [];
    let status = 0;
    let height = 0;
    const rpc = {
      getSignatureStatuses: () => ({
        send: async () => ({ value: [statuses[Math.min(status++, statuses.length - 1)]] }),
      }),
      getBlockHeight: () => ({
        send: async () => heights[Math.min(height++, heights.length - 1)],
      }),
    } as unknown as Parameters<typeof confirmTransaction>[0];
    const wait = async (ms: number) => void waits.push(ms);
    return { rpc, wait, waits };
  };

  it("waits until the transaction is confirmed", async () => {
    const { rpc, wait, waits } = rpcSeeing(
      [null, { err: null, confirmationStatus: "processed" }, { confirmationStatus: "confirmed" }],
      [90n],
    );
    expect(await confirmTransaction(rpc, SIGNATURE, 100n, { wait, interval: 250 })).toEqual({
      status: "confirmed",
    });
    expect(waits).toEqual([250, 250]);
  });

  it("reports a transaction that failed, with the program's error", async () => {
    const err = { InstructionError: [2, { Custom: 0xba110003 }] };
    const { rpc, wait } = rpcSeeing([{ err, confirmationStatus: "confirmed" }], [90n]);
    expect(await confirmTransaction(rpc, SIGNATURE, 100n, { wait })).toMatchObject({
      status: "failed",
      programError: { name: "ZeroAmount" },
    });
  });

  it("gives up once the chain is past the last block the transaction could land in", async () => {
    const { rpc, wait, waits } = rpcSeeing([null], [100n, 101n]);
    expect(await confirmTransaction(rpc, SIGNATURE, 100n, { wait })).toEqual({ status: "expired" });
    expect(waits).toHaveLength(1);
  });

  it("finds a transaction that landed in its last block", async () => {
    const { rpc, wait } = rpcSeeing([null, { confirmationStatus: "finalized" }], [101n]);
    expect(await confirmTransaction(rpc, SIGNATURE, 100n, { wait })).toEqual({
      status: "confirmed",
    });
  });
});
