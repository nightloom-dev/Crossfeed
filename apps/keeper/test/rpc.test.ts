import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { provider, RpcPool, RpcUnavailable, type SolanaRpc } from "../src/rpc.js";

/** A provider whose `getSlot` answers `answer`, counting its calls. */
function fake(answer: () => Promise<bigint>) {
  const calls = { n: 0 };
  const rpc = {
    getSlot: () => ({
      send: () => {
        calls.n += 1;
        return answer();
      },
    }),
  } as unknown as SolanaRpc;
  return { rpc, calls };
}

const fails = () => Promise.reject(new Error("down"));

describe("the RPC pool", () => {
  it("reads from the first provider that answers, in order", async () => {
    const first = fake(fails);
    const second = fake(async () => 2n);
    const errors: string[] = [];
    const pool = new RpcPool(
      [
        { name: "rpc1", rpc: first.rpc },
        { name: "rpc2", rpc: second.rpc },
      ],
      { now: () => 0, onError: (name) => errors.push(name) },
    );
    await expect(pool.read((rpc) => rpc.getSlot().send())).resolves.toBe(2n);
    expect(errors).toEqual(["rpc1"]);
  });

  it("rests a provider that failed in a row, asking it last until its rest ends", async () => {
    let now = 0;
    const first = fake(fails);
    const second = fake(async () => 2n);
    const pool = new RpcPool(
      [
        { name: "rpc1", rpc: first.rpc },
        { name: "rpc2", rpc: second.rpc },
      ],
      { now: () => now, failuresToRest: 2, restFor: 1_000 },
    );
    await pool.read((rpc) => rpc.getSlot().send());
    await pool.read((rpc) => rpc.getSlot().send());
    expect(pool.resting()).toEqual(["rpc1"]);
    await pool.read((rpc) => rpc.getSlot().send());
    expect(first.calls.n).toBe(2);
    now = 1_000;
    expect(pool.resting()).toEqual([]);
    await pool.read((rpc) => rpc.getSlot().send());
    expect(first.calls.n).toBe(3);
  });

  it("throws when no provider answers, with the last error as its cause", async () => {
    const pool = new RpcPool([{ name: "rpc1", rpc: fake(fails).rpc }], { now: () => 0 });
    const error = await pool.read((rpc) => rpc.getSlot().send()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcUnavailable);
    expect((error as Error).cause).toEqual(new Error("down"));
  });

  it("sends to every provider at once, and takes the first answer", async () => {
    const first = fake(fails);
    const second = fake(async () => 2n);
    const pool = new RpcPool(
      [
        { name: "rpc1", rpc: first.rpc },
        { name: "rpc2", rpc: second.rpc },
      ],
      { now: () => 0, failuresToRest: 1 },
    );
    await expect(pool.all((rpc) => rpc.getSlot().send())).resolves.toBe(2n);
    expect(first.calls.n + second.calls.n).toBe(2);
    // A refused send is the transaction's: the provider does not rest for it.
    expect(pool.resting()).toEqual([]);
    const none = new RpcPool([{ name: "rpc1", rpc: first.rpc }], { now: () => 0 });
    await expect(none.all((rpc) => rpc.getSlot().send())).rejects.toBeInstanceOf(RpcUnavailable);
  });

  it("needs a provider", () => {
    expect(() => new RpcPool([], { now: () => 0 })).toThrow(RangeError);
  });
});

describe("a provider", () => {
  it("gives up on a request that hangs after its timeout", async () => {
    const server = createServer(() => {
      // Never answers.
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const hanging = provider("rpc1", `http://127.0.0.1:${port}`, 100);
      const started = Date.now();
      await expect(hanging.rpc.getSlot().send()).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
