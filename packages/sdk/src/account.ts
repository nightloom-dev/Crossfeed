/**
 * `BallastAccount`: its address and its bytes (`docs/reference/accounts.md`).
 */
import {
  type Address,
  getAddressEncoder,
  getProgramDerivedAddress,
  type ProgramDerivedAddressBump,
} from "@solana/kit";
import { BALLAST_PROGRAM_ADDRESS, ByteReader, startsWith } from "./core.js";
import { BallastDecodeError } from "./errors.js";
import { readSettings, type StoredSettings } from "./settings.js";

/** Size of a Ballast account in bytes. */
export const ACCOUNT_SIZE = 1024;
/** Layout version this SDK reads. */
export const ACCOUNT_VERSION = 1;
/** First seed of an account's address. */
export const ACCOUNT_SEED = "account";
/** First bytes of every Ballast account: "BLST_ACC". */
export const ACCOUNT_DISCRIMINATOR = new TextEncoder().encode("BLST_ACC");

/** The address of the owner's account number `index`, with its bump. */
export async function findBallastAccountAddress(
  owner: Address,
  index: number,
  programAddress: Address = BALLAST_PROGRAM_ADDRESS,
): Promise<{ readonly address: Address; readonly bump: ProgramDerivedAddressBump }> {
  if (!Number.isInteger(index) || index < 0 || index > 0xffff) {
    throw new RangeError(`index must be an integer in [0, 65535], got ${String(index)}`);
  }
  const indexBytes = new Uint8Array([index & 0xff, index >> 8]);
  const [address, bump] = await getProgramDerivedAddress({
    programAddress,
    seeds: [ACCOUNT_SEED, getAddressEncoder().encode(owner), indexBytes],
  });
  return { address, bump };
}

/**
 * The event authority of `programAddress`: the address that signs its events (ADR 0005),
 * `["__event_authority"]`. For the SDK's own program it is {@link EVENT_AUTHORITY_ADDRESS}.
 */
export async function findEventAuthorityAddress(
  programAddress: Address = BALLAST_PROGRAM_ADDRESS,
): Promise<Address> {
  const [address] = await getProgramDerivedAddress({
    programAddress,
    seeds: [new TextEncoder().encode("__event_authority")],
  });
  return address;
}

/** What a Ballast account pins for Kamino when the owner opens it. */
export interface KaminoConfig {
  readonly lendingMarket: Address;
  /** The obligation, owned by the account's address. */
  readonly obligation: Address;
  /** The reserve the collateral goes to. */
  readonly collateralReserve: Address;
  /** The reserve the debt comes from. */
  readonly debtReserve: Address;
}

/** A Phoenix perp market an account may trade. */
export interface PhoenixMarket {
  readonly orderbook: Address;
  readonly splines: Address;
  /** Phoenix's id of the market's asset (SOL 0, BTC 1 and ETH 2 on mainnet). */
  readonly assetId: number;
}

/** What a Ballast account pins for Phoenix when the owner opens it. */
export interface PhoenixConfig {
  /** The trader account, whose authority is the Ballast account. */
  readonly traderAccount: Address;
  /** The markets the account may trade, in the order the owner gave them. */
  readonly markets: readonly PhoenixMarket[];
}

/**
 * A venue slot. A venue or a configuration version this SDK does not know keeps its raw
 * configuration bytes (and an unknown venue stays a number).
 */
export type VenueSlot =
  | { readonly venue: "kamino"; readonly configVersion: 1; readonly config: KaminoConfig }
  | { readonly venue: "phoenix"; readonly configVersion: 1; readonly config: PhoenixConfig }
  | {
      readonly venue: "kamino" | "phoenix" | number;
      readonly configVersion: number;
      readonly config: Uint8Array;
    };

/** A margin withdrawal the autopilot asked for and has not finished (ADR 0009). */
export interface AutopilotWithdrawal {
  /** The amount asked for, in base units of USDC. */
  readonly amount: bigint;
  /** The slot the remedy asked in. */
  readonly slot: bigint;
  /** The slot `finish_withdrawal` first missed the payout in, or `null` while it has not. */
  readonly unpaidSince: bigint | null;
  /** The tag of the remedy that asked: `repay_lending` or `return_excess`. */
  readonly remedy: number;
}

