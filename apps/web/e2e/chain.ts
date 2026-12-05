/**
 * A chain for what the owner does: one Ballast account with both venues open, as bytes the
 * app decodes the way it decodes mainnet's. The account is the program's own vector; the
 * klend and token accounts around it are written here at the offsets the SDK reads
 * (`docs/reference/venues.md`). Nothing here is a real wallet's state.
 */
import { readFileSync } from "node:fs";
import { type Address, address, getAddressEncoder } from "@solana/kit";
import {
  associatedTokenAddress,
  BALLAST_PROGRAM_ADDRESS,
  findBallastAccountAddress,
  JLP_MARKET_ADDRESS,
  JLP_MINT,
  JLP_RESERVE_ADDRESS,
  KLEND_PROGRAM_ADDRESS,
  OBLIGATION_DISCRIMINATOR,
  RESERVE_DISCRIMINATOR,
  TOKEN_PROGRAM_ADDRESS,
  USDC_MINT,
  USDC_RESERVE_ADDRESS,
} from "../../../packages/sdk/src/index.js";

const vectors = JSON.parse(
  readFileSync(new URL("../../../programs/ballast/vectors/accounts.json", import.meta.url), "utf8"),
) as { readonly accounts: readonly { readonly case: string; readonly data: string }[] };

/** The owner the program's account vectors are written for. */
export const OWNER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
/** A wallet that owns nothing here. */
export const STRANGER = address("JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG");

const SF = 1n << 60n;
const MICRO = 1_000_000n;

export interface Stored {
  readonly owner: Address;
  readonly data: Uint8Array;
}

export interface Chain {
  /** The Ballast account's address. */
  readonly account: Address;
  readonly accounts: ReadonlyMap<Address, Stored>;
  /** The account's klend obligation, which the app finds by its owner. */
  readonly obligation: { readonly address: Address; readonly stored: Stored };
  /** What Phoenix's API answers, by path. */
  readonly phoenix: (path: string) => unknown;
}

function bytes(length: number, write: (view: DataView, data: Uint8Array) => void): Uint8Array {
  const data = new Uint8Array(length);
  write(new DataView(data.buffer), data);
  return data;
}

const key = (at: Address) => new Uint8Array(getAddressEncoder().encode(at));

function u128(view: DataView, at: number, value: bigint): void {
  view.setBigUint64(at, value & ((1n << 64n) - 1n), true);
  view.setBigUint64(at + 8, value >> 64n, true);
}

/** An SPL Token account holding `amount`. */
const tokens = (amount: bigint): Stored => ({
  owner: TOKEN_PROGRAM_ADDRESS,
  data: bytes(165, (view) => view.setBigUint64(64, amount, true)),
});

/** A klend reserve of `mint` at `price` dollars a token of six decimals, lending one for one. */
const reserve = (mint: Address, price: bigint): Stored => ({
  owner: KLEND_PROGRAM_ADDRESS,
  data: bytes(8 + 8616, (view, data) => {
    data.set(RESERVE_DISCRIMINATOR);
    data.set(key(JLP_MARKET_ADDRESS), 32);
    data.set(key(mint), 128);
    view.setBigUint64(224, 50_000_000n * MICRO, true);
    u128(view, 248, price);
    view.setBigUint64(272, 6n, true);
    u128(view, 296, SF);
    data.set(key(TOKEN_PROGRAM_ADDRESS), 408);
    view.setBigUint64(5008, 100n, true);
  }),
});

/**
 * The account of {@link OWNER}: 4,000 JLP at $3.50 as collateral on Kamino against a loan
 * of $4,000, a short of 70 SOL at $100 on Phoenix with $1,260 of margin (900% of its
 * maintenance margin, the autopilot's target) unless `margin` says otherwise, $40 of free
 * USDC; and a wallet with 500 JLP and 3,000 USDC.
 */
export async function ownerChain(margin = 1_260n * MICRO): Promise<Chain> {
  const opened = vectors.accounts.find((vector) => vector.case.startsWith("both venues open"));
  if (opened === undefined) {
    throw new Error("the program's account vectors have no account with both venues open");
  }
  const { address: account } = await findBallastAccountAddress(OWNER, 0);
  const jlpPrice = (7n * SF) / 2n;
  const collateral = 4_000n * MICRO;
  const debt = 4_000n * MICRO;
  const obligation: Stored = {
    owner: KLEND_PROGRAM_ADDRESS,
    data: bytes(8 + 3336, (view, data) => {
      data.set(OBLIGATION_DISCRIMINATOR);
      data.set(key(JLP_MARKET_ADDRESS), 32);
      data.set(key(account), 64);
      data.set(key(JLP_RESERVE_ADDRESS), 96);
      view.setBigUint64(96 + 32, collateral, true);
      data.set(key(USDC_RESERVE_ADDRESS), 1208);
      u128(view, 1208 + 32, SF);
      u128(view, 1208 + 88, debt * SF);
      // klend's own values at its last refresh, in dollars: 60% lent, 75% at liquidation.
      u128(view, 1192, 14_000n * SF);
      u128(view, 2208, 4_000n * SF);
      u128(view, 2240, 8_400n * SF);
      u128(view, 2256, 10_500n * SF);
    }),
  };
  const [idle, walletJlp, walletUsdc] = await Promise.all([
    associatedTokenAddress(account, USDC_MINT),
    associatedTokenAddress(OWNER, JLP_MINT),
    associatedTokenAddress(OWNER, USDC_MINT),
  ]);
  return {
    account,
    accounts: new Map<Address, Stored>([
      [account, { owner: BALLAST_PROGRAM_ADDRESS, data: Buffer.from(opened.data, "hex") }],
      [idle, tokens(40n * MICRO)],
      [walletJlp, tokens(500n * MICRO)],
      [walletUsdc, tokens(3_000n * MICRO)],
      [JLP_RESERVE_ADDRESS, reserve(JLP_MINT, jlpPrice)],
      [USDC_RESERVE_ADDRESS, reserve(USDC_MINT, SF)],
    ]),
    obligation: {
      address: address("GpuMjnvYqebyuYwE13JvEnYgKA1QXXtJN69F7B6f1vvH"),
      stored: obligation,
    },
    phoenix: (path) =>
      path.startsWith("/v1/trader/state/")
        ? {
            slot: 1,
            snapshot: {
              subaccounts: [
                {
                  subaccountIndex: 0,
                  collateral: margin.toString(),
                  positions: [{ symbol: "SOL", basePositionLots: "-7000", entryPriceUsd: "100" }],
                },
              ],
            },
          }
        : {
            markets: [
              ["SOL", 100],
              ["ETH", 3_000],
              ["BTC", 100_000],
            ].map(([symbol, mark_price]) => ({ symbol, baseLotsDecimals: 2, mark_price })),
          },
  };
}
