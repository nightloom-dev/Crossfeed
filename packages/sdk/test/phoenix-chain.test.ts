/**
 * Phoenix read from the chain: an RPC faked from an order book's header and Hawkeye's views,
 * laid out as `docs/reference/venues.md` has them. Nothing here touches the network. The
 * figures are a mainnet trader's of 2026-12-05, for whom the API answered the same.
 */
import { readFileSync } from "node:fs";
import {
  type Address,
  address,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  BALLAST_PROGRAM_ADDRESS,
  findBallastAccountAddress,
  HAWKEYE_VIEWS,
  JLP_RESERVE_ADDRESS,
  ORDERBOOK_DISCRIMINANT,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_ORDERBOOKS,
  phoenixTraderAddress,
  RESERVE_DISCRIMINATOR,
  readAccount,
  readPhoenix,
  readWallet,
} from "../src/index.js";
import { fromHex } from "./helpers.js";

const OWNER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const SOMEONE = address("JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG");
/** The order books in the order of their asset ids: SOL 0, BTC 1, ETH 2. */
const BOOKS: readonly Address[] = [
  PHOENIX_ORDERBOOKS.sol,
  PHOENIX_ORDERBOOKS.btc,
  PHOENIX_ORDERBOOKS.eth,
];
const SYMBOLS = ["SOL", "BTC", "ETH"];
const DECIMALS = [2, 4, 3];
/** Mark prices in ticks; a tick is 100 quote lots per base lot in every book. */
const MARKS = [5_458n, 42_731n, 12_846n];

const laid = (size: number, magic: Uint8Array, write: (view: DataView) => void) => {
  const bytes = new Uint8Array(size);
  bytes.set(magic);
  write(new DataView(bytes.buffer));
  return bytes;
};
const header = (assetId: number) =>
  laid(64, ORDERBOOK_DISCRIMINANT, (view) => {
    view.setInt8(9, DECIMALS[assetId] as number);
    view.setUint32(32, assetId, true);
    new Uint8Array(view.buffer).set(new TextEncoder().encode(SYMBOLS[assetId]), 40);
    view.setBigUint64(56, 100n, true);
  });
const marginView = (positions: number) =>
  laid(112, HAWKEYE_VIEWS.margin.magic, (view) => {
    view.setUint16(8, 1, true);
    view.setUint16(10, positions, true);
    view.setBigInt64(16, 282_695_292_084n, true);
    view.setBigInt64(24, 234_938_852_284n, true);
    view.setBigUint64(56, 88_966_233_250n, true);
  });
const assetView = (assetId: number, baseLots: bigint, entry: bigint) =>
  laid(128, HAWKEYE_VIEWS.asset.magic, (view) => {
    view.setUint32(8, assetId, true);
    view.setUint16(12, 1, true);
    view.setUint8(14, baseLots === 0n ? 0 : 1);
    view.setBigInt64(24, baseLots, true);
    view.setBigUint64(48, entry, true);
  });
const bboView = (mark: bigint) =>
  laid(64, HAWKEYE_VIEWS.bbo.magic, (view) => {
    view.setUint16(8, 1, true);
    view.setBigUint64(32, mark, true);
  });

type Stored = { readonly owner: Address; readonly data: readonly [string, "base64"] };
const stored = (owner: Address, data: Uint8Array): Stored => ({
  owner,
  data: [Buffer.from(data).toString("base64"), "base64"],
});

/** Short 0.0643 BTC, long 2.126 ETH, nothing in SOL: `positions` is what `ViewMargin` counts. */
const held = (positions = 2) => ({
  margin: marginView(positions),
  assets: [assetView(0, 0n, 0n), assetView(1, -643n, 5_091_724n), assetView(2, 2_126n, 1_554_650n)],
});

/**
 * An RPC with the three order books, a trader account for `wallet` if `trader` is given, and
 * `more`; it answers each simulated view, and keeps who each was simulated as.
 */
async function chainWith(
  wallet: Address,
  trader: ReturnType<typeof held> | null,
  more: ReadonlyMap<Address, Stored> = new Map(),
) {
  const accounts = new Map<Address, Stored>([
    ...BOOKS.map((book, id) => [book, stored(PHOENIX_ETERNAL_ADDRESS, header(id))] as const),
    ...more,
  ]);
  if (trader !== null) {
    accounts.set(
      await phoenixTraderAddress(wallet),
      stored(PHOENIX_ETERNAL_ADDRESS, new Uint8Array(64)),
    );
  }
  const payers: Address[] = [];
  const rpc = {
    getProgramAccounts: () => ({ send: async () => [] }),
    getMultipleAccounts: (addresses: readonly Address[]) => ({
      send: async () => ({
        context: { slot: 7n },
        value: addresses.map((at) => accounts.get(at) ?? null),
      }),
    }),
    simulateTransaction: (wire: string) => ({
      send: async () => {
        const message = getCompiledTransactionMessageDecoder().decode(
          getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes,
        );
        payers.push(message.staticAccounts[0] as Address);
        // The view is the last instruction, after the compute budget's.
        const asked = "instructions" in message ? message.instructions.at(-1) : undefined;
        const data = new Uint8Array(asked?.data ?? []);
        const is = (kind: keyof typeof HAWKEYE_VIEWS) =>
          HAWKEYE_VIEWS[kind].instruction.every((byte, at) => data[at] === byte);
        // `ViewBbo` names the order book before its splines, last.
        const book = message.staticAccounts[asked?.accountIndices?.at(-2) ?? 0] as Address;
        const answer = is("margin")
          ? trader?.margin
          : is("asset")
            ? trader?.assets[new DataView(data.buffer).getUint32(8, true)]
            : bboView(MARKS[BOOKS.indexOf(book)] ?? 0n);
        return {
          context: { slot: 9n },
          value: {
            err: null,
            logs: [],
            returnData: {
              programId: PHOENIX_HAWKEYE_ADDRESS,
              data: [Buffer.from(answer ?? []).toString("base64"), "base64"],
            },
          },
        };
      },
    }),
  } as unknown as Parameters<typeof readWallet>[0];
  return { rpc, payers };
}

