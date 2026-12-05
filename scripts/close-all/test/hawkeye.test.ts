/**
 * Hawkeye's views as close-all reads them: the SDK's instructions and decoders
 * (`@ballast/sdk`, `venues/hawkeye`), on return data laid out from the reference's offsets,
 * not the SDK's, and recorded as a simulation records it; and the CLI's own rule on the index
 * price. What the CLI relies on is pinned here, so a change in the SDK that breaks it fails here.
 */
import {
  decodeAssetView,
  decodeBboView,
  decodeMarginView,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_PERP_ASSET_MAP,
  VenueDataError,
  viewAssetInstruction,
  viewBboInstruction,
  viewMarginInstruction,
} from "@ballast/sdk";
import { AccountRole } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { freshIndexPrice } from "../src/hawkeye.js";
import { KEY } from "./fake.js";

/** Return data laid out as the reference gives it (`docs/reference/venues.md`, "Hawkeye's views"). */
function bytes(
  length: number,
  magic: readonly number[],
  write: (view: DataView, data: Uint8Array) => void,
): Uint8Array {
  const data = new Uint8Array(length);
  data.set(magic, 0);
  write(new DataView(data.buffer), data);
  return data;
}
const MARGIN_MAGIC = [0x3f, 0x25, 0xff, 0x3d, 0x9d, 0x5b, 0x5f, 0x95];
const ASSET_MAGIC = [0xb9, 0x1d, 0x5e, 0x28, 0xf8, 0xff, 0x58, 0xdb];
const BBO_MAGIC = [0x71, 0x41, 0xa7, 0x1f, 0xa3, 0x1f, 0xca, 0xef];

const margin = (version = 1, length = 112) =>
  bytes(length, MARGIN_MAGIC, (view, data) => {
    view.setUint16(8, version, true);
    view.setUint16(10, 2, true);
    data[12] = 1;
    data[13] = 3;
    data[14] = 1;
    view.setBigInt64(16, -5_000_000n, true);
    view.setBigInt64(24, 7_000_000n, true);
    view.setBigInt64(32, 1n, true);
    view.setBigUint64(40, 3_000_000n, true);
    view.setBigUint64(104, 9n, true);
  });
const asset = (assetId: number, flag = 1) =>
  bytes(128, ASSET_MAGIC, (view, data) => {
    view.setUint32(8, assetId, true);
    view.setUint16(12, 1, true);
    data[14] = flag;
    view.setBigInt64(24, -2_000n, true);
    view.setBigUint64(40, 150_000n, true);
    view.setBigInt64(56, -300_000_000n, true);
  });
const bbo = (flags: number) =>
  bytes(64, BBO_MAGIC, (view, data) => {
    view.setUint16(8, 1, true);
    data[10] = flags;
    view.setBigUint64(16, 149_950n, true);
    view.setBigUint64(24, 150_050n, true);
    view.setBigUint64(32, 150_010n, true);
    view.setBigUint64(40, 150_000n, true);
    view.setBigUint64(48, 999n, true);
    view.setBigUint64(56, 990n, true);
  });

/** What a simulation records: the bytes without their trailing zeros. */
function trimmed(data: Uint8Array): Uint8Array {
  let end = data.length;
  while (end > 0 && data[end - 1] === 0) {
    end -= 1;
  }
  return data.slice(0, end);
}

