import type { HistoryPage, KnownEvent } from "@ballast/sdk";
import type { Signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { healthChanged, news, type Read } from "../src/watch.js";

const sig = (n: number) => `s${n}` as Signature;
const event = (seq: number) => ({ name: "Protected", seq: BigInt(seq) }) as unknown as KnownEvent;
/** A transaction with the events numbered `seqs`. */
const tx = (n: number, ...seqs: number[]) => ({
  signature: sig(n),
  slot: 0n,
  time: null,
  events: seqs.map(event),
});
/** A reader that gives `pages` in turn and remembers what it was asked. */
const reader = (...pages: HistoryPage[]) => {
  const asked: object[] = [];
  const read: Read = async (options) => {
    asked.push(options);
    return pages[asked.length - 1] ?? { transactions: [], older: null, latest: null };
  };
  return { read, asked };
};
const seqs = (events: readonly KnownEvent[]) => events.map((one) => Number(one.seq));

describe("an account's news", () => {
  it("is nothing when the account is first read: what it did before is history", async () => {
    const { read, asked } = reader({ transactions: [tx(9, 1)], older: sig(9), latest: sig(9) });
    expect(await news(read, undefined)).toEqual({ events: [], cursor: sig(9) });
    expect(asked).toEqual([{ limit: 1 }]);
  });

  it("is what landed after the cursor, oldest first, and moves the cursor to the newest", async () => {
    const { read, asked } = reader({
      transactions: [tx(12, 5, 6), tx(11, 4)],
      older: null,
      // Newer than any with an event: the next check stops here.
      latest: sig(13),
    });
    const told = await news(read, sig(9));
    expect(seqs(told.events)).toEqual([4, 5, 6]);
    expect(told.cursor).toBe(sig(13));
    expect(asked).toEqual([{ limit: 25, until: sig(9) }]);
  });

  it("reads further back while there is more, and everything for an account that had nothing", async () => {
    const { read, asked } = reader(
      { transactions: [tx(30, 3)], older: sig(20), latest: sig(30) },
      { transactions: [tx(15, 1, 2)], older: null, latest: sig(19) },
    );
    const told = await news(read, null);
    expect(seqs(told.events)).toEqual([1, 2, 3]);
    expect(told.cursor).toBe(sig(30));
    expect(asked).toEqual([{ limit: 25 }, { limit: 25, before: sig(20) }]);
  });

  it("keeps the cursor when nothing landed", async () => {
    const { read } = reader({ transactions: [], older: null, latest: null });
    expect(await news(read, sig(9))).toEqual({ events: [], cursor: sig(9) });
  });

  it("stops after a few pages", async () => {
    const page = { transactions: [tx(1, 1)], older: sig(1), latest: sig(2) };
    const { read, asked } = reader(page, page, page, page, page, page);
    await news(read, sig(0));
    expect(asked).toHaveLength(4);
  });
});

describe("an account's health", () => {
  it("is told when it changed, either way", () => {
    expect(healthChanged("ok", "watch")).toBe(true);
    expect(healthChanged("danger", "ok")).toBe(true);
    expect(healthChanged("watch", "watch")).toBe(false);
  });

  it("is not news on the first reading, nor while the account holds nothing", () => {
    expect(healthChanged(undefined, "danger")).toBe(false);
    expect(healthChanged(null, "ok")).toBe(false);
    expect(healthChanged("ok", null)).toBe(false);
  });
});
