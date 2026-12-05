/**
 * Phoenix's data a client reads as the program reads it (`docs/reference/venues.md`):
 * Hawkeye's views of a trader account, and the trader's requests in the withdraw queue.
 *
 * The program reads the views by CPI; a client reads them by simulating the view
 * instruction, which returns the same bytes. Each is checked in the program's order
 * (`venues/phoenix/margin.rs`, `queue.rs`): the magic naming the view, then the version,
 * then the length, the flags, and the asset asked for. Data that fails a check throws
 * {@link VenueDataError}, which names the error the program would answer with.
 */
import { AccountRole, type Address, type Instruction } from "@solana/kit";
import { ByteReader } from "../core.js";
import type { ProgramErrorName } from "../errors.js";
import {
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_PERP_ASSET_MAP,
} from "./phoenix.js";

/** Data of a venue that the program would not read: a client stops rather than guess. */
export class VenueDataError extends Error {
  override readonly name = "VenueDataError";
  /** `program`: the error the program answers this data with. */
  constructor(
    message: string,
    readonly program: ProgramErrorName,
  ) {
    super(message);
  }
}

/** The version of Hawkeye's return data the program reads. */
export const HAWKEYE_RETURN_VERSION = 1;

/** A view: its instruction's discriminant, and how its return data starts and how long it is. */
interface View {
  readonly name: string;
  /** The instruction's discriminant, from Hawkeye's IDL. */
  readonly instruction: Uint8Array;
  /** The return data's first eight bytes: the first eight of SHA-256 of the view's name. */
  readonly magic: Uint8Array;
  readonly versionAt: number;
  /** The length of version 1's return data. */
  readonly length: number;
}

export const HAWKEYE_VIEWS = {
  margin: {
    name: "ViewMargin",
    instruction: Uint8Array.of(0xb2, 0x0a, 0x7c, 0xad, 0xec, 0xd2, 0x75, 0x06),
    magic: Uint8Array.of(0x3f, 0x25, 0xff, 0x3d, 0x9d, 0x5b, 0x5f, 0x95),
    versionAt: 8,
    length: 112,
  },
  asset: {
    name: "ViewMarginForAsset",
    instruction: Uint8Array.of(0x20, 0x12, 0xaf, 0xfe, 0xa1, 0xed, 0x4d, 0x9b),
    magic: Uint8Array.of(0xb9, 0x1d, 0x5e, 0x28, 0xf8, 0xff, 0x58, 0xdb),
    versionAt: 12,
    length: 128,
  },
  bbo: {
    name: "ViewBbo",
    instruction: Uint8Array.of(0x37, 0x5f, 0x23, 0x2d, 0x53, 0xaf, 0x12, 0x52),
    magic: Uint8Array.of(0x71, 0x41, 0xa7, 0x1f, 0xa3, 0x1f, 0xca, 0xef),
    versionAt: 8,
    length: 64,
  },
} as const satisfies Record<string, View>;

/** `ViewBbo`'s flags: the book has a bid, the book has an ask. */
const HAS_BID = 1;
const HAS_ASK = 2;

const ro = (address: Address) => ({ address, role: AccountRole.READONLY });

/** The accounts every view takes first, all read-only. */
const VIEW_ACCOUNTS = [
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_PERP_ASSET_MAP,
];

const viewInstruction = (accounts: readonly Address[], data: Uint8Array): Instruction => ({
  programAddress: PHOENIX_HAWKEYE_ADDRESS,
  accounts: [...VIEW_ACCOUNTS, ...accounts].map(ro),
  data,
});

/** `ViewMargin` of the trader account `trader`. */
export function viewMarginInstruction(trader: Address): Instruction {
  return viewInstruction([trader], HAWKEYE_VIEWS.margin.instruction);
}

/** `ViewMarginForAsset` of `trader` in the asset `assetId`: the asset id, then four zero bytes. */
export function viewAssetInstruction(trader: Address, assetId: number): Instruction {
  const data = new Uint8Array(16);
  data.set(HAWKEYE_VIEWS.asset.instruction, 0);
  new DataView(data.buffer).setUint32(8, assetId, true);
  return viewInstruction([trader], data);
}

/** `ViewBbo` of the market whose order book and splines are given. */
export function viewBboInstruction(market: {
  readonly orderbook: Address;
  readonly splines: Address;
}): Instruction {
  return viewInstruction([market.orderbook, market.splines], HAWKEYE_VIEWS.bbo.instruction);
}