/** A klend reserve that says nothing but its price: $3.50, as U68F60. */
const reserve = new Uint8Array(8 + 8616);
reserve.set(RESERVE_DISCRIMINATOR);
new DataView(reserve.buffer).setBigUint64(248, (7n << 60n) / 2n, true);
const kamino = new Map([[JLP_RESERVE_ADDRESS, stored(SOMEONE, reserve)]]);

const down = { fetch: (async () => new Response(null, { status: 503 })) as typeof fetch };
const never = {
  fetch: (async () => {
    throw new Error("the API was asked");
  }) as typeof fetch,
};

describe("readPhoenix", () => {
  it("reads the markets and the cross-margin account as the API gives them", async () => {
    const { rpc, payers } = await chainWith(OWNER, held());
    const { trader, markets } = await readPhoenix(rpc, SOMEONE, OWNER);
    expect([...markets.values()]).toEqual([
      { symbol: "SOL", baseLotsDecimals: 2, markPrice: 54_580_000n },
      { symbol: "BTC", baseLotsDecimals: 4, markPrice: 42_731_000_000n },
      { symbol: "ETH", baseLotsDecimals: 3, markPrice: 1_284_600_000n },
    ]);
    expect(trader).toEqual({
      slot: 9n,
      subaccounts: [
        {
          index: 0,
          collateral: 282_695_292_084n,
          positions: [
            { symbol: "BTC", baseLots: -643n, entryPrice: 50_917_240_000n, liquidationPrice: null },
            { symbol: "ETH", baseLots: 2_126n, entryPrice: 1_554_650_000n, liquidationPrice: null },
          ],
          margin: {
            effectiveCollateral: 234_938_852_284n,
            maintenance: 88_966_233_250n,
            riskTier: "safe",
          },
        },
      ],
    });
    // Three prices, the margin and three assets, each simulated as the payer given.
    expect(payers).toEqual(Array.from({ length: 7 }, () => SOMEONE));
  });

  it("reads no subaccounts for a wallet without a trader account, and asks no view of it", async () => {
    const { rpc, payers } = await chainWith(OWNER, null);
    const { trader, markets } = await readPhoenix(rpc, SOMEONE, OWNER);
    expect(trader).toEqual({ slot: 7n, subaccounts: [] });
    expect(markets.size).toBe(3);
    expect(payers).toHaveLength(3);
  });

  it("refuses a trader with a position or orders in a market it did not read", async () => {
    const { rpc } = await chainWith(OWNER, held(3));
    await expect(readPhoenix(rpc, SOMEONE, OWNER)).rejects.toMatchObject({
      name: "VenueDataError",
      program: "UnpinnedPosition",
    });
  });

  it("refuses an order book that is not one", async () => {
    const { rpc } = await chainWith(OWNER, null);
    await expect(readPhoenix(rpc, SOMEONE, OWNER, [SOMEONE])).rejects.toMatchObject({
      program: "NotAMarket",
    });
  });
});

describe("readWallet", () => {
  it("reads Phoenix from the chain when the API fails and a payer is given", async () => {
    const { rpc } = await chainWith(OWNER, held(), kamino);
    const read = await readWallet(rpc, OWNER, { ...down, payer: OWNER });
    expect(read.prices).toEqual({ sol: 54_580_000n, btc: 42_731_000_000n, eth: 1_284_600_000n });
    expect(read.phoenix.subaccounts[0]?.positions).toHaveLength(2);
    // Without a payer the API's failure is the reading's.
    await expect(readWallet(rpc, OWNER, down)).rejects.toThrow("HTTP 503");
  });

  it("never asks the API when told to read the chain alone, which needs a payer", async () => {
    const { rpc } = await chainWith(OWNER, held(), kamino);
    const read = await readWallet(rpc, OWNER, { ...never, payer: OWNER, chainOnly: true });
    expect(read.markets.get("BTC")?.baseLotsDecimals).toBe(4);
    await expect(readWallet(rpc, OWNER, { ...never, chainOnly: true })).rejects.toThrow(TypeError);
  });
});

describe("readAccount", () => {
  it("simulates the views as the account's owner", async () => {
    const vectors = JSON.parse(
      readFileSync(
        new URL("../../../programs/ballast/vectors/accounts.json", import.meta.url),
        "utf8",
      ),
    ) as { readonly accounts: readonly { readonly case: string; readonly data: string }[] };
    const opened = vectors.accounts.find((vector) => vector.case.startsWith("both venues open"));
    const { address: at } = await findBallastAccountAddress(OWNER, 0);
    const { rpc, payers } = await chainWith(
      at,
      held(),
      new Map([...kamino, [at, stored(BALLAST_PROGRAM_ADDRESS, fromHex(opened?.data ?? ""))]]),
    );
    const reading = await readAccount(rpc, at, { phoenix: down });
    // 0.0643 BTC short and 2.126 ETH long, in billionths, at the entries the chain has.
    expect(reading?.model).toMatchObject({
      margin: 282_695_292_084n,
      positions: {
        btc: { size: -64_300_000n, entry: 50_917_240_000n },
        eth: { size: 2_126_000_000n, entry: 1_554_650_000n },
      },
    });
    expect(new Set(payers)).toEqual(new Set([OWNER]));
  });
});
