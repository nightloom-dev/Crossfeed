/**
 * Phoenix read from the chain alone, for where its HTTP API cannot answer: a fork or a local
 * validator, whose state the API does not know, or the API down. {@link readPhoenix} gives
 * what `fetchPhoenixTrader` and `fetchPhoenixMarkets` give, from the order books' headers and
 * Hawkeye's views (`docs/reference/venues.md`), read by simulation: nothing is sent or signed.
 *
 * It reads less than the API: the cross-margin account in the markets asked for, and no
 * liquidation prices. A trader with a position or orders in another market is refused, as the
 * program refuses it (`UnpinnedPosition`), rather than read in part; isolated subaccounts are
 * not looked for. A Ballast account has neither: it trades the markets it pins, on cross
 * margin.
 */
import {
  type Address,
  blockhash,
  type GetMultipleAccountsApi,
  getBase64Decoder,
  getBase64Encoder,
  type Instruction,
  type Rpc,
  type SimulateTransactionApi,
} from "@solana/kit";
import { ByteReader } from "../core.js";
import { compile } from "../tx.js";
import {
  decodeAssetView,
  decodeBboView,
  decodeMarginView,
  hawkeyeView,
  VenueDataError,
  viewAssetInstruction,
  viewBboInstruction,
  viewMarginInstruction,
} from "./hawkeye.js";
import {
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_ORDERBOOKS,
  type PhoenixMarketInfo,
  type PhoenixTrader,
  phoenixSplinesAddress,
  phoenixTraderAddress,
} from "./phoenix.js";

/** What the reading asks of an RPC. */
export type PhoenixChainApi = Rpc<GetMultipleAccountsApi & SimulateTransactionApi>;

/** An order book's discriminant: the first eight bytes of SHA-256 of `account:orderbook`. */
export const ORDERBOOK_DISCRIMINANT = Uint8Array.of(0x41, 0x01, 0x28, 0xf1, 0xa6, 0x0e, 0x56, 0xbc);
/** How much of an order book {@link decodeOrderbookHeader} reads: the account is a megabyte. */
export const ORDERBOOK_HEADER_PREFIX = 64;

/** What an order book's header says of its market (`phoenix-rise-accounts`, `OrderbookHeader`). */
export interface OrderbookHeader {
  readonly assetId: number;
  readonly symbol: string;
  /** A base lot is 10^-baseLotsDecimals of a token. */
  readonly baseLotsDecimals: number;
  /** One tick of price, in quote lots per base lot. */
  readonly tickSize: bigint;
}

/**
 * Decodes the first {@link ORDERBOOK_HEADER_PREFIX} bytes of an order book.
 *
 * @throws {VenueDataError}
 */
export function decodeOrderbookHeader(data: Uint8Array): OrderbookHeader {
  if (
    data.length < ORDERBOOK_HEADER_PREFIX ||
    ORDERBOOK_DISCRIMINANT.some((byte, at) => data[at] !== byte)
  ) {
    throw new VenueDataError("the account is not a Phoenix order book", "NotAMarket");
  }
  const header = new ByteReader(data);
  const symbol = header.bytes(40, 16);
  const end = symbol.indexOf(0);
  return {
    assetId: header.u32(32),
    symbol: new TextDecoder().decode(symbol.subarray(0, end === -1 ? symbol.length : end)),
    // A signed byte.
    baseLotsDecimals: (header.u8(9) << 24) >> 24,
    tickSize: header.u64(56),
  };
}

/** Quote lots per base lot as micro-dollars per token: a quote lot is a micro-dollar. */
const perToken = (perBaseLot: bigint, baseLotsDecimals: number) =>
  baseLotsDecimals >= 0
    ? perBaseLot * 10n ** BigInt(baseLotsDecimals)
    : perBaseLot / 10n ** BigInt(-baseLotsDecimals);

/** `ViewMargin`'s risk tiers, by their byte; the first is named as the API names it. */
const RISK_TIERS = [
  "safe",
  "atRisk",
  "cancellable",
  "liquidatable",
  "backstopLiquidatable",
  "highRisk",
];

/** Where the views keep what the SDK's decoders leave out (`docs/reference/venues.md`). */
const MARGIN_RISK_TIER_AT = 13;
const ASSET_ENTRY_PRICE_AT = 48;

/** A simulation replaces the blockhash, so any stands in. */
const LIFETIME = {
  blockhash: blockhash("11111111111111111111111111111111"),
  lastValidBlockHeight: 0n,
};

