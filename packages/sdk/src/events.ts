/**
 * Program events (ADR 0005): decoding one event, and finding a transaction's events among
 * its inner instructions. Pure functions, shared by the web, the keeper and the indexer.
 *
 * Logs are never read for events: they are cut short silently, and a program can write
 * lines that look like another's. Inner instructions are not cut short, and an event counts
 * only if Ballast called itself, signed by the event authority.
 */
import type { LendingHealth, Portfolio, TradingHealth } from "@ballast/math";
import { type Address, getBase58Encoder } from "@solana/kit";
import {
  BALLAST_PROGRAM_ADDRESS,
  ByteReader,
  EVENT_AUTHORITY_ADDRESS,
  startsWith,
} from "./core.js";
import { BallastDecodeError } from "./errors.js";
import { readSettings, type StoredSettings } from "./settings.js";

/** First bytes of an event's CPI data: Anchor's `EVENT_IX_TAG`, little-endian. */
export const EVENT_TAG = new Uint8Array([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

/** `SettingsChanged`'s discriminator: sha256("event:SettingsChanged")[..8]. */
export const SETTINGS_CHANGED_DISCRIMINATOR = new Uint8Array([
  0xf9, 0xcf, 0xa3, 0x02, 0x75, 0x6f, 0x1d, 0xd6,
]);
/** sha256("event:VenueOpened")[..8]. */
export const VENUE_OPENED_DISCRIMINATOR = new Uint8Array([
  0x86, 0x1d, 0x6b, 0x5f, 0x3c, 0xfe, 0x09, 0xc8,
]);
/** sha256("event:FundsMoved")[..8]. */
export const FUNDS_MOVED_DISCRIMINATOR = new Uint8Array([
  0x2d, 0xd5, 0x8e, 0x1b, 0xe9, 0x4c, 0xd2, 0x08,
]);
/** sha256("event:OrderSent")[..8]. */
export const ORDER_SENT_DISCRIMINATOR = new Uint8Array([
  0x45, 0x91, 0x3e, 0xf3, 0xd0, 0x88, 0x5a, 0xf0,
]);

/** sha256("event:Protected")[..8]. */
export const PROTECTED_DISCRIMINATOR = new Uint8Array([
  0xb4, 0x54, 0x31, 0x14, 0xd4, 0xc9, 0xcf, 0x5a,
]);
/** sha256("event:WithdrawalFinished")[..8]. */
export const WITHDRAWAL_FINISHED_DISCRIMINATOR = new Uint8Array([
  0x1f, 0x99, 0x36, 0x28, 0x76, 0x3b, 0x51, 0x39,
]);
/** sha256("event:WithdrawalUnpaid")[..8]. */
export const WITHDRAWAL_UNPAID_DISCRIMINATOR = new Uint8Array([
  0x1f, 0xa5, 0x90, 0x1f, 0x35, 0x0b, 0x21, 0x1c,
]);

/** What every event begins with. */
export interface EventHeader {
  /** The version of the event's type. */
  readonly version: number;
  /** The Ballast account the event is about. */
  readonly account: Address;
  /** The account's events so far, this one included. No gaps: a missing number is a missed event. */
  readonly seq: bigint;
  readonly slot: bigint;
  /** The Unix time the instruction's rules used. */
  readonly unixTimestamp: bigint;
  /** Bytes after the fields this SDK knows, present only for a newer version of the type. */
  readonly rest?: Uint8Array;
}

/** How settings changed. A value this SDK does not know stays a number. */
export type SettingsChange = "created" | "applied" | "scheduled" | "appliedAfterDelay";

/** An account's settings changed, or will once their delay has passed. */
export interface SettingsChangedEvent extends EventHeader {
  readonly name: "SettingsChanged";
  readonly change: SettingsChange | number;
  /** From when the settings may be in force. */
  readonly effectiveAt: bigint;
  readonly settings: StoredSettings;
}

/** A venue was opened in the account's slot for its role, or its account was created again. */
export interface VenueOpenedEvent extends EventHeader {
  readonly name: "VenueOpened";
  readonly venue: "kamino" | "phoenix" | number;
  /** The venue was open already and this created its account again: Kamino's obligation, after klend closed it. */
  readonly reopened: boolean;
}

/** What moved funds. A value this SDK does not know stays a number. */
export type FundsOperation =
  | "depositCollateral"
  | "withdrawCollateral"
  | "borrow"
  | "repay"
  | "depositMargin"
  | "withdrawMargin"
  | "claimMargin"
  | "withdrawTokens"
  | "closeTokenAccount"
  | "withdrawLamports";

/**
 * The health an instruction read for its check, in micro-dollars: `kind` says which of the
 * two holds it. The other is zero, and both are for `none`.
 */
export interface EventHealth {
  readonly kind: "none" | "lending" | "trading" | number;
  readonly lending: LendingHealth;
  readonly trading: TradingHealth;
}

/** Funds moved between the account and a venue, or from the account to its owner. */
export interface FundsMovedEvent extends EventHeader {
  readonly name: "FundsMoved";
  readonly operation: FundsOperation | number;
  /** The mint of the tokens that moved; all zero (the System program's address) for lamports. */
  readonly mint: Address;
  /** What moved, in base units of `mint`; lamports for a closed token account or a lamport withdrawal; for a queued withdrawal, the amount requested. */
  readonly amount: bigint;
  /** The venue queued the withdrawal: nothing has moved yet, and a permissionless crank pays it later. */
  readonly queued: boolean;
  readonly health: EventHealth;
}

/** An order was sent to the trading venue, or the account's orders on a market cancelled. */
export interface OrderSentEvent extends EventHeader {
  readonly name: "OrderSent";
  readonly action: "placed" | "reduced" | "cancelled" | number;
  /** The market's asset, as the trading venue numbers it. */
  readonly assetId: number;
  readonly side: "buy" | "sell" | number;
  /** The order's size in base lots; 0 for a cancellation. */
  readonly baseLots: bigint;
  /** The worst price the order may fill at, in ticks; 0 for a cancellation. */
  readonly priceLimit: bigint;
  readonly health: EventHealth;
}

/**
 * The autopilot ran a remedy on the account (ADR 0009). With the settings in force,
 * `before` gives `decide()` the action that ran.
 */
export interface ProtectedEvent extends EventHeader {
  readonly name: "Protected";
  /** The tag of the remedy's instruction, from `top_up_trading` (0x41) to `reduce_trading` (0x44). */
  readonly remedy: number;
  /** Who called the remedy: anyone may. */
  readonly caller: Address;
  /**
   * In base units of USDC: deposited for a top-up, repaid for a withdrawal the trading venue
   * paid at once, requested for one it queued; zero for a reduction.
   */
  readonly amount: bigint;
  /** The share of each position a reduction closed, in basis points; zero for the others. */
  readonly fractionBps: number;
  /** The trading venue queued the withdrawal: `finish_withdrawal` repays once it pays. */
  readonly queued: boolean;
  /** Both venues' health as the decision read it, in base units of USDC. */
  readonly before: Portfolio;
  /** Both venues' health after the action; a venue the action did not touch is as before. */
  readonly after: Portfolio;
}

/** `finish_withdrawal` cleared the autopilot's withdrawal: its payout repaid, or not found in time. */
export interface WithdrawalFinishedEvent extends EventHeader {
  readonly name: "WithdrawalFinished";
  readonly caller: Address;
  /** The tag of the remedy that asked for the withdrawal. */
  readonly remedy: number;
  /** What the remedy asked for, in base units of USDC. */
  readonly requested: bigint;
  /** What was turned back into USDC: the amount requested, or zero when the window passed without the payout. */
  readonly unwrapped: bigint;
  /** What repaid lending debt; the rest stays in the account. */
  readonly repaid: bigint;
}

/** `finish_withdrawal` first missed the payout of the autopilot's withdrawal. */
export interface WithdrawalUnpaidEvent extends EventHeader {
  readonly name: "WithdrawalUnpaid";
  readonly caller: Address;
  /** The tag of the remedy that asked for the withdrawal. */
  readonly remedy: number;
  /** What the remedy asked for, in base units of USDC. */
  readonly requested: bigint;
  /** The slot from which `finish_withdrawal` may clear the record without the payout. */
  readonly clearableFrom: bigint;
}

/** An event type this SDK does not know: named, but not decoded. Not an error. */
export interface UnknownEvent {
  readonly name: "Unknown";
  readonly discriminator: Uint8Array;
  readonly version: number;
  /** The event, from its discriminator on. */
  readonly bytes: Uint8Array;
}

/**
 * An unknown type's account and `seq`, read where every type keeps them: ADR 0005 changes
 * the header only under new names for every type. `null` when it is too short to hold one.
 */
export function readUnknownEventHeader(
  event: UnknownEvent,
): { readonly account: Address; readonly seq: bigint } | null {
  if (event.bytes.length < HEADER_SIZE) {
    return null;
  }
  const reader = new ByteReader(event.bytes);
  return { account: reader.address(9), seq: reader.u64(41) };
}

export type BallastEvent =
  | SettingsChangedEvent
  | VenueOpenedEvent
  | FundsMovedEvent
  | OrderSentEvent
  | ProtectedEvent
  | WithdrawalFinishedEvent
  | WithdrawalUnpaidEvent
  | UnknownEvent;

const HEADER_SIZE = 65;
const SETTINGS_CHANGES = ["created", "applied", "scheduled", "appliedAfterDelay"] as const;
const VENUES = ["kamino", "phoenix"] as const;
const FUNDS_OPERATIONS = [
  "depositCollateral",
  "withdrawCollateral",
  "borrow",
  "repay",
  "depositMargin",
  "withdrawMargin",
  "claimMargin",
  "withdrawTokens",
  "closeTokenAccount",
  "withdrawLamports",
] as const;
const HEALTH_KINDS = ["none", "lending", "trading"] as const;
const ORDER_ACTIONS = ["placed", "reduced", "cancelled"] as const;
const ORDER_SIDES = ["buy", "sell"] as const;

/** One event type: its version 1 size without the tag, and its fields after the header. */
interface EventType {
  readonly name: Exclude<BallastEvent["name"], "Unknown">;
  readonly discriminator: Uint8Array;
  readonly size: number;
  read(reader: ByteReader): object;
}

const EVENT_TYPES: readonly EventType[] = [
  {
    name: "SettingsChanged",
    discriminator: SETTINGS_CHANGED_DISCRIMINATOR,
    size: 112,
    read: (r) => ({
      change: named(SETTINGS_CHANGES, r.u8(HEADER_SIZE), 1),
      effectiveAt: r.i64(HEADER_SIZE + 1),
      settings: readSettings(r, HEADER_SIZE + 9),
    }),
  },
  {
    name: "VenueOpened",
    discriminator: VENUE_OPENED_DISCRIMINATOR,
    size: 67,
    read: (r) => ({
      venue: named(VENUES, r.u8(HEADER_SIZE), 1),
      reopened: flag(r.u8(HEADER_SIZE + 1), "reopened"),
    }),
  },
  {
    name: "FundsMoved",
    discriminator: FUNDS_MOVED_DISCRIMINATOR,
    size: 180,
    read: (r) => ({
      operation: named(FUNDS_OPERATIONS, r.u8(HEADER_SIZE), 1),
      mint: r.address(HEADER_SIZE + 1),
      amount: r.u64(HEADER_SIZE + 33),
      queued: flag(r.u8(HEADER_SIZE + 41), "queued"),
      health: readHealth(r, HEADER_SIZE + 42),
    }),
  },
  {
    name: "OrderSent",
    discriminator: ORDER_SENT_DISCRIMINATOR,
    size: 160,
    read: (r) => ({
      action: named(ORDER_ACTIONS, r.u8(HEADER_SIZE), 1),
      assetId: r.u32(HEADER_SIZE + 1),
      side: named(ORDER_SIDES, r.u8(HEADER_SIZE + 5), 0),
      baseLots: r.u64(HEADER_SIZE + 6),
      priceLimit: r.u64(HEADER_SIZE + 14),
      health: readHealth(r, HEADER_SIZE + 22),
    }),
  },
  {
    name: "Protected",
    discriminator: PROTECTED_DISCRIMINATOR,
    size: 255,
    read: (r) => ({
      remedy: r.u8(HEADER_SIZE),
      caller: r.address(HEADER_SIZE + 1),
      amount: r.u64(HEADER_SIZE + 33),
      fractionBps: r.u32(HEADER_SIZE + 41),
      queued: flag(r.u8(HEADER_SIZE + 45), "queued"),
      before: readPortfolio(r, HEADER_SIZE + 46),
      after: readPortfolio(r, HEADER_SIZE + 118),
    }),
  },
  {
    name: "WithdrawalFinished",
    discriminator: WITHDRAWAL_FINISHED_DISCRIMINATOR,
    size: 122,
    read: (r) => ({
      caller: r.address(HEADER_SIZE),
      remedy: r.u8(HEADER_SIZE + 32),
      requested: r.u64(HEADER_SIZE + 33),
      unwrapped: r.u64(HEADER_SIZE + 41),
      repaid: r.u64(HEADER_SIZE + 49),
    }),
  },
  {
    name: "WithdrawalUnpaid",
    discriminator: WITHDRAWAL_UNPAID_DISCRIMINATOR,
    size: 114,
    read: (r) => ({
      caller: r.address(HEADER_SIZE),
      remedy: r.u8(HEADER_SIZE + 32),
      requested: r.u64(HEADER_SIZE + 33),
      clearableFrom: r.u64(HEADER_SIZE + 41),
    }),
  },
];

/**
 * Decodes an event from its CPI data (the tag, then the event). Throws
 * {@link BallastDecodeError} with reason `InvalidEvent` if the data is not one.
 *
 * A newer version of a known type is decoded as far as this SDK knows it, with the bytes
 * after in `rest`: fields are only ever added at the end. A value of an enumeration this
 * SDK does not know stays a number.
 */
export function decodeEvent(data: Uint8Array): BallastEvent {
  if (!startsWith(data, EVENT_TAG) || data.length < EVENT_TAG.length + 9) {
    throw new BallastDecodeError("InvalidEvent", "no event tag, discriminator and version");
  }
  const event = data.subarray(EVENT_TAG.length);
  const reader = new ByteReader(event);
  const version = reader.u8(8);
  const type = EVENT_TYPES.find((known) => startsWith(event, known.discriminator));
  if (type === undefined) {
    return { name: "Unknown", discriminator: event.slice(0, 8), version, bytes: event.slice() };
  }
  if (version === 0 || (version === 1 && event.length !== type.size) || event.length < type.size) {
    throw new BallastDecodeError(
      "InvalidEvent",
      `${type.name} version ${version} of ${event.length} bytes`,
    );
  }
  return {
    name: type.name,
    version,
    account: reader.address(9),
    seq: reader.u64(41),
    slot: reader.u64(49),
    unixTimestamp: reader.i64(57),
    ...type.read(reader),
    ...(version > 1 ? { rest: event.slice(type.size) } : {}),
  } as BallastEvent;
}

/** The name of `value` in an enumeration whose first value is `first`, or the number. */
function named<T extends string>(names: readonly T[], value: number, first: 0 | 1): T | number {
  return names[value - first] ?? value;
}

function flag(value: number, field: string): boolean {
  if (value > 1) {
    throw new BallastDecodeError("InvalidEvent", `${field} flag is ${value}`);
  }
  return value === 1;
}

function readHealth(r: ByteReader, at: number): EventHealth {
  return { kind: named(HEALTH_KINDS, r.u8(at), 0), ...readPortfolio(r, at + 1) };
}

/** Both venues' health: the lending venue's four numbers, then the trading venue's five. */
function readPortfolio(r: ByteReader, at: number): Portfolio {
  return {
    lending: {
      collateral: r.i64(at),
      debt: r.i64(at + 8),
      allowedDebt: r.i64(at + 16),
      liquidationDebt: r.i64(at + 24),
    },
    trading: {
      equity: r.i64(at + 32),
      maintenance: r.i64(at + 40),
      initial: r.i64(at + 48),
      notional: r.i64(at + 56),
      withdrawable: r.i64(at + 64),
    },
  };
}

/** An instruction as `getTransaction` returns it (`json` encoding), or with raw data. */
export interface TransactionInstruction {
  readonly programIdIndex: number | bigint;
  readonly accounts: readonly (number | bigint)[];
  /** Base58, as `getTransaction` returns it, or raw bytes, as Yellowstone does. */
  readonly data: string | Uint8Array;
  /** 1 for a top-level instruction, one more for each call level. */
  readonly stackHeight?: number | bigint | null;
}

/** The part of a `getTransaction` result (`json` encoding) the walker reads. */
export interface TransactionWithMeta {
  readonly transaction: {
    readonly message: {
      readonly accountKeys: readonly Address[];
      readonly instructions: readonly TransactionInstruction[];
    };
  };
  readonly meta: {
    readonly err: unknown;
    readonly innerInstructions?:
      | readonly {
          readonly index: number | bigint;
          readonly instructions: readonly TransactionInstruction[];
        }[]
      | null;
    readonly loadedAddresses?: {
      readonly writable: readonly Address[];
      readonly readonly: readonly Address[];
    } | null;
  } | null;
}

const base58 = getBase58Encoder();

/**
 * The Ballast events of a transaction, in order (ADR 0005, "Reading events").
 *
 * A failed transaction has none. An inner instruction is an event only if its program is
 * Ballast, its first account is the event authority, its data starts with the tag and its
 * direct caller is Ballast. A group of inner instructions where any lacks its stack height
 * is skipped whole, because the callers in it cannot be told.
 *
 * Throws {@link BallastDecodeError} if an authentic event cannot be decoded: the program
 * wrote it, so that is a bug or a program newer than this SDK's rules, never noise.
 */
export function readTransactionEvents(
  transaction: TransactionWithMeta,
  programAddress: Address = BALLAST_PROGRAM_ADDRESS,
  eventAuthority: Address = EVENT_AUTHORITY_ADDRESS,
): BallastEvent[] {
  return walk(transaction, programAddress, eventAuthority).map(({ event }) => event);
}

/** The top-level instruction an event came from. */
export interface EmittingInstruction {
  /** Its place in the transaction's message. */
  readonly index: number;
  readonly programAddress: Address | undefined;
  /** Its accounts, in order, with the lookup tables' addresses resolved. */
  readonly accounts: readonly (Address | undefined)[];
  readonly data: Uint8Array;
}

/**
 * {@link readTransactionEvents}, each event with the top-level instruction that emitted it:
 * for example, `create_account`'s owner and account ({@link decodeCreateAccountData}), or the
 * caller of a remedy.
 */
export function readEmittedEvents(
  transaction: TransactionWithMeta,
  programAddress: Address = BALLAST_PROGRAM_ADDRESS,
  eventAuthority: Address = EVENT_AUTHORITY_ADDRESS,
): { readonly event: BallastEvent; readonly instruction: EmittingInstruction }[] {
  return walk(transaction, programAddress, eventAuthority).map(({ event, index, top, key }) => ({
    event,
    instruction: {
      index,
      programAddress: key(top.programIdIndex),
      accounts: top.accounts.map(key),
      data: bytesOf(top.data),
    },
  }));
}

/** The walk both readers share. It reads nothing of the top-level instruction but its program. */
function walk(
  transaction: TransactionWithMeta,
  programAddress: Address,
  eventAuthority: Address,
): {
  readonly event: BallastEvent;
  readonly index: number;
  readonly top: TransactionInstruction;
  readonly key: (index: number | bigint) => Address | undefined;
}[] {
  const { meta } = transaction;
  if (meta === null || meta.err !== null) {
    return [];
  }
  const { accountKeys, instructions } = transaction.transaction.message;
  const keys = [
    ...accountKeys,
    ...(meta.loadedAddresses?.writable ?? []),
    ...(meta.loadedAddresses?.readonly ?? []),
  ];
  const key = (index: number | bigint): Address | undefined => keys[Number(index)];
  const events: ReturnType<typeof walk> = [];
  for (const group of meta.innerInstructions ?? []) {
    const top = instructions[Number(group.index)];
    if (top === undefined || group.instructions.some((ix) => ix.stackHeight == null)) {
      continue;
    }
    // The programs on the call stack, by stack height - 1.
    const stack: (Address | undefined)[] = [key(top.programIdIndex)];
    for (const ix of group.instructions) {
      const height = Number(ix.stackHeight);
      if (height < 2 || height > stack.length + 1) {
        break;
      }
      stack.length = height - 1;
      const caller = stack[height - 2];
      const program = key(ix.programIdIndex);
      stack.push(program);
      const first = ix.accounts[0];
      if (
        program !== programAddress ||
        caller !== programAddress ||
        first === undefined ||
        key(first) !== eventAuthority
      ) {
        continue;
      }
      const data = bytesOf(ix.data);
      if (startsWith(data, EVENT_TAG)) {
        events.push({ event: decodeEvent(data), index: Number(group.index), top, key });
      }
    }
  }
  return events;
}

const bytesOf = (data: string | Uint8Array): Uint8Array =>
  typeof data === "string" ? new Uint8Array(base58.encode(data)) : data;
