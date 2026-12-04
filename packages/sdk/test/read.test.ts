/**
 * Reading a Ballast account: an RPC and Phoenix's API faked from the program's account
 * vectors. Nothing here touches the network.
 */
import { readFileSync } from "node:fs";
import { type Address, address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  associatedTokenAddress,
  BALLAST_PROGRAM_ADDRESS,
  findBallastAccountAddress,
  findOwnerAccounts,
  JLP_RESERVE_ADDRESS,
  RESERVE_DISCRIMINATOR,
  readAccount,
  USDC_MINT,
} from "../src/index.js";
import { jlpPrice } from "../src/risk/index.js";
import { fromHex } from "./helpers.js";

const vectors = JSON.parse(
  readFileSync(new URL("../../../programs/ballast/vectors/accounts.json", import.meta.url), "utf8"),
) as { readonly accounts: readonly { readonly case: string; readonly data: string }[] };
const opened = vectors.accounts.find((vector) => vector.case.startsWith("both venues open"));
const OWNER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const SOMEONE = address("JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG");

type Stored = { readonly owner: Address; readonly data: readonly [string, "base64"] };
const stored = (owner: Address, data: Uint8Array): Stored => ({
  owner,
  data: [Buffer.from(data).toString("base64"), "base64"],
});

/** An RPC that holds `accounts` and no obligations. */
const rpcWith = (accounts: ReadonlyMap<Address, Stored>) =>
  ({
    getMultipleAccounts: (addresses: readonly Address[]) => ({
      send: async () => ({ value: addresses.map((at) => accounts.get(at) ?? null) }),
    }),
    getProgramAccounts: () => ({ send: async () => [] }),
  }) as unknown as Parameters<typeof readAccount>[0];

/** A klend reserve that says nothing but its price: $3.50, as U68F60. */
const reserve = new Uint8Array(8 + 8616);
reserve.set(RESERVE_DISCRIMINATOR);
new DataView(reserve.buffer).setBigUint64(248, (7n << 60n) / 2n, true);

/** An SPL Token account holding `amount`. */
const tokens = (amount: bigint) => {
  const data = new Uint8Array(165);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  return data;
};

const phoenix = {
  url: "https://example.test",
  fetch: (async (url: string) => {
    const path = new URL(url).pathname;
    if (path.startsWith("/v1/trader/state/")) {
      return Response.json({
        slot: 1,
        snapshot: {
          subaccounts: [
            {
              subaccountIndex: 0,
              collateral: "2500000000",
              positions: [{ symbol: "SOL", basePositionLots: "-1250", entryPriceUsd: "66.4" }],
            },
          ],
        },
      });
    }
    return Response.json({
      markets: ["SOL", "ETH", "BTC"].map((symbol) => ({
        symbol,
        baseLotsDecimals: 2,
        mark_price: 100,
      })),
    });
  }) as typeof globalThis.fetch,
};

describe("readAccount", () => {
  it("reads the account, its venues and its own USDC into the model's account", async () => {
    const { address: at } = await findBallastAccountAddress(OWNER, 0);
    const usdc = await associatedTokenAddress(at, USDC_MINT);
    const rpc = rpcWith(
      new Map([
        [at, stored(BALLAST_PROGRAM_ADDRESS, fromHex(opened?.data ?? ""))],
        [usdc, stored(SOMEONE, tokens(40_000_000n))],
        [JLP_RESERVE_ADDRESS, stored(SOMEONE, reserve)],
      ]),
    );
    const reading = await readAccount(rpc, at, { phoenix });
    expect(reading?.account).toMatchObject({ owner: OWNER, index: 0 });
    expect(reading?.account.lending?.venue).toBe("kamino");
    expect(reading?.idle).toBe(40_000_000n);
    expect(reading?.unsupported).toEqual([]);
    expect(reading?.model).toMatchObject({
      jlp: 0n,
      debt: 0n,
      margin: 2_500_000_000n,
      idle: 40_000_000n,
      positions: { sol: { size: -12_500_000_000n, entry: 66_400_000n } },
    });
    // The basket is priced by the reserve: $3.50 a JLP, at Phoenix's marks.
    const { jlp, prices } = reading?.positions ?? {};
    expect(jlp && prices && jlpPrice(jlp, prices)).toBe(3_500_000n);
  });

  it("finds no account where there is none, or where another program owns the data", async () => {
    const { address: at } = await findBallastAccountAddress(OWNER, 0);
    expect(await readAccount(rpcWith(new Map()), at, { phoenix })).toBeNull();
    const foreign = rpcWith(new Map([[at, stored(SOMEONE, fromHex(opened?.data ?? ""))]]));
    expect(await readAccount(foreign, at, { phoenix })).toBeNull();
  });
});

describe("findOwnerAccounts", () => {
  it("returns the owner's numbers that hold a Ballast account", async () => {
    const [first, third] = await Promise.all(
      [0, 2].map(async (index) => (await findBallastAccountAddress(OWNER, index)).address),
    );
    const data = fromHex(opened?.data ?? "");
    const rpc = rpcWith(
      new Map([
        [first as Address, stored(BALLAST_PROGRAM_ADDRESS, data)],
        [third as Address, stored(BALLAST_PROGRAM_ADDRESS, data)],
      ]),
    );
    expect(await findOwnerAccounts(rpc, OWNER)).toEqual([first, third]);
    expect(await findOwnerAccounts(rpc, SOMEONE)).toEqual([]);
  });
});
