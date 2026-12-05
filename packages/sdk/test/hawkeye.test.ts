/**
 * Hawkeye's views and Phoenix's withdraw queue as a client reads them. The bytes are the
 * program's own (`programs/ballast/vectors/decisions.json`), and `decision.test.ts` already
 * holds this reading to the program's answers; here: what a simulation does to return data,
 * the instructions, and the queue for one trader.
 */
import { readFileSync } from "node:fs";
import { AccountRole, type Address, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  decodeAssetView,
  decodeMarginView,
  HAWKEYE_VIEWS,
  PHOENIX_HAWKEYE_ADDRESS,
  readWithdrawQueue,
  VenueDataError,
  viewAssetInstruction,
  viewBboInstruction,
  viewMarginInstruction,
  WITHDRAW_QUEUE_LEN,
  withdrawQueueHead,
} from "../src/index.js";
import { fromHex } from "./helpers.js";

interface Case {
  readonly markets: readonly number[];
  readonly queue: {
    readonly length: number;
    readonly runs: readonly (readonly [number, string])[];
  };
  readonly views: readonly string[];
  readonly positions?: readonly string[];
  readonly queued?: { readonly requests: number; readonly amount: string };
}

const file = JSON.parse(
  readFileSync(
    new URL("../../../programs/ballast/vectors/decisions.json", import.meta.url),
    "utf8",
  ),
) as { readonly trader: Address; readonly cases: readonly Case[] };

const queueOf = (vector: Case) => {
  const whole = new Uint8Array(vector.queue.length);
  for (const [offset, hex] of vector.queue.runs) {
    whole.set(fromHex(hex), offset);
  }
  return whole;
};

/** Return data as a simulation records it: without its trailing zero bytes. */
function trimmed(data: Uint8Array): Uint8Array {
  let end = data.length;
  while (end > 0 && data[end - 1] === 0) {
    end -= 1;
  }
  return data.slice(0, end);
}

const refusal = (read: () => unknown) => {
  try {
    read();
  } catch (error) {
    return error instanceof VenueDataError ? error.program : error;
  }
  return undefined;
};

describe("Hawkeye's views", () => {
  const held = file.cases.find(
    (vector) => vector.positions?.[0] === "1" && vector.views.length > 1,
  );
  if (held === undefined) {
    throw new Error("the vectors hold no case with a position");
  }
  const [margin, first] = held.views.map(fromHex) as [Uint8Array, Uint8Array];
  const market = held.markets[0] as number;

  it("read the same from a simulation, which drops trailing zero bytes", () => {
    expect(trimmed(margin).length).toBeLessThan(margin.length);
    expect(decodeMarginView(trimmed(margin), true)).toEqual(decodeMarginView(margin));
    expect(decodeAssetView(trimmed(first), market, true)).toEqual(decodeAssetView(first, market));
    expect(decodeAssetView(first, market)).toMatchObject({ assetId: market, baseLots: 1n });
    expect(decodeMarginView(margin).positionCount).toBe(1);
  });

  it("refuse what the program refuses, by its error", () => {
    // The program has the bytes at their full length: short data is not a view's.
    expect(refusal(() => decodeMarginView(trimmed(margin)))).toBe("UnexpectedReturnData");
    expect(refusal(() => decodeMarginView(first))).toBe("UnexpectedReturnData");
    expect(refusal(() => decodeAssetView(first, market + 1))).toBe("WrongAsset");
    const later = Uint8Array.from(margin);
    later[HAWKEYE_VIEWS.margin.versionAt] = 2;
    expect(refusal(() => decodeMarginView(later))).toBe("UnsupportedReturnVersion");
    // Longer data in version 1 is not version 1's, from a simulation too.
    expect(refusal(() => decodeMarginView(Uint8Array.of(...margin, 1), true))).toBe(
      "UnexpectedReturnData",
    );
  });

  it("are asked of Hawkeye with read-only accounts, the trader or the market last", () => {
    const asked = viewMarginInstruction(file.trader);
    expect(asked.programAddress).toBe(PHOENIX_HAWKEYE_ADDRESS);
    expect(asked.accounts?.map((account) => account.role)).toEqual(
      Array.from({ length: 6 }, () => AccountRole.READONLY),
    );
    expect(asked.accounts?.at(-1)?.address).toBe(file.trader);
    expect(asked.data).toEqual(HAWKEYE_VIEWS.margin.instruction);
    // The asset id, little-endian, then four zero bytes.
    expect(viewAssetInstruction(file.trader, 0x0102).data).toEqual(
      Uint8Array.of(...HAWKEYE_VIEWS.asset.instruction, 2, 1, 0, 0, 0, 0, 0, 0),
    );
    const bbo = viewBboInstruction({ orderbook: file.trader, splines: PHOENIX_HAWKEYE_ADDRESS });
    expect(bbo.accounts).toHaveLength(7);
    expect(bbo.accounts?.at(-1)?.address).toBe(PHOENIX_HAWKEYE_ADDRESS);
  });
});