/**
 * A view's return data once its magic, then its version, then its length are checked, in
 * the program's order: a later version may be longer, and is told as a version.
 *
 * `simulated`: the bytes come from a simulation, which records return data without its
 * trailing zero bytes; they are padded back with zeros. The magic ends in a byte that is
 * not zero, so it is never cut. Without it the bytes are checked as the program has them,
 * at their full length.
 *
 * @throws {VenueDataError}
 */
export function hawkeyeView(
  data: Uint8Array,
  kind: keyof typeof HAWKEYE_VIEWS,
  simulated = false,
): ByteReader {
  const view: View = HAWKEYE_VIEWS[kind];
  const bytes =
    simulated && data.length < view.length
      ? (() => {
          const padded = new Uint8Array(view.length);
          padded.set(data, 0);
          return padded;
        })()
      : data;
  if (
    data.length < view.magic.length ||
    view.magic.some((byte, at) => data[at] !== byte) ||
    bytes.length < view.versionAt + 2
  ) {
    throw new VenueDataError(`the return data is not ${view.name}'s`, "UnexpectedReturnData");
  }
  const read = new ByteReader(bytes);
  const version = read.u16(view.versionAt);
  if (version !== HAWKEYE_RETURN_VERSION) {
    throw new VenueDataError(
      `${view.name} answered in version ${version}; version ${HAWKEYE_RETURN_VERSION} is read`,
      "UnsupportedReturnVersion",
    );
  }
  if (bytes.length !== view.length) {
    throw new VenueDataError(
      `${view.name} answered ${bytes.length} bytes; version 1 has ${view.length}`,
      "UnexpectedReturnData",
    );
  }
  return read;
}

function flag(value: number, view: string): boolean {
  if (value > 1) {
    throw new VenueDataError(
      `${view} holds ${value} where a flag is 0 or 1`,
      "UnexpectedReturnData",
    );
  }
  return value === 1;
}

