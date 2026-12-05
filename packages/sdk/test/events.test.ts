/**
 * The walker's cases (ADR 0005, "Vectors": `transactions`): `getTransaction`-shaped
 * transactions, including the forgeries it must refuse.
 */
import { readFileSync } from "node:fs";
import { type Address, address, getBase58Decoder, type Signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  EVENT_AUTHORITY_ADDRESS as AUTHORITY,
  BALLAST_PROGRAM_ADDRESS as BALLAST,
  BallastDecodeError,
  createAccountInstruction,
  decodeCreateAccountData,
  decodeEvent,
  findEventAuthorityAddress,
  readEmittedEvents,
  readHistory,
  readTransactionEvents,
  readUnknownEventHeader,
  type TransactionInstruction,
  type TransactionWithMeta,
} from "../src/index.js";
import { DEFAULT_SETTINGS } from "../src/risk/market.js";
import { fromHex } from "./helpers.js";

const events = JSON.parse(
  readFileSync(new URL("../../../programs/ballast/vectors/events.json", import.meta.url), "utf8"),
) as { readonly events: readonly { readonly data: string }[] };
const CREATED = fromHex(events.events[0]?.data ?? "");
const APPLIED = fromHex(events.events[1]?.data ?? "");
const base58 = (bytes: Uint8Array): string => getBase58Decoder().decode(bytes);

const OWNER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const ACCOUNT = address("HJHTAG7RttPBQkALyAHPjcnj9ibkvNh7QmytJtZRBgF5");
const KAMINO = address("KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD");
const OTHER = address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");

/** Account keys: 0 owner, 1 account, 2 Ballast, 3 event authority, 4 Kamino, 5 another program. */
const KEYS: readonly Address[] = [OWNER, ACCOUNT, BALLAST, AUTHORITY, KAMINO, OTHER];
const I = { owner: 0, account: 1, ballast: 2, authority: 3, kamino: 4, other: 5 } as const;

function ix(
  program: number,
  accounts: readonly number[],
  data: Uint8Array,
  stackHeight?: number,
): TransactionInstruction {
  return stackHeight === undefined
    ? { programIdIndex: program, accounts, data: base58(data) }
    : { programIdIndex: program, accounts, data: base58(data), stackHeight };
}

const TOP = ix(I.ballast, [I.owner, I.account, I.authority, I.ballast], new Uint8Array([0x10]), 1);
const event = (data = CREATED, height = 2) => ix(I.ballast, [I.authority], data, height);

function tx(
  inner: readonly TransactionInstruction[],
  options: {
    readonly err?: unknown;
    readonly top?: TransactionInstruction;
    readonly keys?: readonly Address[];
    readonly loaded?: {
      readonly writable: readonly Address[];
      readonly readonly: readonly Address[];
    };
  } = {},
): TransactionWithMeta {
  return {
    transaction: {
      message: { accountKeys: options.keys ?? KEYS, instructions: [options.top ?? TOP] },
    },
    meta: {
      err: options.err ?? null,
      innerInstructions: [{ index: 0, instructions: inner }],
      loadedAddresses: options.loaded ?? { writable: [], readonly: [] },
    },
  };
}

const names = (t: TransactionWithMeta) => readTransactionEvents(t).map((e) => e.name);