describe("ViewMargin's return data", () => {
  it("is read at the reference's offsets, in the fields the CLI uses", () => {
    expect(decodeMarginView(margin(), true)).toMatchObject({
      positionCount: 2,
      isLiquidatable: true,
      collateral: -5_000_000n,
      effectiveCollateral: 7_000_000n,
      withdrawable: 3_000_000n,
    });
  });

  it("is read as recorded, its trailing zero bytes cut, and padded back", () => {
    const data = bytes(112, MARGIN_MAGIC, (view) => {
      view.setUint16(8, 1, true);
      view.setBigInt64(16, 42n, true);
    });
    const cut = trimmed(data);
    expect(cut.length).toBe(17);
    expect(decodeMarginView(cut, true)).toMatchObject({
      positionCount: 0,
      isLiquidatable: false,
      collateral: 42n,
      effectiveCollateral: 0n,
      withdrawable: 0n,
    });
  });

  it("is refused when it is another view's, or too short to say", () => {
    expect(() => decodeMarginView(asset(0), true)).toThrow(VenueDataError);
    expect(() => decodeMarginView(margin().slice(0, 7), true)).toThrow(/is not ViewMargin's/);
    expect(() => decodeMarginView(new Uint8Array(0), true)).toThrow(/is not ViewMargin's/);
  });

  it("is refused in a version the CLI does not read, longer or not", () => {
    expect(() => decodeMarginView(margin(2), true)).toThrow(/in version 2; version 1 is read/);
    expect(() => decodeMarginView(margin(2, 120), true)).toThrow(/in version 2; version 1 is read/);
    expect(() => decodeMarginView(margin(0), true)).toThrow(/version 0/);
  });

  it("is refused when version 1 comes longer than its layout", () => {
    const long = margin(1, 113);
    long[112] = 1;
    expect(() => decodeMarginView(long, true)).toThrow(/113 bytes; version 1 has 112/);
  });

  it("is refused when a flag is neither 0 nor 1", () => {
    const data = margin();
    data[14] = 2;
    expect(() => decodeMarginView(data, true)).toThrow(/holds 2 where a flag is 0 or 1/);
  });
});

describe("ViewMarginForAsset's return data", () => {
  it("is read at the reference's offsets, for the asset asked for", () => {
    expect(decodeAssetView(asset(1), 1, true)).toEqual({
      assetId: 1,
      hasPositionOrOrders: true,
      baseLots: -2_000n,
      markPriceTicks: 150_000n,
      positionValue: -300_000_000n,
    });
  });

  it("is refused for another asset than the one asked for", () => {
    expect(() => decodeAssetView(asset(2), 1, true)).toThrow(/answered for asset 2, not 1/);
  });

  it("is refused when its flag is neither 0 nor 1, or its magic is another's", () => {
    expect(() => decodeAssetView(asset(0, 3), 0, true)).toThrow(VenueDataError);
    expect(() => decodeAssetView(margin(), 0, true)).toThrow(/not ViewMarginForAsset's/);
  });
});

describe("ViewBbo's return data", () => {
  it("reads the bid and the ask only where its flags say the book has them", () => {
    expect(decodeBboView(bbo(3), true)).toEqual({
      bestBid: 149_950n,
      bestAsk: 150_050n,
      markPrice: 150_010n,
      indexPrice: 150_000n,
      markPriceSlot: 999n,
      indexPriceSlot: 990n,
    });
    expect(decodeBboView(bbo(1), true)).toMatchObject({ bestBid: 149_950n, bestAsk: null });
    expect(decodeBboView(bbo(2), true)).toMatchObject({ bestBid: null, bestAsk: 150_050n });
    expect(decodeBboView(bbo(0), true)).toMatchObject({ bestBid: null, bestAsk: null });
  });

  it("is refused when its flags hold bits the layout does not define", () => {
    expect(() => decodeBboView(bbo(4), true)).toThrow(/bits it does not define: 4/);
    expect(() => decodeBboView(bbo(0x83), true)).toThrow(VenueDataError);
  });
});

describe("the index price", () => {
  const prices = (indexPrice: bigint, indexPriceSlot: bigint) => ({
    bestBid: null,
    bestAsk: null,
    markPrice: 1n,
    indexPrice,
    markPriceSlot: 0n,
    indexPriceSlot,
  });

  it("is fresh up to 50 slots old, as the program's rule has it", () => {
    expect(freshIndexPrice(prices(150_000n, 950n), 1_000n)).toBe(150_000n);
    expect(freshIndexPrice(prices(150_000n, 949n), 1_000n)).toBeNull();
  });

  it("is none when Hawkeye reports zero, the asset having no oracle", () => {
    expect(freshIndexPrice(prices(0n, 1_000n), 1_000n)).toBeNull();
  });

  it("set in a slot later than the reading's is fresh", () => {
    expect(freshIndexPrice(prices(7n, 1_002n), 1_000n)).toBe(7n);
  });
});

describe("the views' instructions", () => {
  const prefix = [
    PHOENIX_ETERNAL_ADDRESS,
    PHOENIX_GLOBAL_CONFIG,
    PHOENIX_GLOBAL_TRADER_INDEX,
    PHOENIX_ACTIVE_TRADER_BUFFER,
    PHOENIX_PERP_ASSET_MAP,
  ];
  const readOnly = (addresses: readonly string[]) =>
    addresses.map((address) => ({ address, role: AccountRole.READONLY }));

  it("ViewMargin names the exchange's five accounts, then the trader, all read-only", () => {
    const instruction = viewMarginInstruction(KEY(201));
    expect(instruction.programAddress).toBe(PHOENIX_HAWKEYE_ADDRESS);
    expect(instruction.accounts).toEqual(readOnly([...prefix, KEY(201)]));
    expect([...(instruction.data ?? [])]).toEqual([0xb2, 0x0a, 0x7c, 0xad, 0xec, 0xd2, 0x75, 0x06]);
  });

  it("ViewMarginForAsset takes the asset id as a u32, then four zero bytes", () => {
    const instruction = viewAssetInstruction(KEY(201), 0x0102_0304);
    expect(instruction.accounts).toEqual(readOnly([...prefix, KEY(201)]));
    expect([...(instruction.data ?? [])]).toEqual([
      0x20, 0x12, 0xaf, 0xfe, 0xa1, 0xed, 0x4d, 0x9b, 0x04, 0x03, 0x02, 0x01, 0, 0, 0, 0,
    ]);
  });

  it("ViewBbo names the market's order book and splines last", () => {
    const instruction = viewBboInstruction({ orderbook: KEY(202), splines: KEY(203) });
    expect(instruction.accounts).toEqual(readOnly([...prefix, KEY(202), KEY(203)]));
    expect([...(instruction.data ?? [])]).toEqual([0x37, 0x5f, 0x23, 0x2d, 0x53, 0xaf, 0x12, 0x52]);
  });
});