/** A trader's margin, as `ViewMargin` reports it. Money is in quote lots: micro-dollars. */
export interface MarginView {
  /** Markets the trader has a position or resting orders in. */
  readonly positionCount: number;
  readonly isLiquidatable: boolean;
  /** Deposits less withdrawals, plus realized profit, less losses, fees and funding. */
  readonly collateral: bigint;
  /** The collateral with open profit and loss: the trader's equity. */
  readonly effectiveCollateral: bigint;
  /** What Phoenix lets the trader withdraw now. */
  readonly withdrawable: bigint;
  readonly initialMargin: bigint;
  readonly maintenanceMargin: bigint;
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

/**
 * Decodes `ViewMargin`'s return data; `simulated` as in {@link hawkeyeView}.
 *
 * @throws {VenueDataError}
 */
export function decodeMarginView(data: Uint8Array, simulated = false): MarginView {
  const view = hawkeyeView(data, "margin", simulated);
  return {
    positionCount: view.u16(10),
    isLiquidatable: flag(view.u8(14), "ViewMargin"),
    collateral: view.i64(16),
    effectiveCollateral: view.i64(24),
    withdrawable: view.u64(40),
    initialMargin: view.u64(48),
    maintenanceMargin: view.u64(56),
  };
}

/**
 * Decodes `ViewMarginForAsset`'s return data, which must be of `assetId`; `simulated` as in
 * {@link hawkeyeView}.
 *
 * @throws {VenueDataError}
 */
export function decodeAssetView(data: Uint8Array, assetId: number, simulated = false): AssetView {
  const view = hawkeyeView(data, "asset", simulated);
  const found = view.u32(8);
  if (found !== assetId) {
    throw new VenueDataError(
      `ViewMarginForAsset answered for asset ${found}, not ${assetId}`,
      "WrongAsset",
    );
  }
  return {
    assetId,
    hasPositionOrOrders: flag(view.u8(14), "ViewMarginForAsset"),
    baseLots: view.i64(24),
    markPriceTicks: view.u64(40),
    positionValue: view.i64(56),
  };
}

/**
 * Decodes `ViewBbo`'s return data; `simulated` as in {@link hawkeyeView}.
 *
 * @throws {VenueDataError}
 */
export function decodeBboView(data: Uint8Array, simulated = false): BboView {
  const view = hawkeyeView(data, "bbo", simulated);
  const flags = view.u8(10);
  if ((flags & ~(HAS_BID | HAS_ASK)) !== 0) {
    throw new VenueDataError(
      `ViewBbo's flags hold bits it does not define: ${flags}`,
      "UnexpectedReturnData",
    );
  }
  return {
    bestBid: flags & HAS_BID ? view.u64(16) : null,
    bestAsk: flags & HAS_ASK ? view.u64(24) : null,
    markPrice: view.u64(32),
    indexPrice: view.u64(40),
    markPriceSlot: view.u64(48),
    indexPriceSlot: view.u64(56),
  };
}

/** Phoenix's discriminant of the withdraw queue: the first eight bytes of SHA-256 of `account:withdraw_queue`. */
export const WITHDRAW_QUEUE_DISCRIMINANT = Uint8Array.of(
  0x7d,
  0x3b,
  0x5e,
  0x6c,
  0xab,
  0x10,
  0x2b,
  0xe4,
);
/** How many requests the queue holds at most. */
export const WITHDRAW_QUEUE_CAPACITY = 2_048;
/** Where the nodes start, and the size of one. A node's index counts from one, zero being none. */
const NODES_AT = 144;
const NODE_LEN = 104;
/** The size of the account. */
export const WITHDRAW_QUEUE_LEN = NODES_AT + NODE_LEN * WITHDRAW_QUEUE_CAPACITY;

/** A request in Phoenix's withdraw queue. Money is in quote lots: micro-dollars. */
export interface WithdrawRequest {
  /** The trader account that asked. */
  readonly trader: Address;
  /** The wallet the payout goes to: `ConsumeWithdrawQueue` needs it and its token account. */
  readonly wallet: Address;
  readonly amount: bigint;
}

/** What the queue says of one trader. Money is in quote lots: micro-dollars. */
export interface WithdrawQueueReading {
  /** The fee of an immediate withdrawal. */
  readonly immediateFee: bigint;
  /** The fee the crank takes from the trader's collateral when it pays a queued request. */
  readonly enqueueingFee: bigint;
  /** The trader's active requests: Phoenix allows one, as a new one replaces it. */
  readonly requests: number;
  /** What they ask for together. */
  readonly amount: bigint;
}

/**
 * The queue's requests from its head, each with whether it is still active: unless Phoenix has
 * finished with it (states 4 to 7: paid, rejected, dropped, cancelled); a state this reader
 * does not know counts as active, since Phoenix may yet pay it. The walk follows the deque
 * for as many nodes as the allocator counts, {@link WITHDRAW_QUEUE_CAPACITY} at most, and
 * refuses a link outside the account rather than loop.
 *
 * @throws {VenueDataError}
 */
function* walkWithdrawQueue(
  queue: ByteReader,
): Generator<WithdrawRequest & { readonly active: boolean }> {
  const unreadable = (message: string) =>
    new VenueDataError(`Phoenix's withdraw queue ${message}`, "UnreadableWithdrawQueue");
  if (
    queue.length !== WITHDRAW_QUEUE_LEN ||
    WITHDRAW_QUEUE_DISCRIMINANT.some((byte, at) => queue.u8(at) !== byte)
  ) {
    throw unreadable("is not the size or the kind that is read");
  }
  const size = queue.u64(128);
  if (size > BigInt(WITHDRAW_QUEUE_CAPACITY)) {
    throw unreadable(`counts ${size} requests, more than it holds`);
  }
  for (let walked = 0n, index = queue.u32(120); walked < size; walked += 1n) {
    if (index < 1 || index > WITHDRAW_QUEUE_CAPACITY) {
      throw unreadable(`links to node ${index}, which it has not`);
    }
    const node = NODES_AT + NODE_LEN * (index - 1);
    const state = queue.u8(node + 98);
    yield {
      trader: queue.address(node + 8),
      wallet: queue.address(node + 40),
      amount: queue.u64(node + 72),
      active: state < 4 || state > 7,
    };
    index = queue.u32(node + 4);
  }
}

/**
 * Reads Phoenix's withdraw queue for the trader account `trader`: the header's two fees,
 * then the trader's active requests.
 *
 * @throws {VenueDataError}
 */
export function readWithdrawQueue(data: Uint8Array, trader: Address): WithdrawQueueReading {
  const queue = new ByteReader(data);
  let requests = 0;
  let amount = 0n;
  for (const request of walkWithdrawQueue(queue)) {
    if (request.active && request.trader === trader) {
      requests += 1;
      amount += request.amount;
    }
  }
  return { immediateFee: queue.u64(64), enqueueingFee: queue.u64(72), requests, amount };
}

/**
 * The request at the queue's head: the first one still active, which `ConsumeWithdrawQueue`
 * pays next, whoever asked. `null` when the queue has none. A request of ours behind it waits
 * until someone cranks it (ADR 0013).
 *
 * @throws {VenueDataError}
 */
export function withdrawQueueHead(data: Uint8Array): WithdrawRequest | null {
  for (const { active, ...request } of walkWithdrawQueue(new ByteReader(data))) {
    if (active) {
      return request;
    }
  }
  return null;
}
