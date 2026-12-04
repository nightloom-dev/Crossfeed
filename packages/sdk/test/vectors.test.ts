/**
 * The program's golden vectors (`programs/ballast/vectors/`, written by
 * `programs/ballast/tests/golden`): the SDK must decode and build every one exactly.
 * JSON in the vectors writes 64-bit integers as strings and bytes as hex.
 */
import { readFileSync } from "node:fs";
import type { Settings } from "@ballast/math";
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { PROGRAM_ERRORS } from "../src/errors.generated.js";
import {
  applySettingsInstruction,
  BALLAST_PROGRAM_ADDRESS,
  BallastDecodeError,
  borrowInstruction,
  cancelOrdersInstruction,
  claimMarginInstruction,
  closeTokenAccountInstruction,
  createAccountInstruction,
  decodeBallastAccount,
  decodeEvent,
  depositCollateralInstruction,
  depositMarginInstruction,
  EVENT_AUTHORITY_ADDRESS,
  findBallastAccountAddress,
  finishWithdrawalInstruction,
  INSTRUCTION_TAG,
  type KaminoAccounts,
  type KaminoReserve,
  type KaminoReserveAccounts,
  KLEND_PROGRAM_ADDRESS,
  openKaminoInstruction,
  openPhoenixInstruction,
  type PhoenixAccounts,
  placeOrderInstruction,
  programErrorFromCode,
  reducePositionInstruction,
  reduceTradingInstruction,
  repayInstruction,
  repayLendingInstruction,
  returnExcessInstruction,
  topUpTradingInstruction,
  updateSettingsInstruction,
  withdrawCollateralInstruction,
  withdrawLamportsInstruction,
  withdrawMarginInstruction,
  withdrawTokensInstruction,
} from "../src/index.js";
import { expectGenerated, fromHex, toJson } from "./helpers.js";