/** A Ballast account, decoded. */
export interface BallastAccount {
  readonly version: number;
  readonly bump: number;
  /** The account's number among its owner's accounts, a seed of its address. */
  readonly index: number;
  /** The only signer of owner instructions and the only destination of withdrawals. */
  readonly owner: Address;
  /** The settings in force. */
  readonly settings: StoredSettings;
  /** A risk-increasing change waiting for its delay, or `null`. */
  readonly pending: {
    /** Unix time from which the settings may be applied. */
    readonly effectiveAt: bigint;
    readonly settings: StoredSettings;
  } | null;
  /** The lending venue, or `null` before it is opened. */
  readonly lending: VenueSlot | null;
  /** The trading venue, or `null` before it is opened. */
  readonly trading: VenueSlot | null;
  /** Events emitted about the account so far: the `seq` of the last one. */
  readonly eventCount: bigint;
  /** The autopilot's withdrawal from the trading venue that is still on its way, or `null`. */
  readonly withdrawal: AutopilotWithdrawal | null;
}

const VENUES = new Map<number, "kamino" | "phoenix">([
  [1, "kamino"],
  [2, "phoenix"],
]);
const SLOT_SIZE = 264;
const CONFIG_SIZE = 256;
const MAX_PHOENIX_MARKETS = 3;
const PHOENIX_MARKET_SIZE = 68;

/** Decodes a Ballast account's data. Throws {@link BallastDecodeError} if it is not one. */
export function decodeBallastAccount(data: Uint8Array): BallastAccount {
  if (data.length !== ACCOUNT_SIZE || !startsWith(data, ACCOUNT_DISCRIMINATOR)) {
    throw new BallastDecodeError("WrongAccountType", "not a Ballast account");
  }
  const reader = new ByteReader(data);
  const version = reader.u8(8);
  if (version !== ACCOUNT_VERSION) {
    throw new BallastDecodeError(
      "UnsupportedAccountVersion",
      `Ballast account layout version ${version}; this SDK reads ${ACCOUNT_VERSION}`,
    );
  }
  return {
    version,
    bump: reader.u8(9),
    index: reader.u16(10),
    owner: reader.address(16),
    settings: readSettings(reader, 48),
    pending:
      reader.u8(86) === 0
        ? null
        : { effectiveAt: reader.i64(87), settings: readSettings(reader, 95) },
    lending: readSlot(reader, 133),
    trading: readSlot(reader, 397),
    eventCount: reader.u64(661),
    withdrawal: readWithdrawal(reader, 669),
  };
}

/** Pending if any of its fields is not zero, so a record is never lost to a zero amount. */
function readWithdrawal(reader: ByteReader, at: number): AutopilotWithdrawal | null {
  const amount = reader.u64(at);
  const slot = reader.u64(at + 8);
  const unpaidSince = reader.u64(at + 16);
  const remedy = reader.u8(at + 24);
  return amount === 0n && slot === 0n && unpaidSince === 0n && remedy === 0
    ? null
    : { amount, slot, unpaidSince: unpaidSince === 0n ? null : unpaidSince, remedy };
}

function readSlot(reader: ByteReader, at: number): VenueSlot | null {
  const kind = reader.u8(at);
  if (kind === 0) {
    return null;
  }
  const venue = VENUES.get(kind) ?? kind;
  const configVersion = reader.u8(at + 1);
  const config = at + SLOT_SIZE - CONFIG_SIZE;
  if (configVersion === 1 && venue === "kamino") {
    return { venue, configVersion, config: readKamino(reader, config) };
  }
  if (configVersion === 1 && venue === "phoenix") {
    return { venue, configVersion, config: readPhoenix(reader, config) };
  }
  return { venue, configVersion, config: reader.bytes(config, CONFIG_SIZE) };
}

function readKamino(reader: ByteReader, at: number): KaminoConfig {
  return {
    lendingMarket: reader.address(at),
    obligation: reader.address(at + 32),
    collateralReserve: reader.address(at + 64),
    debtReserve: reader.address(at + 96),
  };
}

function readPhoenix(reader: ByteReader, at: number): PhoenixConfig {
  const markets: PhoenixMarket[] = [];
  for (let i = 0; i < MAX_PHOENIX_MARKETS; i += 1) {
    const market = at + 32 + i * PHOENIX_MARKET_SIZE;
    if (reader.isZero(market, PHOENIX_MARKET_SIZE)) {
      break;
    }
    markets.push({
      orderbook: reader.address(market),
      splines: reader.address(market + 32),
      assetId: reader.u32(market + 64),
    });
  }
  return { traderAccount: reader.address(at), markets };
}
