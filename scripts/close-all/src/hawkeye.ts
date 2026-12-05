/**
 * Hawkeye's views of a trader account (`docs/reference/venues.md`, "Hawkeye"): Phoenix's own
 * account of the trader's margin, of its position in one asset, and of a market's prices. The
 * program reads them by CPI; the CLI reads them by simulating the view, which returns the
 * same bytes (ADR 0013, "What it reads, and how").
 *
 * The bytes are checked as the program checks them (`venues/phoenix/margin.rs`): the magic
 * naming the view first, then the version, then the length, the flags, and the asset asked
 * for. Anything else is a venue this CLI does not know, and stops it.
 */
import {
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_PERP_ASSET_MAP,
} from "@ballast/sdk";
import { AccountRole, type Address, type Instruction } from "@solana/kit";

/** Data a venue returned that the CLI does not read: it stops rather than guess. */
export class VenueDataError extends Error {
  override readonly name = "VenueDataError";
}

/** The version of Hawkeye's return data the CLI reads, as the program does. */
export const RETURN_VERSION = 1;

/** The discriminants of the views, from Hawkeye's IDL. */
export const VIEW_MARGIN = Uint8Array.of(0xb2, 0x0a, 0x7c, 0xad, 0xec, 0xd2, 0x75, 0x06);
export const VIEW_MARGIN_FOR_ASSET = Uint8Array.of(0x20, 0x12, 0xaf, 0xfe, 0xa1, 0xed, 0x4d, 0x9b);
export const VIEW_BBO = Uint8Array.of(0x37, 0x5f, 0x23, 0x2d, 0x53, 0xaf, 0x12, 0x52);

/** The first eight bytes of each view's return data: the first eight of SHA-256 of its name. */
export const MARGIN_MAGIC = Uint8Array.of(0x3f, 0x25, 0xff, 0x3d, 0x9d, 0x5b, 0x5f, 0x95);
export const ASSET_MAGIC = Uint8Array.of(0xb9, 0x1d, 0x5e, 0x28, 0xf8, 0xff, 0x58, 0xdb);
export const BBO_MAGIC = Uint8Array.of(0x71, 0x41, 0xa7, 0x1f, 0xa3, 0x1f, 0xca, 0xef);

/** The lengths of version 1's return data. */
export const MARGIN_RETURN_LEN = 112;
export const ASSET_RETURN_LEN = 128;
export const BBO_RETURN_LEN = 64;

/** How old an index price may be, in slots, before a reduction waits for a fresh one. */
export const INDEX_PRICE_MAX_AGE_SLOTS = 50n;

/** `ViewBbo`'s flags: the book has a bid, the book has an ask. */
const HAS_BID = 1;
const HAS_ASK = 2;

/** A trader's margin, as `ViewMargin` reports it. Money is in quote lots: micro-dollars. */
export interface MarginView {
  /** Markets the trader has a position or resting orders in. */
  readonly positionCount: number;
  readonly isLiquidatable: boolean;
  /** Deposits less withdrawals, plus realized profit, less losses, fees and funding. */
  readonly collateral: bigint;
  readonly effectiveCollateral: bigint;
  /** What Phoenix lets the trader withdraw now. */
  readonly withdrawable: bigint;
}

/** A trader's position in one asset, as `ViewMarginForAsset` reports it. */
export interface AssetView {
  readonly assetId: number;
  readonly hasPositionOrOrders: boolean;
  /** The position in base lots: positive long, negative short. */
  readonly baseLots: bigint;
  readonly markPriceTicks: bigint;
  /** The position at the mark price, in quote lots, signed as the position. */
  readonly positionValue: bigint;
}

/** A market's prices, as `ViewBbo` reports them, in the market's ticks. */
export interface BboView {
  readonly bestBid: bigint | null;
  readonly bestAsk: bigint | null;
  readonly markPrice: bigint;
  /** The asset's oracle price; zero if it has none. */
  readonly indexPrice: bigint;
  readonly markPriceSlot: bigint;
  readonly indexPriceSlot: bigint;
}

const ro = (address: Address) => ({ address, role: AccountRole.READONLY });

/** The accounts every view takes first, all read-only. */
const VIEW_ACCOUNTS = [
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_PERP_ASSET_MAP,
];

/** `ViewMargin` of the trader account `trader`. */
export function viewMarginInstruction(trader: Address): Instruction {
  return {
    programAddress: PHOENIX_HAWKEYE_ADDRESS,
    accounts: [...VIEW_ACCOUNTS, trader].map(ro),
    data: VIEW_MARGIN,
  };
}

/** `ViewMarginForAsset` of `trader` in the asset `assetId`: the asset id, then four zero bytes. */
export function viewAssetInstruction(trader: Address, assetId: number): Instruction {
  const data = new Uint8Array(16);
  data.set(VIEW_MARGIN_FOR_ASSET, 0);
  new DataView(data.buffer).setUint32(8, assetId, true);
  return {
    programAddress: PHOENIX_HAWKEYE_ADDRESS,
    accounts: [...VIEW_ACCOUNTS, trader].map(ro),
    data,
  };
}

