/**
 * The Vercel function behind `/rpc` (`vercel/api/rpc.mjs`): what it refuses before anything
 * reaches the team's RPC. Only refusals are asked, so the test needs no network.
 */
import { describe, expect, it } from "vitest";

// A plain JavaScript module, deployed as is: imported by path so TypeScript doesn't type it.
const path = "../vercel/api/rpc.mjs";
const { POST } = (await import(/* @vite-ignore */ path)) as {
  POST: (request: Request) => Promise<Response>;
};

const status = async (body: unknown) =>
  (
    await POST(
      new Request("http://site/rpc", {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    )
  ).status;
const call = (method: string, params: unknown[] = []) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  params,
});
const KAMINO = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";

describe("/rpc", () => {
  it("refuses methods the clients don't call", async () => {
    expect(await status(call("requestAirdrop"))).toBe(403);
    expect(await status([call("getSlot"), call("getLargestAccounts")])).toBe(403);
  });

  it("passes a program scan only as the SDK sends it: Kamino's, narrowed to an owner", async () => {
    const owner = { memcmp: { offset: 64, bytes: "11111111111111111111111111111111" } };
    const token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
    expect(await status(call("getProgramAccounts", [token, { filters: [owner] }]))).toBe(403);
    expect(
      await status(call("getProgramAccounts", [KAMINO, { filters: [{ dataSize: 3344 }] }])),
    ).toBe(403);
    expect(await status(call("getProgramAccounts", [KAMINO]))).toBe(403);
    // An owner filter that names no one, or names it in another form, scans everything.
    for (const memcmp of [
      { offset: 64, bytes: "1" },
      { offset: "64", bytes: owner.memcmp.bytes },
      { offset: 64, bytes: owner.memcmp.bytes, encoding: "base64" },
    ]) {
      expect(await status(call("getProgramAccounts", [KAMINO, { filters: [{ memcmp }] }]))).toBe(
        403,
      );
    }
  });

  it("checks the method a parser would run, not only the one it reads last", async () => {
    // JSON.parse keeps the last of two keys; the call is refused on it, and what goes upstream
    // is the parsed call, so no other reading can slip through.
    expect(
      await status('{"jsonrpc":"2.0","id":1,"method":"getSlot","method":"requestAirdrop"}'),
    ).toBe(403);
  });

  it("refuses what isn't JSON-RPC, an empty batch, a long one and a large body", async () => {
    expect(await status("{")).toBe(400);
    expect(await status([])).toBe(400);
    expect(await status(Array.from({ length: 21 }, () => call("getSlot")))).toBe(400);
    expect(await status(" ".repeat(256 * 1024 + 1))).toBe(413);
  });
});