/** Hawkeye's answer to `instruction` and the slot it was read in, `payer` paying nothing. */
async function view(rpc: PhoenixChainApi, payer: Address, instruction: Instruction) {
  const wire = getBase64Decoder().decode(
    compile({ payer, instructions: [instruction], lifetime: LIFETIME }),
  ) as Parameters<SimulateTransactionApi["simulateTransaction"]>[0];
  const { context, value } = await rpc
    .simulateTransaction(wire, {
      encoding: "base64",
      commitment: "confirmed",
      sigVerify: false,
      replaceRecentBlockhash: true,
    })
    .send();
  const returned = value.returnData;
  if (
    value.err !== null ||
    returned === null ||
    returned === undefined ||
    returned.programId !== PHOENIX_HAWKEYE_ADDRESS
  ) {
    throw new VenueDataError(
      `Hawkeye answered nothing: ${(value.logs ?? []).at(-1) ?? "no logs"}`,
      "MissingReturnData",
    );
  }
  return { data: getBase64Encoder().encode(returned.data[0]) as Uint8Array, slot: context.slot };
}

/**
 * The trader account of `authority` (PDA index 0) and the markets of `orderbooks`, from the
 * chain. `payer` is a funded system account the views are simulated as: an owner's wallet.
 *
 * @throws {VenueDataError} for data the program would not read either, an order book that
 * is not one, or a trader with a position or orders outside `orderbooks`.
 */
export async function readPhoenix(
  rpc: PhoenixChainApi,
  payer: Address,
  authority: Address,
  orderbooks: readonly Address[] = Object.values(PHOENIX_ORDERBOOKS),
): Promise<{
  readonly trader: PhoenixTrader;
  readonly markets: ReadonlyMap<string, PhoenixMarketInfo>;
}> {
  const trader = await phoenixTraderAddress(authority);
  const { context, value } = await rpc
    .getMultipleAccounts([trader, ...orderbooks], {
      encoding: "base64",
      commitment: "confirmed",
      dataSlice: { offset: 0, length: ORDERBOOK_HEADER_PREFIX },
    })
    .send();
  const [registered, ...books] = value;
  const headers = orderbooks.map((orderbook, i) => {
    const book = books[i];
    if (book === null || book === undefined || book.owner !== PHOENIX_ETERNAL_ADDRESS) {
      throw new VenueDataError(`${orderbook} is not a Phoenix order book`, "NotAMarket");
    }
    return {
      orderbook,
      ...decodeOrderbookHeader(getBase64Encoder().encode(book.data[0]) as Uint8Array),
    };
  });
  const exists = registered?.owner === PHOENIX_ETERNAL_ADDRESS;

  const [prices, margin, assets] = await Promise.all([
    Promise.all(
      headers.map(async ({ orderbook }) => {
        const splines = await phoenixSplinesAddress(orderbook);
        const answer = await view(rpc, payer, viewBboInstruction({ orderbook, splines }));
        return decodeBboView(answer.data, true).markPrice;
      }),
    ),
    exists ? view(rpc, payer, viewMarginInstruction(trader)) : null,
    exists
      ? Promise.all(
          headers.map(({ assetId }) => view(rpc, payer, viewAssetInstruction(trader, assetId))),
        )
      : [],
  ]);

  const markets = new Map<string, PhoenixMarketInfo>();
  headers.forEach(({ symbol, baseLotsDecimals, tickSize }, i) => {
    const markPrice = perToken((prices[i] ?? 0n) * tickSize, baseLotsDecimals);
    // As the API's reading: a market without a mark price is left out.
    if (markPrice > 0n) {
      markets.set(symbol, { symbol, baseLotsDecimals, markPrice });
    }
  });
  if (margin === null) {
    return { trader: { slot: context.slot, subaccounts: [] }, markets };
  }

  const cross = decodeMarginView(margin.data, true);
  const viewed = headers.map((header, i) => {
    const data = (assets[i] as { readonly data: Uint8Array }).data;
    return {
      header,
      asset: decodeAssetView(data, header.assetId, true),
      entry: hawkeyeView(data, "asset", true).u64(ASSET_ENTRY_PRICE_AT),
    };
  });
  // A position or orders in a market that was not asked for: not left out.
  if (viewed.filter(({ asset }) => asset.hasPositionOrOrders).length !== cross.positionCount) {
    throw new VenueDataError(
      "the trader has a position or orders in a market that was not read",
      "UnpinnedPosition",
    );
  }
  const tier = hawkeyeView(margin.data, "margin", true).u8(MARGIN_RISK_TIER_AT);
  return {
    trader: {
      slot: margin.slot,
      subaccounts: [
        {
          index: 0,
          collateral: cross.collateral,
          positions: viewed
            .filter(({ asset }) => asset.baseLots !== 0n)
            .map(({ header, asset, entry }) => ({
              symbol: header.symbol,
              baseLots: asset.baseLots,
              entryPrice: perToken(entry, header.baseLotsDecimals),
              liquidationPrice: null,
            })),
          margin: {
            effectiveCollateral: cross.effectiveCollateral,
            maintenance: cross.maintenanceMargin,
            riskTier: RISK_TIERS[tier] ?? String(tier),
          },
        },
      ],
    },
    markets,
  };
}
