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
  decodeBallastAccount,
  findBallastAccountAddress,
  HAWKEYE_VIEWS,
  JLP_MARKET_ADDRESS,
  JLP_MINT,
  JLP_RESERVE_ADDRESS,
  KLEND_PROGRAM_ADDRESS,
  OBLIGATION_DISCRIMINATOR,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_WITHDRAW_QUEUE,
  RESERVE_DISCRIMINATOR,
  TOKEN_PROGRAM_ADDRESS,
  USDC_MINT,
  USDC_RESERVE_ADDRESS,
  WITHDRAW_QUEUE_DISCRIMINANT,
  WITHDRAW_QUEUE_LEN,
} from "../../../packages/sdk/src/index.js";

const vectors = JSON.parse(
  readFileSync(new URL("../../../programs/ballast/vectors/accounts.json", import.meta.url), "utf8"),
) as { readonly accounts: readonly { readonly case: string; readonly data: string }[] };

/** The program's account vector whose case starts with `named`, as the chain stores it. */
export function accountVector(named: string): Stored {
  const found = vectors.accounts.find((vector) => vector.case.startsWith(named));
  if (found === undefined) {
    throw new Error(`the program's account vectors have no case that starts with "${named}"`);
  }
  return { owner: BALLAST_PROGRAM_ADDRESS, data: Buffer.from(found.data, "hex") };
}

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
  /** The positions Phoenix holds, in base lots by asset id: a test may open and close them. */
  readonly lots: Map<number, bigint>;
  /** The markets the account pins on Phoenix. */
  readonly markets: readonly { readonly assetId: number; readonly orderbook: Address }[];
  /**
   * Hawkeye's return data for the view whose instruction data is `asked`, as a simulation
   * records it; `null` if `asked` is no view's.
   */
  readonly view: (asked: Uint8Array) => Uint8Array | null;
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

/** An initialized SPL Token account of `owner` holding `amount` of `mint`. */
export const tokens = (amount: bigint, mint: Address, owner: Address): Stored => ({
  owner: TOKEN_PROGRAM_ADDRESS,
  data: bytes(165, (view, data) => {
    data.set(key(mint), 0);
    data.set(key(owner), 32);
    view.setBigUint64(64, amount, true);
    view.setUint8(108, 1);
  }),
});

/** One of Hawkeye's views in version 1, without its trailing zero bytes, as a simulation records it. */
function hawkeye(kind: keyof typeof HAWKEYE_VIEWS, write: (view: DataView) => void): Uint8Array {
  const { magic, versionAt, length } = HAWKEYE_VIEWS[kind];
  const data = bytes(length, (view, whole) => {
    whole.set(magic);
    view.setUint16(versionAt, 1, true);
    write(view);
  });
  let end = data.length;
  while (end > 0 && data[end - 1] === 0) {
    end -= 1;
  }
  return data.slice(0, end);
}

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
 * USDC; and a wallet with 500 JLP and 3,000 USDC. Hawkeye's views say the same of Phoenix as
 * its API: the short is 7,000 base lots of the first market the account pins. With `holds`
 * false the account is empty, its venues open: no collateral, debt, margin or position.
 */
/** Phoenix's asset ids on mainnet, with the mark price the test's API answers. */
const BY_ASSET_ID = new Map<number, readonly [string, number]>([
  [0, ["SOL", 100]],
  [1, ["BTC", 100_000]],
  [2, ["ETH", 3_000]],
]);