function vectors<T>(name: string): T {
  const url = new URL(`../../../programs/ballast/vectors/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

interface Case {
  readonly case: string;
  readonly data: string;
}

describe("accounts.json", () => {
  const file = vectors<{
    readonly accounts: readonly (Case & { readonly account: unknown })[];
    readonly rejected: readonly (Case & { readonly error: string })[];
  }>("accounts");

  it.each(file.accounts)("decodes $case", ({ data, account }) => {
    expect(toJson(decodeBallastAccount(fromHex(data)))).toEqual(account);
  });

  it.each(file.rejected)("refuses $case", ({ data, error }) => {
    expect(() => decodeBallastAccount(fromHex(data))).toThrow(
      expect.objectContaining({ reason: error }),
    );
  });
});

describe("events.json", () => {
  const file = vectors<{
    readonly events: readonly (Case & { readonly event: unknown })[];
    readonly newer: readonly (Case & { readonly event: unknown })[];
    readonly unknown: readonly (Case & { readonly unknown: Record<string, unknown> })[];
    readonly rejected: readonly Case[];
  }>("events");

  it.each([...file.events, ...file.newer])("decodes $case", ({ data, event }) => {
    expect(toJson(decodeEvent(fromHex(data)))).toEqual(event);
  });

  it.each(file.unknown)("names $case", ({ data, unknown }) => {
    expect(toJson(decodeEvent(fromHex(data)))).toEqual({ name: "Unknown", ...unknown });
  });

  it.each(file.rejected)("refuses $case", ({ data }) => {
    expect(() => decodeEvent(fromHex(data))).toThrow(BallastDecodeError);
  });
});

interface InstructionSpec {
  readonly name: string;
  readonly tag: number;
  readonly permissionless: boolean;
  readonly argumentsLength: number;
  readonly accounts: readonly {
    readonly name: string;
    readonly signer: boolean;
    readonly writable: boolean;
    readonly address?: string;
  }[];
}

interface SettingsJson extends Omit<Settings, "returnThreshold"> {
  readonly returnThreshold: string;
}

interface InstructionCase {
  readonly case: string;
  readonly instruction: string;
  readonly args: {
    readonly index?: number;
    readonly settings?: SettingsJson;
    readonly amount?: string;
    readonly side?: "buy" | "sell";
    readonly baseLots?: string;
    readonly priceLimit?: string;
  };
  readonly accounts: readonly {
    readonly name: string;
    readonly address: Address;
    readonly signer: boolean;
    readonly writable: boolean;
  }[];
  readonly data: string;
}

describe("instructions.json", () => {
  const file = vectors<{
    readonly program: string;
    readonly eventAuthority: string;
    readonly instructions: readonly InstructionSpec[];
    readonly addresses: readonly {
      readonly case: string;
      readonly owner: Address;
      readonly index: number;
      readonly address: string;
      readonly bump: number;
    }[];
    readonly cases: readonly InstructionCase[];
  }>("instructions");

  it("has the program's addresses", () => {
    expect(BALLAST_PROGRAM_ADDRESS).toBe(file.program);
    expect(EVENT_AUTHORITY_ADDRESS).toBe(file.eventAuthority);
  });

  it("has a tag for every instruction, and every instruction for a tag", () => {
    expect(Object.fromEntries(file.instructions.map((ix) => [ix.name, ix.tag]))).toEqual(
      INSTRUCTION_TAG,
    );
  });

  it.each(file.addresses)("derives $case", async ({ owner, index, address, bump }) => {
    expect(await findBallastAccountAddress(owner, index)).toEqual({ address, bump });
  });

  it.each(file.cases)("builds $instruction: $case", (vector) => {
    const ix = build(vector);
    const spec = file.instructions.find((s) => s.name === vector.instruction);
    expect(spec).toBeDefined();
    expect(ix.data?.length).toBe(1 + (spec?.argumentsLength ?? NaN));
    expect(ix.programAddress).toBe(file.program);
    expect(
      ix.accounts?.map((meta, i) => ({
        name: vector.accounts[i]?.name,
        address: meta.address,
        signer:
          meta.role === AccountRole.READONLY_SIGNER || meta.role === AccountRole.WRITABLE_SIGNER,
        writable: meta.role === AccountRole.WRITABLE || meta.role === AccountRole.WRITABLE_SIGNER,
      })),
    ).toEqual(vector.accounts);
    expect(toJson(ix.data)).toBe(vector.data);
  });

  it("has a case for every instruction", () => {
    const covered = new Set(file.cases.map((c) => c.instruction));
    expect(file.instructions.filter((ix) => !covered.has(ix.name))).toEqual([]);
  });
});

function build(vector: InstructionCase): Instruction {
  const account = (name: string): Address => {
    const found = vector.accounts.find((a) => a.name === name);
    if (found === undefined) {
      throw new Error(`no account ${name} in ${vector.case}`);
    }
    return found.address;
  };
  const settings = (): Settings => {
    const s = vector.args.settings;
    if (s === undefined) {
      throw new Error(`no settings in ${vector.case}`);
    }
    return { ...s, returnThreshold: BigInt(s.returnThreshold) };
  };
  switch (vector.instruction) {
    case "createAccount":
      return createAccountInstruction({
        owner: account("owner"),
        account: account("account"),
        index: vector.args.index ?? NaN,
        settings: settings(),
      });
    case "updateSettings":
      return updateSettingsInstruction({
        owner: account("owner"),
        account: account("account"),
        settings: settings(),
      });
    case "applySettings":
      return applySettingsInstruction({ account: account("account") });
    default:
      return buildOwner(vector, account);
  }
}

/**
 * The owner's venue instructions, from a case's accounts by name. An account the case does
 * not list is one the instruction does not take: the klend program stands for it here, as
 * it does on chain for a farm or an oracle a reserve lacks.
 */
function buildOwner(vector: InstructionCase, account: (name: string) => Address): Instruction {
  const listed = (name: string): Address =>
    vector.accounts.find((a) => a.name === name)?.address ?? KLEND_PROGRAM_ADDRESS;
  /** `null` for the klend program: how the SDK names an account the reserve lacks. */
  const optional = (name: string): Address | null =>
    listed(name) === KLEND_PROGRAM_ADDRESS ? null : listed(name);
  const side = (name: "collateral" | "debt"): KaminoReserveAccounts => ({
    address: listed(`${name}Reserve`),
    reserve: {
      oracles: [
        optional(`${name}Pyth`),
        optional(`${name}SwitchboardPrice`),
        optional(`${name}SwitchboardTwap`),
        optional(`${name}ScopePrices`),
      ],
      liquidityMint: listed(`${name}LiquidityMint`),
      liquiditySupplyVault: listed(`${name}LiquidityVault`),
      liquidityFeeVault: listed(`${name}FeeVault`),
      collateralMint: listed(`${name}ReserveCollateralMint`),
      collateralSupplyVault: listed(`${name}ReserveCollateralVault`),
    } satisfies Partial<KaminoReserve> as Partial<KaminoReserve> as KaminoReserve,
    farm: optional(`${name}ReserveFarm`),
    farmUserState: optional(`${name}ObligationFarm`),
    tokenAccount: listed(`${name}TokenAccount`),
  });
  const kamino = (): KaminoAccounts => ({
    market: listed("lendingMarket"),
    marketAuthority: listed("lendingMarketAuthority"),
    obligation: listed("obligation"),
    userMetadata: listed("userMetadata"),
    collateral: side("collateral"),
    debt: side("debt"),
  });
  const phoenix: PhoenixAccounts = {
    traderAccount: listed("traderAccount"),
    usdcTokenAccount: listed("usdcAccount"),
    phoenixUsdcTokenAccount: listed("phoenixUsdcAccount"),
  };
  const market = { orderbook: listed("orderbook"), splines: listed("splines") };
  const amount = BigInt(vector.args.amount ?? -1);
  // A remedy has a caller, and no owner.
  const who = { owner: listed("owner"), account: account("account") };
  const order = {
    side: vector.args.side ?? "buy",
    baseLots: BigInt(vector.args.baseLots ?? -1),
    priceLimit: BigInt(vector.args.priceLimit ?? -1),
  };
  switch (vector.instruction) {
    case "openKamino":
      return openKaminoInstruction({ ...who, kamino: kamino() });
    case "openPhoenix":
      return openPhoenixInstruction({
        ...who,
        traderAccount: phoenix.traderAccount,
        markets: [0, 1, 2]
          .map((i) => ({ orderbook: account(`orderbook${i}`), splines: account(`splines${i}`) }))
          .filter((m) => m.orderbook !== BALLAST_PROGRAM_ADDRESS),
      });
    case "depositCollateral":
      return depositCollateralInstruction({ ...who, kamino: kamino(), amount });
    case "withdrawCollateral":
      return withdrawCollateralInstruction({ ...who, kamino: kamino(), collateralAmount: amount });
    case "borrow":
      return borrowInstruction({ ...who, kamino: kamino(), amount });
    case "repay":
      return repayInstruction({ ...who, kamino: kamino(), amount });
    case "depositMargin":
      return depositMarginInstruction({ ...who, phoenix, amount });
    case "withdrawMargin":
      return withdrawMarginInstruction({ ...who, phoenix, amount });
    case "claimMargin":
      return claimMarginInstruction({ ...who, phoenix });
    case "placeOrder":
      return placeOrderInstruction({ ...who, phoenix, market, order });
    case "reducePosition":
      return reducePositionInstruction({ ...who, phoenix, market, order });
    case "cancelOrders":
      return cancelOrdersInstruction({ ...who, phoenix, market });
    case "withdrawTokens":
      return withdrawTokensInstruction({
        ...who,
        source: account("source"),
        destination: account("destination"),
        amount,
      });
    case "closeTokenAccount":
      return closeTokenAccountInstruction({ ...who, tokenAccount: account("tokenAccount") });
    case "withdrawLamports":
      return withdrawLamportsInstruction(who);
    case "topUpTrading":
    case "repayLending":
    case "returnExcess":
    case "reduceTrading":
    case "finishWithdrawal": {
      // The autopilot's lists name the debt token and its account as Phoenix's groups do.
      const { debt, ...rest } = kamino();
      const remedy = {
        caller: account("caller"),
        account: account("account"),
        kamino: {
          ...rest,
          debt: {
            ...debt,
            reserve: { ...debt.reserve, liquidityMint: listed("usdcMint") },
            tokenAccount: listed("usdcAccount"),
          },
        },
        phoenix,
      };
      switch (vector.instruction) {
        case "topUpTrading":
          return topUpTradingInstruction(remedy);
        case "repayLending":
          return repayLendingInstruction(remedy);
        case "returnExcess":
          return returnExcessInstruction(remedy);
        case "reduceTrading":
          return reduceTradingInstruction({
            ...remedy,
            markets: [0, 1, 2]
              .map((i) => ({
                orderbook: account(`orderbook${i}`),
                splines: account(`splines${i}`),
              }))
              .filter((m) => m.orderbook !== BALLAST_PROGRAM_ADDRESS),
          });
        default:
          return finishWithdrawalInstruction({ ...remedy, payoutAccount: listed("payoutAccount") });
      }
    }
    default:
      throw new Error(`no builder for ${vector.instruction}`);
  }
}

interface ErrorVector {
  readonly code: number;
  readonly hex: string;
  readonly name: string;
  readonly area: string;
  readonly description: string;
}

describe("errors.json", () => {
  const file = vectors<{ readonly errors: readonly ErrorVector[] }>("errors");

  it("is in src/errors.generated.ts", () => {
    expectGenerated(
      new URL("../src/errors.generated.ts", import.meta.url),
      errorsSource(file.errors),
    );
    expect(PROGRAM_ERRORS).toEqual(
      file.errors.map(({ code, name, area, description }) => ({ code, name, area, description })),
    );
  });

  it.each(file.errors)("names $hex", ({ code, name }) => {
    expect(programErrorFromCode(code)?.name).toBe(name);
  });
});

function errorsSource(errors: readonly ErrorVector[]): string {
  const rows = errors.map(
    (e) =>
      `  { code: 0x${e.code.toString(16)}, name: ${JSON.stringify(e.name)}, area: ${JSON.stringify(e.area)}, description: ${JSON.stringify(e.description)} },`,
  );
  return [
    "// Generated from programs/ballast/vectors/errors.json by `make vectors` (test/vectors.test.ts). Do not edit.",
    "",
    "/** The program's errors, as `docs/reference/errors.md` lists them. */",
    "export const PROGRAM_ERRORS = [",
    ...rows,
    "] as const;",
    "",
  ].join("\n");
}