describe("readTransactionEvents", () => {
  it("reads an event Ballast emitted to itself", () => {
    const [read] = readTransactionEvents(tx([event()]));
    expect(read).toMatchObject({ name: "SettingsChanged", change: "created", seq: 1n });
  });

  it("keeps the order of events across inner instructions", () => {
    const read = readTransactionEvents(
      tx([event(CREATED), ix(I.kamino, [I.account], new Uint8Array([1]), 2), event(APPLIED)]),
    );
    expect(read.map((e) => (e.name === "SettingsChanged" ? e.change : e.name))).toEqual([
      "created",
      "applied",
    ]);
  });

  it("ignores the tag sent by another program", () => {
    expect(names(tx([ix(I.other, [I.authority], CREATED, 2)]))).toEqual([]);
  });

  it("ignores an event whose first account is not the event authority", () => {
    expect(names(tx([ix(I.ballast, [I.owner], CREATED, 2)]))).toEqual([]);
  });

  it("ignores the tag in a top-level instruction", () => {
    expect(names(tx([], { top: ix(I.ballast, [I.authority], CREATED, 1) }))).toEqual([]);
  });

  it("ignores an event Ballast did not call itself: another program called it", () => {
    const top = ix(I.other, [I.ballast, I.authority], new Uint8Array([7]), 1);
    expect(names(tx([event(CREATED, 2)], { top }))).toEqual([]);
  });

  it("ignores an event called by a venue that Ballast called", () => {
    const venue = ix(I.kamino, [I.account], new Uint8Array([1]), 2);
    expect(names(tx([venue, event(CREATED, 3)]))).toEqual([]);
  });

  it("reads an event after a venue call returned", () => {
    const venue = ix(I.kamino, [I.account], new Uint8Array([1]), 2);
    const nested = ix(I.other, [I.account], new Uint8Array([2]), 3);
    expect(names(tx([venue, nested, event(CREATED, 2)]))).toEqual(["SettingsChanged"]);
  });

  it("reads nothing from a failed transaction", () => {
    expect(names(tx([event()], { err: { InstructionError: [0, { Custom: 1 }] } }))).toEqual([]);
  });

  it("skips a group where an instruction has no stack height", () => {
    expect(names(tx([ix(I.kamino, [I.account], new Uint8Array([1])), event()]))).toEqual([]);
  });

  it("resolves accounts loaded from lookup tables", () => {
    const keys = [OWNER, ACCOUNT, BALLAST];
    const loaded = { writable: [KAMINO], readonly: [AUTHORITY] };
    // Indexes: static 0..2, then writable 3 (Kamino), then read-only 4 (the authority).
    const top = ix(2, [0, 1, 4, 2], new Uint8Array([0x10]), 1);
    expect(names(tx([ix(2, [4], CREATED, 2)], { keys, loaded, top }))).toEqual(["SettingsChanged"]);
    expect(names(tx([ix(2, [3], CREATED, 2)], { keys, loaded, top }))).toEqual([]);
  });

  it("reads raw data, as Yellowstone sends it", () => {
    const raw = {
      programIdIndex: I.ballast,
      accounts: [I.authority],
      data: CREATED,
      stackHeight: 2,
    };
    expect(names(tx([raw]))).toEqual(["SettingsChanged"]);
  });

  it("refuses an authentic event it cannot decode", () => {
    expect(() => readTransactionEvents(tx([event(CREATED.slice(0, -1))]))).toThrow(
      BallastDecodeError,
    );
  });
});

describe("what the indexer reads besides the events", () => {
  it("names the top-level instruction each event came from", () => {
    const [read] = readEmittedEvents(tx([event()]));
    expect(read?.event.name).toBe("SettingsChanged");
    expect(read?.instruction).toEqual({
      index: 0,
      programAddress: BALLAST,
      accounts: [OWNER, ACCOUNT, AUTHORITY, BALLAST],
      data: new Uint8Array([0x10]),
    });
  });

  it("reads an unknown type's account and seq where every type keeps them", () => {
    const unknown = CREATED.slice();
    unknown.fill(0xee, 8, 16);
    const read = decodeEvent(unknown);
    const created = decodeEvent(CREATED);
    expect(read.name).toBe("Unknown");
    expect(created.name).toBe("SettingsChanged");
    if (read.name === "Unknown" && created.name === "SettingsChanged") {
      expect(readUnknownEventHeader(read)).toEqual({ account: created.account, seq: created.seq });
    }
    const short = decodeEvent(unknown.slice(0, 8 + 9));
    expect(short.name === "Unknown" && readUnknownEventHeader(short)).toBeNull();
  });

  it("decodes create_account's data as its builder wrote it", () => {
    const { data } = createAccountInstruction({
      owner: OWNER,
      account: ACCOUNT,
      index: 7,
      settings: DEFAULT_SETTINGS,
    });
    expect(decodeCreateAccountData(data as Uint8Array)).toEqual({
      index: 7,
      settings: DEFAULT_SETTINGS,
    });
    expect(decodeCreateAccountData(new Uint8Array([0x10]))).toBeNull();
  });

  it("derives the event authority of a program", async () => {
    expect(await findEventAuthorityAddress()).toBe(AUTHORITY);
    expect(await findEventAuthorityAddress(OTHER)).not.toBe(AUTHORITY);
  });
});

