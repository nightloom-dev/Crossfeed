/**
 * Phoenix's withdraw queue as close-all reads it: the SDK's `readWithdrawQueue`, on the queue
 * the fake chain lays out from the reference's offsets. What the CLI relies on is pinned here.
 */
import { readWithdrawQueue as readQueue, VenueDataError } from "@ballast/sdk";
import { getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { ACTIVE, FakeChain, KEY } from "./fake.js";

const OURS = KEY(201);
const THEIRS = KEY(77);

/** The queue as the fake lays it out: nodes out of order, a free node with a stale request of ours. */
function queue(requests: Array<{ trader: typeof OURS; amount: bigint; state?: number }>) {
  const chain = new FakeChain();
  chain.enqueueingFee = 50_000n;
  chain.immediateFee = 3n;
  chain.world.traders.set(OURS, { collateral: 0n, positions: new Map() });
  chain.world.queue = requests.map((request) => ({ state: ACTIVE, ...request }));
  return chain.queueData();
}

describe("Phoenix's withdraw queue", () => {
  it("counts the trader's request and no one else's, nor a free node's", () => {
    const data = queue([
      { trader: THEIRS, amount: 5n },
      { trader: OURS, amount: 7_000_000n },
      { trader: THEIRS, amount: 9n },
    ]);
    expect(readQueue(data, OURS)).toEqual({
      immediateFee: 3n,
      enqueueingFee: 50_000n,
      requests: 1,
      amount: 7_000_000n,
    });
    expect(readQueue(data, THEIRS)).toMatchObject({ requests: 2, amount: 14n });
  });

  it("finds nothing of a trader with no request in it, the free node's stale one aside", () => {
    expect(readQueue(queue([{ trader: THEIRS, amount: 5n }]), OURS)).toMatchObject({
      requests: 0,
      amount: 0n,
    });
    expect(readQueue(queue([]), OURS)).toMatchObject({ requests: 0, amount: 0n });
  });

  it("leaves out requests Phoenix has finished with, and counts a state it does not know", () => {
    const data = queue([
      { trader: OURS, amount: 1n, state: 4 },
      { trader: OURS, amount: 2n, state: 5 },
      { trader: OURS, amount: 4n, state: 6 },
      { trader: OURS, amount: 8n, state: 7 },
      { trader: OURS, amount: 16n, state: 9 },
      { trader: OURS, amount: 32n, state: 0 },
    ]);
    expect(readQueue(data, OURS)).toMatchObject({ requests: 2, amount: 48n });
  });

  it("walks no further than the count the allocator keeps", () => {
    const data = queue([
      { trader: THEIRS, amount: 1n },
      { trader: OURS, amount: 2n },
    ]);
    new DataView(data.buffer).setBigUint64(128, 1n, true);
    expect(readQueue(data, OURS)).toMatchObject({ requests: 0 });
  });

  it("is refused at another size, or with another discriminant", () => {
    const data = queue([]);
    expect(() => readQueue(data.slice(0, data.length - 1), OURS)).toThrow(VenueDataError);
    const other = data.slice();
    other[0] = 0;
    expect(() => readQueue(other, OURS)).toThrow(/not the size or the kind/);
  });

  it("is refused when it counts more requests than it holds", () => {
    const data = queue([]);
    new DataView(data.buffer).setBigUint64(128, 2_049n, true);
    expect(() => readQueue(data, OURS)).toThrow(/counts 2049 requests, more than it holds/);
  });

  it("is refused when a link leads outside its nodes, rather than loop", () => {
    for (const link of [0, 2_049, 0xffff_ffff]) {
      const data = queue([{ trader: OURS, amount: 1n }]);
      new DataView(data.buffer).setBigUint64(128, 2n, true);
      // The one request's node is 3: its next link, then the head, point out of the account.
      new DataView(data.buffer).setUint32(144 + 104 * 2 + 4, link, true);
      expect(() => readQueue(data, OURS)).toThrow(`links to node ${link}`);
    }
    const data = queue([]);
    new DataView(data.buffer).setBigUint64(128, 1n, true);
    expect(() => readQueue(data, OURS)).toThrow(/links to node 0/);
  });

  it("walks a queue full to its capacity", () => {
    // Nodes 1 to 2,048 in order, the last of them ours.
    const data = queue([]);
    const view = new DataView(data.buffer);
    const encoder = getAddressEncoder();
    data.fill(0, 144);
    for (let i = 1; i <= 2_048; i += 1) {
      const at = 144 + 104 * (i - 1);
      view.setUint32(at + 4, i === 2_048 ? 0 : i + 1, true);
      data.set(encoder.encode(i === 2_048 ? OURS : THEIRS), at + 8);
      view.setBigUint64(at + 72, 1n, true);
      data[at + 98] = ACTIVE;
    }
    view.setUint32(120, 1, true);
    view.setBigUint64(128, 2_048n, true);
    expect(readQueue(data, OURS)).toMatchObject({ requests: 1, amount: 1n });
    expect(readQueue(data, THEIRS)).toMatchObject({ requests: 2_047, amount: 2_047n });
  });
});
