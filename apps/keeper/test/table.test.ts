import {
  ACCOUNT_SIZE,
  compile,
  consumeWithdrawQueueInstruction,
  decodeBallastAccount,
  decodeKaminoReserve,
  JLP_MARKET_ADDRESS,
  JLP_RESERVE_ADDRESS,
  type KaminoReserve,
  KLEND_PROGRAM_ADDRESS,
  phoenixSplinesAddress,
  SYSTEM_PROGRAM_ADDRESS,
  USDC_RESERVE_ADDRESS,
  uncrossCrankInstruction,
} from "@ballast/sdk";
import {
  AccountRole,
  type Address,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { SIMULATION_LIFETIME } from "../src/chain.js";
import { MAX_TRANSACTION_SIZE } from "../src/executor.js";
import {
  finishInstruction,
  missingAccountCreates,
  PROBE_ORDER,
  remedyInstruction,
  resolveVenues,
} from "../src/remedies.js";
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
  createLookupTableInstruction,
  EXTEND_BATCH,
  extendLookupTableInstruction,
  freezeLookupTableInstruction,
  lookupTableAddress,
  MAX_TABLE_ADDRESSES,
  sharedAddresses,
  tableTransactions,
} from "../src/table.js";
import { KEY, ORDERBOOK } from "./fake.js";
import { TABLE, testChain, testTableAddresses } from "./harness.js";

const A = KEY(101);
const AUTHORITY = KEY(7);

describe("the shared addresses", () => {
  it("name each once: programs, the market, the reserves' accounts and each market's", async () => {
    const addresses = await testTableAddresses();
    expect(new Set(addresses).size).toBe(addresses.length);
    expect(addresses).toContain(KLEND_PROGRAM_ADDRESS);
    expect(addresses).toContain(JLP_MARKET_ADDRESS);
    expect(addresses).toContain(JLP_RESERVE_ADDRESS);
    expect(addresses).toContain(ORDERBOOK);
    expect(addresses).toContain(await phoenixSplinesAddress(ORDERBOOK));
  });

  it("are refused beyond what a table holds", async () => {
    const reserves = Array.from({ length: MAX_TABLE_ADDRESSES }, (_, i) => ({
      address: KEY(i % 250),
      reserve: { ...({} as KaminoReserve), oracles: [null, null, null, null] } as never,
    }));
    await expect(
      sharedAddresses({ market: JLP_MARKET_ADDRESS, reserves, markets: [] }),
    ).rejects.toThrow(RangeError);
  });
});

describe("the table's instructions", () => {
  it("derive its address from the authority and the slot, little-endian", async () => {
    const slot = 0x0102_0304_0506n;
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, slot, true);
    const [expected, bump] = await getProgramDerivedAddress({
      programAddress: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
      seeds: [getAddressEncoder().encode(AUTHORITY), bytes],
    });
    expect(await lookupTableAddress(AUTHORITY, slot)).toEqual({ address: expected, bump });
  });

  it("are the program's bincode: a u32 variant, then its fields", () => {
    const create = createLookupTableInstruction({
      table: TABLE,
      authority: AUTHORITY,
      recentSlot: 258n,
      bump: 254,
    });
    expect([...(create.data ?? [])]).toEqual([0, 0, 0, 0, 2, 1, 0, 0, 0, 0, 0, 0, 254]);
    expect(create.accounts?.map((meta) => meta.role)).toEqual([
      AccountRole.WRITABLE,
      AccountRole.READONLY_SIGNER,
      AccountRole.WRITABLE_SIGNER,
      AccountRole.READONLY,
    ]);
    expect(create.accounts?.[3]?.address).toBe(SYSTEM_PROGRAM_ADDRESS);
    const extend = extendLookupTableInstruction({
      table: TABLE,
      authority: AUTHORITY,
      addresses: [KEY(1), KEY(2)],
    });
    expect([...(extend.data ?? [])].slice(0, 12)).toEqual([2, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]);
    expect(extend.data?.length).toBe(12 + 64);
    expect([...(extend.data ?? [])].slice(12, 44)).toEqual(Array(32).fill(1));
    const freeze = freezeLookupTableInstruction({ table: TABLE, authority: AUTHORITY });
    expect([...(freeze.data ?? [])]).toEqual([1, 0, 0, 0]);
    expect(freeze.accounts?.map((meta) => meta.role)).toEqual([
      AccountRole.WRITABLE,
      AccountRole.READONLY_SIGNER,
    ]);
  });

  it("fill the table in batches, and freeze it on its own", () => {
    const addresses = Array.from({ length: 2 * EXTEND_BATCH + 5 }, (_, i) => KEY(i + 1));
    const steps = tableTransactions({
      table: TABLE,
      authority: AUTHORITY,
      recentSlot: 1n,
      bump: 255,
      addresses,
    });
    expect(steps.fill.map((step) => step.length)).toEqual([2, 1, 1]);
    const extended = steps.fill
      .flat()
      .filter((instruction) => instruction.data?.[0] === 2)
      .map((instruction) =>
        Number(new DataView(Uint8Array.from(instruction.data ?? []).buffer).getBigUint64(4, true)),
      );
    expect(extended).toEqual([EXTEND_BATCH, EXTEND_BATCH, 5]);
    expect(steps.freeze).toHaveLength(1);
  });
});

describe("with the table, every transaction the keeper sends", () => {
  it("fits in a packet, with every token account to create and a priority fee", async () => {
    const chain = await testChain();
    await chain.account(A);
    const stored = chain.stored.get(A);
    const account = decodeBallastAccount(stored?.data ?? new Uint8Array(ACCOUNT_SIZE));
    const reserves = new Map<Address, KaminoReserve>(
      [JLP_RESERVE_ADDRESS, USDC_RESERVE_ADDRESS].map((at) => [
        at,
        decodeKaminoReserve(chain.stored.get(at)?.data ?? new Uint8Array()),
      ]),
    );
    const venues = await resolveVenues(A, account, reserves);
    if (venues === null) {
      throw new Error("the venues were not resolved");
    }
    const withCreates = (instructions: Instruction[]) => [
      ...missingAccountCreates(AUTHORITY, A, venues, instructions, new Set()),
      ...instructions,
    ];
    const transactions: Record<string, Instruction[]> = {
      ...Object.fromEntries(
        PROBE_ORDER.map((remedy) => [
          remedy,
          withCreates([remedyInstruction(remedy, AUTHORITY, A, venues)]),
        ]),
      ),
      finishWithdrawal: withCreates([finishInstruction(AUTHORITY, A, venues, KEY(77))]),
      crankAndFinish: withCreates([
        consumeWithdrawQueueInstruction(A, venues.phoenix),
        finishInstruction(AUTHORITY, A, venues, venues.phoenix.phoenixUsdcTokenAccount),
      ]),
      ...Object.fromEntries(
        venues.markets.map((market, i) => [`uncross ${i}`, [uncrossCrankInstruction(market)]]),
      ),
    };
    const addresses = await testTableAddresses();
    const sizes = Object.fromEntries(
      Object.entries(transactions).map(([name, instructions]) => [
        name,
        compile({
          payer: AUTHORITY,
          instructions,
          lifetime: SIMULATION_LIFETIME,
          units: 1_400_000,
          price: 50_000n,
          lookupTables: { [TABLE]: addresses },
        }).length,
      ]),
    );
    for (const [name, size] of Object.entries(sizes)) {
      expect({ name, size: size <= MAX_TRANSACTION_SIZE }).toEqual({ name, size: true });
    }
  });
});