describe("readHistory", () => {
  const created = decodeEvent(CREATED);
  const about = created.name === "Unknown" ? ACCOUNT : created.account;
  const signature = (n: number) => `${n}`.repeat(88) as Signature;
  /** An RPC with the account's transactions, newest first, each with what `getTransaction` gives. */
  const rpcWith = (
    listed: readonly {
      readonly n: number;
      readonly err?: unknown;
      readonly got: TransactionWithMeta | null;
    }[],
    refusals = 0,
  ) => {
    const asked: unknown[] = [];
    const rpc = {
      getSignaturesForAddress: (_account: Address, config: object) => ({
        send: async () => {
          asked.push(config);
          return listed.map((one) => ({
            signature: signature(one.n),
            slot: BigInt(100 - one.n),
            blockTime: 1_700_000_000n,
            err: one.err ?? null,
          }));
        },
      }),
      getTransaction: (asked: Signature) => ({
        send: async () => {
          if (refusals > 0) {
            refusals -= 1;
            throw new Error("HTTP error (429): Too Many Requests");
          }
          return listed.find((one) => signature(one.n) === asked)?.got ?? null;
        },
      }),
    } as unknown as Parameters<typeof readHistory>[0];
    return { rpc, asked };
  };

  it("keeps the transactions with an event about the account, newest first", async () => {
    const { rpc, asked } = rpcWith([
      { n: 1, got: tx([event(CREATED), event(APPLIED)]) },
      // Named the account, but the program emitted nothing: a token transfer to it.
      { n: 2, got: tx([]) },
      { n: 3, err: { InstructionError: [0, "Custom"] }, got: tx([event()]) },
      { n: 4, got: null },
      { n: 5, got: tx([event()]) },
    ]);
    const page = await readHistory(rpc, about, { limit: 5, before: signature(9) });
    expect(asked).toEqual([{ limit: 5, commitment: "confirmed", before: signature(9) }]);
    expect(page.transactions.map((one) => [one.signature, one.events.length])).toEqual([
      [signature(1), 2],
      [signature(5), 1],
    ]);
    expect(page.transactions[0]).toMatchObject({ slot: 99n, time: 1_700_000_000n });
    // As many as were asked for: there may be older ones.
    expect(page.older).toBe(signature(5));
    // The newest listed, though it is not the newest with an event in another reading.
    expect(page.latest).toBe(signature(1));
  });

  it("reads only what landed after a known transaction, and says which is the newest", async () => {
    // The newest named the account without an event: it is still where the next reading stops.
    const { rpc, asked } = rpcWith([
      { n: 1, got: tx([]) },
      { n: 2, got: tx([event(CREATED)]) },
    ]);
    const page = await readHistory(rpc, about, { until: signature(7) });
    expect(asked).toEqual([{ limit: 10, commitment: "confirmed", until: signature(7) }]);
    expect(page.transactions.map((one) => one.signature)).toEqual([signature(2)]);
    expect(page.latest).toBe(signature(1));
  });

  it("asks a node that refuses again, after a pause, and gives up after a few", async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    const once = rpcWith([{ n: 1, got: tx([event()]) }], 2);
    expect((await readHistory(once.rpc, about, { wait })).transactions).toHaveLength(1);
    expect(waits).toEqual([500, 1_000]);
    const always = rpcWith([{ n: 1, got: tx([event()]) }], 100);
    await expect(readHistory(always.rpc, about, { wait })).rejects.toThrow("429");
  });

  it("leaves out events about another account, and knows when nothing older is left", async () => {
    const { rpc } = rpcWith([{ n: 1, got: tx([event()]) }]);
    expect(await readHistory(rpc, OWNER)).toEqual({
      transactions: [],
      older: null,
      latest: signature(1),
    });
  });
});