describe("Phoenix's withdraw queue", () => {
  it("counts the trader's active requests as the program does, in every case of the vectors", () => {
    let withRequests = 0;
    for (const vector of file.cases) {
      if (vector.queued === undefined) {
        continue;
      }
      const reading = readWithdrawQueue(queueOf(vector), file.trader);
      expect({ requests: reading.requests, amount: reading.amount.toString() }).toEqual(
        vector.queued,
      );
      withRequests += reading.requests > 0 ? 1 : 0;
    }
    expect(withRequests).toBeGreaterThan(0);
  });

  it("names the request at the head: the first one still active, whoever asked", () => {
    const queue = queueOf(file.cases[0] as Case);
    const view = new DataView(queue.buffer);
    const encode = getAddressEncoder();
    const other = "Sysvar1nstructions1111111111111111111111111" as Address;
    const wallet = "SysvarRent111111111111111111111111111111111" as Address;
    // Three nodes from the head: another trader's paid request, another's queued one, ours.
    const nodes = [
      { trader: other, state: 4, amount: 7n },
      { trader: other, state: 1, amount: 5_000_000n },
      { trader: file.trader, state: 1, amount: 2_000_000n },
    ];
    view.setUint32(120, 1, true);
    view.setBigUint64(128, BigInt(nodes.length), true);
    for (const [i, node] of nodes.entries()) {
      const at = 144 + 104 * i;
      queue.fill(0, at, at + 104);
      view.setUint32(at + 4, i + 1 < nodes.length ? i + 2 : 0, true);
      queue.set(encode.encode(node.trader), at + 8);
      queue.set(encode.encode(wallet), at + 40);
      view.setBigUint64(at + 72, node.amount, true);
      queue[at + 98] = node.state;
    }
    expect(withdrawQueueHead(queue)).toEqual({ trader: other, wallet, amount: 5_000_000n });
    const reading = readWithdrawQueue(queue, file.trader);
    expect({ requests: reading.requests, amount: reading.amount }).toEqual({
      requests: 1,
      amount: 2_000_000n,
    });
    view.setBigUint64(128, 0n, true);
    expect(withdrawQueueHead(queue)).toBeNull();
    expect(refusal(() => withdrawQueueHead(queue.slice(1)))).toBe("UnreadableWithdrawQueue");
  });

  it("refuses a queue of another size, or a link outside it", () => {
    const queue = queueOf(file.cases[0] as Case);
    expect(queue).toHaveLength(WITHDRAW_QUEUE_LEN);
    expect(refusal(() => readWithdrawQueue(queue.slice(1), file.trader))).toBe(
      "UnreadableWithdrawQueue",
    );
    const linked = Uint8Array.from(queue);
    const header = new DataView(linked.buffer);
    // One request counted, and a head that names node 2,049 of 2,048.
    header.setBigUint64(128, 1n, true);
    header.setUint32(120, 2_049, true);
    expect(refusal(() => readWithdrawQueue(linked, file.trader))).toBe("UnreadableWithdrawQueue");
  });
});