/** `ViewBbo` of the market whose order book and splines are given. */
export function viewBboInstruction(market: {
  readonly orderbook: Address;
  readonly splines: Address;
}): Instruction {
  return {
    programAddress: PHOENIX_HAWKEYE_ADDRESS,
    accounts: [...VIEW_ACCOUNTS, market.orderbook, market.splines].map(ro),
    data: VIEW_BBO,
  };
}

/** Decodes `ViewMargin`'s return data. Throws {@link VenueDataError}. */
export function decodeMarginView(data: Uint8Array): MarginView {
  const view = checked(data, MARGIN_MAGIC, 8, MARGIN_RETURN_LEN, "ViewMargin");
  return {
    positionCount: view.getUint16(10, true),
    isLiquidatable: flag(view.getUint8(14), "ViewMargin"),
    collateral: view.getBigInt64(16, true),
    effectiveCollateral: view.getBigInt64(24, true),
    withdrawable: view.getBigUint64(40, true),
  };
}

/** Decodes `ViewMarginForAsset`'s return data, which must be of `assetId`. Throws {@link VenueDataError}. */
export function decodeAssetView(data: Uint8Array, assetId: number): AssetView {
  const view = checked(data, ASSET_MAGIC, 12, ASSET_RETURN_LEN, "ViewMarginForAsset");
  const found = view.getUint32(8, true);
  if (found !== assetId) {
    throw new VenueDataError(`ViewMarginForAsset answered for asset ${found}, not ${assetId}`);
  }
  return {
    assetId,
    hasPositionOrOrders: flag(view.getUint8(14), "ViewMarginForAsset"),
    baseLots: view.getBigInt64(24, true),
    markPriceTicks: view.getBigUint64(40, true),
    positionValue: view.getBigInt64(56, true),
  };
}

/** Decodes `ViewBbo`'s return data. Throws {@link VenueDataError}. */
export function decodeBboView(data: Uint8Array): BboView {
  const view = checked(data, BBO_MAGIC, 8, BBO_RETURN_LEN, "ViewBbo");
  const flags = view.getUint8(10);
  if ((flags & ~(HAS_BID | HAS_ASK)) !== 0) {
    throw new VenueDataError(`ViewBbo's flags hold bits it does not define: ${flags}`);
  }
  return {
    bestBid: flags & HAS_BID ? view.getBigUint64(16, true) : null,
    bestAsk: flags & HAS_ASK ? view.getBigUint64(24, true) : null,
    markPrice: view.getBigUint64(32, true),
    indexPrice: view.getBigUint64(40, true),
    markPriceSlot: view.getBigUint64(48, true),
    indexPriceSlot: view.getBigUint64(56, true),
  };
}

/**
 * The index price of `prices` read in `slot`, or `null` where a reduction must wait: an index
 * of zero, which Hawkeye reports for an asset without one, or one older than
 * {@link INDEX_PRICE_MAX_AGE_SLOTS}. The program's `index_price` rule.
 */
export function freshIndexPrice(prices: BboView, slot: bigint): bigint | null {
  const age = slot > prices.indexPriceSlot ? slot - prices.indexPriceSlot : 0n;
  return prices.indexPrice === 0n || age > INDEX_PRICE_MAX_AGE_SLOTS ? null : prices.indexPrice;
}

/**
 * The view's bytes at their full length, once the magic, then the version, then the length
 * are checked, in the program's order: a later version may be longer, and is told as a
 * version. A simulation records return data without its trailing zero bytes, so shorter data
 * is padded back with zeros; the magic ends in a byte that is not zero, so it is never cut.
 */
function checked(
  data: Uint8Array,
  magic: Uint8Array,
  versionAt: number,
  length: number,
  view: string,
): DataView {
  const bytes = new Uint8Array(Math.max(length, data.length));
  bytes.set(data, 0);
  if (data.length < magic.length || magic.some((byte, i) => bytes[i] !== byte)) {
    throw new VenueDataError(`the return data is not ${view}'s`);
  }
  const read = new DataView(bytes.buffer);
  const version = read.getUint16(versionAt, true);
  if (version !== RETURN_VERSION) {
    throw new VenueDataError(
      `${view} answered in version ${version}; this CLI reads ${RETURN_VERSION}`,
    );
  }
  if (data.length > length) {
    throw new VenueDataError(`${view} answered ${data.length} bytes; version 1 has ${length}`);
  }
  return read;
}

function flag(value: number, view: string): boolean {
  if (value > 1) {
    throw new VenueDataError(`${view} holds ${value} where a flag is 0 or 1`);
  }
  return value === 1;
}