export async function ownerChain(
  margin = 1_260n * MICRO,
  holds = true,
  /** The account's free USDC, in millionths. */
  free = holds ? 40n * MICRO : 0n,
): Promise<Chain> {
  const opened = vectors.accounts.find((vector) => vector.case.startsWith("both venues open"));
  if (opened === undefined) {
    throw new Error("the program's account vectors have no account with both venues open");
  }
  const { address: account } = await findBallastAccountAddress(OWNER, 0);
  const { lending, trading } = decodeBallastAccount(Buffer.from(opened.data, "hex"));
  if (
    lending === null ||
    lending.venue !== "kamino" ||
    lending.config instanceof Uint8Array ||
    trading === null ||
    trading.venue !== "phoenix" ||
    trading.config instanceof Uint8Array
  ) {
    throw new Error("the vector's account does not have both venues in a version the SDK reads");
  }
  const shorted = trading.config.markets[0]?.assetId;
  const jlpPrice = (7n * SF) / 2n;
  const collateral = holds ? 4_000n * MICRO : 0n;
  const debt = holds ? 4_000n * MICRO : 0n;
  const held = holds ? margin : 0n;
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
      if (holds) {
        u128(view, 1192, 14_000n * SF);
        u128(view, 2208, 4_000n * SF);
        u128(view, 2240, 8_400n * SF);
        u128(view, 2256, 10_500n * SF);
      }
    }),
  };
  const [idle, walletJlp, walletUsdc] = await Promise.all([
    associatedTokenAddress(account, USDC_MINT),
    associatedTokenAddress(OWNER, JLP_MINT),
    associatedTokenAddress(OWNER, USDC_MINT),
  ]);
  const chain: Chain = {
    account,
    accounts: new Map<Address, Stored>([
      [account, { owner: BALLAST_PROGRAM_ADDRESS, data: Buffer.from(opened.data, "hex") }],
      [OWNER, { owner: address("11111111111111111111111111111111"), data: new Uint8Array() }],
      [lending.config.obligation, obligation],
      [idle, tokens(free, USDC_MINT, account)],
      [walletJlp, tokens(500n * MICRO, JLP_MINT, OWNER)],
      [walletUsdc, tokens(3_000n * MICRO, USDC_MINT, OWNER)],
      [JLP_RESERVE_ADDRESS, reserve(JLP_MINT, jlpPrice)],
      [USDC_RESERVE_ADDRESS, reserve(USDC_MINT, SF)],
      [
        PHOENIX_WITHDRAW_QUEUE,
        {
          owner: PHOENIX_ETERNAL_ADDRESS,
          // No request waits; either fee is half a dollar.
          data: bytes(WITHDRAW_QUEUE_LEN, (view, data) => {
            data.set(WITHDRAW_QUEUE_DISCRIMINANT);
            view.setBigUint64(64, 500_000n, true);
            view.setBigUint64(72, 500_000n, true);
          }),
        },
      ],
    ]),
    obligation: { address: lending.config.obligation, stored: obligation },
    lots: new Map(holds && shorted !== undefined ? [[shorted, -7_000n]] : []),
    markets: trading.config.markets,
    view: (asked) => {
      const asks = (kind: keyof typeof HAWKEYE_VIEWS) =>
        HAWKEYE_VIEWS[kind].instruction.every((byte, at) => asked[at] === byte);
      const open = [...chain.lots.values()].filter((lots) => lots !== 0n).length;
      if (asks("margin")) {
        return hawkeye("margin", (view) => {
          view.setUint16(10, open, true);
          view.setBigInt64(16, held, true);
          view.setBigInt64(24, held, true);
          view.setBigUint64(40, open > 0 ? 0n : held, true);
          view.setBigUint64(48, open > 0 ? 280n * MICRO : 0n, true);
          view.setBigUint64(56, open > 0 ? 140n * MICRO : 0n, true);
        });
      }
      if (asks("asset")) {
        const assetId = new DataView(asked.buffer, asked.byteOffset).getUint32(8, true);
        const lots = chain.lots.get(assetId) ?? 0n;
        return hawkeye("asset", (view) => {
          view.setUint32(8, assetId, true);
          view.setUint8(14, lots === 0n ? 0 : 1);
          view.setBigInt64(24, lots, true);
          view.setBigUint64(40, 10_000n, true);
          // A base lot is a hundredth of a SOL at $100: a dollar.
          view.setBigInt64(56, lots * MICRO, true);
        });
      }
      if (asks("bbo")) {
        return hawkeye("bbo", (view) => {
          view.setUint8(10, 3);
          view.setBigUint64(16, 9_990n, true);
          view.setBigUint64(24, 10_010n, true);
          view.setBigUint64(32, 10_000n, true);
          view.setBigUint64(40, 10_000n, true);
          view.setBigUint64(48, 1n, true);
          view.setBigUint64(56, 1n, true);
        });
      }
      return null;
    },
    phoenix: (path) =>
      path.startsWith("/v1/trader/state/")
        ? {
            slot: 1,
            snapshot: {
              subaccounts: [
                {
                  subaccountIndex: 0,
                  collateral: held.toString(),
                  // What the test holds now, as the chain's views answer it.
                  positions: [...chain.lots]
                    .filter(([, lots]) => lots !== 0n)
                    .map(([assetId, lots]) => {
                      const [symbol, price] = BY_ASSET_ID.get(assetId) ?? ["?", 0];
                      return {
                        symbol,
                        basePositionLots: lots.toString(),
                        entryPriceUsd: String(price),
                      };
                    }),
                },
              ],
            },
          }
        : {
            markets: [
              ["SOL", 100],
              ["ETH", 3_000],
              ["BTC", 100_000],
            ].map(([symbol, mark_price]) => ({
              symbol,
              baseLotsDecimals: 2,
              mark_price,
              annualized_funding_rate: 10.7,
            })),
          },
  };
  return chain;
}
