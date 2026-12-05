/**
 * Phoenix perps (Phoenix Eternal): the exchange's shared accounts, the Ballast account's
 * trader account, and the adapter's account groups (ADR 0006, ADR 0008,
 * `programs/ballast/src/venues/phoenix/accounts.rs` and `address.rs`).
 */
import {
  type AccountMeta,
  AccountRole,
  type Address,
  address,
  getAddressEncoder,
  getBase64Decoder,
  getProgramDerivedAddress,
  type Instruction,
  isAddress,
  isSignature,
  type Signature,
} from "@solana/kit";
import { associatedTokenAddress, TOKEN_PROGRAM_ADDRESS } from "./kamino.js";

/** Eternal: the exchange. */
export const PHOENIX_ETERNAL_ADDRESS = address("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
/** Hawkeye: read-only views of a trader's margin. */
export const PHOENIX_HAWKEYE_ADDRESS = address("RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj");
/** Ember: wraps USDC one for one into Phoenix's collateral token, and back. */
export const PHOENIX_EMBER_ADDRESS = address("EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy");

/** Eternal's log authority, `["log"]`. */
export const PHOENIX_LOG_AUTHORITY = address("GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS");
/** The exchange's global configuration, `["global"]`. */
export const PHOENIX_GLOBAL_CONFIG = address("2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ");
/** Every market's parameters and mark price. */
export const PHOENIX_PERP_ASSET_MAP = address("2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC");
/** The header of the global trader index. */
export const PHOENIX_GLOBAL_TRADER_INDEX = address("HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK");
/** The header of the active trader buffer. */
export const PHOENIX_ACTIVE_TRADER_BUFFER = address("2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok");
/** Withdrawals beyond the exchange's budget wait here. */
export const PHOENIX_WITHDRAW_QUEUE = address("3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K");
/** The token account holding every trader's collateral. */
export const PHOENIX_GLOBAL_VAULT = address("csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu");
/** Phoenix's collateral token, minted by Ember one for one for USDC. */
export const PHOENIX_USDC_MINT = address("PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A");
export const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/** Ember's state, `[Eternal, "state"]` under Ember. */
export const PHOENIX_EMBER_STATE = address("6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz");
/** The USDC behind Phoenix's collateral token, `[Eternal, "vault"]` under Ember. */
export const PHOENIX_EMBER_VAULT = address("FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq");

const encoder = getAddressEncoder();

/**
 * The Ballast account's trader account: `["trader", authority, [0, 0]]` under Eternal, the
 * first cross-margin account, the only one Phoenix activates.
 */
export async function phoenixTraderAddress(authority: Address): Promise<Address> {
  const [found] = await getProgramDerivedAddress({
    programAddress: PHOENIX_ETERNAL_ADDRESS,
    seeds: ["trader", encoder.encode(authority), new Uint8Array([0, 0])],
  });
  return found;
}

/** A market's splines: `["spline", orderbook]` under Eternal. */
export async function phoenixSplinesAddress(orderbook: Address): Promise<Address> {
  const [found] = await getProgramDerivedAddress({
    programAddress: PHOENIX_ETERNAL_ADDRESS,
    seeds: ["spline", encoder.encode(orderbook)],
  });
  return found;
}

/**
 * The order books of the markets the strategies trade (`fork/accounts.toml`). The program
 * reads each book's asset itself when it pins it (`open_phoenix`).
 */
export const PHOENIX_ORDERBOOKS = {
  sol: address("71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2"),
  btc: address("AXFz1MuzMUBHi5UKJuK3FDCQ73o3rSzubGU2mPr4LLU7"),
  eth: address("9u7aqptdRFbsnnoHtjK13E5JkeM14EW5fAKTRPidVF88"),
} as const;

/** A trader account's header: what Phoenix keeps before the positions. */
const TRADER_HEADER_LENGTH = 224;
/** Where the header keeps the capability flags, a little-endian `u32`. */
const TRADER_FLAGS_AT = 96;
/** The flag of an account that may deposit collateral. */
const CAN_DEPOSIT = 1 << 4;

/**
 * Whether Phoenix lets the trader account in `data` deposit collateral. A registered account
 * cannot until Phoenix's onboarder activates it (`docs/research/phoenix.md`, 2.2 and 2.8):
 * the venue can be pinned to it, and every deposit then fails.
 */
export function phoenixTraderCanDeposit(data: Uint8Array): boolean {
  return (
    data.length >= TRADER_HEADER_LENGTH &&
    (new DataView(data.buffer, data.byteOffset).getUint32(TRADER_FLAGS_AT, true) & CAN_DEPOSIT) !==
      0
  );
}

/** Everything Ballast's Phoenix instructions name, for one Ballast account. */
export interface PhoenixAccounts {
  readonly traderAccount: Address;
  /** The Ballast account's USDC token account. */
  readonly usdcTokenAccount: Address;
  /** The Ballast account's token account of Phoenix's collateral token. */
  readonly phoenixUsdcTokenAccount: Address;
}

/** Derives the Phoenix accounts of the Ballast account at `account`. */
export async function resolvePhoenixAccounts(input: {
  readonly account: Address;
  /** The pinned trader account; derived if the venue is not opened yet. */
  readonly traderAccount?: Address;
}): Promise<PhoenixAccounts> {
  return {
    traderAccount: input.traderAccount ?? (await phoenixTraderAddress(input.account)),
    usdcTokenAccount: await associatedTokenAddress(input.account, USDC_MINT),
    phoenixUsdcTokenAccount: await associatedTokenAddress(input.account, PHOENIX_USDC_MINT),
  };
}

const ro = (a: Address): AccountMeta => ({ address: a, role: AccountRole.READONLY });
const rw = (a: Address): AccountMeta => ({ address: a, role: AccountRole.WRITABLE });

/** `Ember`: wraps the account's USDC into Phoenix's collateral token, and back. */
export function phoenixEmberGroup(p: PhoenixAccounts): AccountMeta[] {
  return [
    ro(PHOENIX_EMBER_ADDRESS),
    ro(PHOENIX_EMBER_STATE),
    ro(USDC_MINT),
    rw(PHOENIX_USDC_MINT),
    rw(p.usdcTokenAccount),
    rw(p.phoenixUsdcTokenAccount),
    rw(PHOENIX_EMBER_VAULT),
    ro(TOKEN_PROGRAM_ADDRESS),
  ];
}

/** `Deposit`: Phoenix's collateral token into the trader account. */
export function phoenixDepositGroup(p: PhoenixAccounts): AccountMeta[] {
  return [
    ro(PHOENIX_ETERNAL_ADDRESS),
    ro(PHOENIX_LOG_AUTHORITY),
    rw(PHOENIX_GLOBAL_CONFIG),
    rw(p.phoenixUsdcTokenAccount),
    rw(p.traderAccount),
    rw(PHOENIX_GLOBAL_VAULT),
    ro(TOKEN_PROGRAM_ADDRESS),
    rw(PHOENIX_GLOBAL_TRADER_INDEX),
    rw(PHOENIX_ACTIVE_TRADER_BUFFER),
  ];
}

/** `Withdraw`: Phoenix's collateral token out of the trader account, at once or queued. */
export function phoenixWithdrawGroup(p: PhoenixAccounts): AccountMeta[] {
  return [
    ro(PHOENIX_ETERNAL_ADDRESS),
    ro(PHOENIX_LOG_AUTHORITY),
    rw(PHOENIX_GLOBAL_CONFIG),
    rw(p.traderAccount),
    rw(PHOENIX_PERP_ASSET_MAP),
    rw(PHOENIX_GLOBAL_VAULT),
    rw(p.phoenixUsdcTokenAccount),
    ro(TOKEN_PROGRAM_ADDRESS),
    rw(PHOENIX_GLOBAL_TRADER_INDEX),
    rw(PHOENIX_ACTIVE_TRADER_BUFFER),
    rw(PHOENIX_WITHDRAW_QUEUE),
  ];
}

/** What an order on any market takes, before the market's own order book and splines. */
export function phoenixTradingGroup(p: PhoenixAccounts): AccountMeta[] {
  return [
    ro(PHOENIX_ETERNAL_ADDRESS),
    ro(PHOENIX_LOG_AUTHORITY),
    rw(PHOENIX_GLOBAL_CONFIG),
    rw(p.traderAccount),
    rw(PHOENIX_PERP_ASSET_MAP),
    rw(PHOENIX_GLOBAL_TRADER_INDEX),
    rw(PHOENIX_ACTIVE_TRADER_BUFFER),
  ];
}

/** `Market`: an order or a cancellation on one market. */
export function phoenixMarketGroup(
  p: PhoenixAccounts,
  market: { readonly orderbook: Address; readonly splines: Address },
): AccountMeta[] {
  return [...phoenixTradingGroup(p), rw(market.orderbook), rw(market.splines)];
}

/** `Views`: Hawkeye's margin views of the trader account. All read-only. */
export function phoenixViewsGroup(p: PhoenixAccounts): AccountMeta[] {
  return [
    ro(PHOENIX_HAWKEYE_ADDRESS),
    ro(PHOENIX_ETERNAL_ADDRESS),
    ro(PHOENIX_GLOBAL_CONFIG),
    ro(PHOENIX_GLOBAL_TRADER_INDEX),
    ro(PHOENIX_ACTIVE_TRADER_BUFFER),
    ro(PHOENIX_PERP_ASSET_MAP),
    ro(p.traderAccount),
  ];
}

/**
 * What an autopilot instruction reads of the trading venue to decide (ADR 0009): `Views`,
 * then the withdraw queue, read-only.
 */
export function phoenixDecisionGroup(p: PhoenixAccounts): AccountMeta[] {
  return [...phoenixViewsGroup(p), ro(PHOENIX_WITHDRAW_QUEUE)];
}

/**
 * `ConsumeWithdrawQueue`'s accounts for the request of the Ballast account at `account`,
 * as the fork sends them (`fork/src/phoenix/instructions.rs`): the trader's authority, which
 * is the Ballast account itself, comes read-only before where Phoenix pays.
 */
export function phoenixCrankAccounts(account: Address, p: PhoenixAccounts): AccountMeta[] {
  return [
    ro(PHOENIX_ETERNAL_ADDRESS),
    ro(PHOENIX_LOG_AUTHORITY),
    rw(PHOENIX_GLOBAL_CONFIG),
    rw(PHOENIX_PERP_ASSET_MAP),
    rw(PHOENIX_GLOBAL_VAULT),
    rw(PHOENIX_GLOBAL_TRADER_INDEX),
    rw(PHOENIX_ACTIVE_TRADER_BUFFER),
    rw(PHOENIX_WITHDRAW_QUEUE),
    ro(TOKEN_PROGRAM_ADDRESS),
    ro(account),
    rw(p.phoenixUsdcTokenAccount),
    rw(p.traderAccount),
  ];
}

/** `ConsumeWithdrawQueue`'s discriminator, from Phoenix Eternal's IDL. */
const CONSUME_WITHDRAW_QUEUE = new Uint8Array([228, 40, 211, 139, 39, 212, 116, 113]);

/**
 * Phoenix's crank for the queued withdrawal of the Ballast account at `account`: it pays
 * the request into the account's token account of Phoenix's collateral token. The crank is
 * permissionless and goes to Eternal directly, not through Ballast (ADR 0008).
 */
export function consumeWithdrawQueueInstruction(
  account: Address,
  phoenix: PhoenixAccounts,
): Instruction {
  return {
    programAddress: PHOENIX_ETERNAL_ADDRESS,
    accounts: phoenixCrankAccounts(account, phoenix),
    data: CONSUME_WITHDRAW_QUEUE,
  };
}

/** `UncrossCrank`'s discriminator in Phoenix Eternal's instruction set (`phoenix-rise-ix` 0.15). */
const UNCROSS_CRANK = new Uint8Array([196, 121, 94, 253, 139, 42, 252, 147]);

/**
 * The crossed orders one uncross crank matches unless told otherwise. On the fork's snapshot
 * the crank costs about 100,000 compute units and each order it matches about 12,000 more:
 * 455,000 for 32 on SOL, so it fits a transaction with room to spare.
 */
export const UNCROSS_MATCHES = 32n;

/**
 * Phoenix's `UncrossCrank` for one market's book (T-87; ADR 0012 and ADR 0013, "a crossed
 * book"). A fast move takes the market makers' quotes past orders resting at the old prices,
 * and the next taker's order pays to match every one of them: a reduction on a book crossed
 * deeply enough runs out of compute. The crank matches up to `matches` of them in a
 * transaction of its own. Anyone may send it: it goes to Eternal directly, not through
 * Ballast, and nothing in it signs.
 *
 * Its accounts and data are those `phoenix-rise-ix` 0.15 builds (`uncross_crank.rs`), which
 * the fork pins (`the_uncross_crank_is_what_the_keeper_and_the_cli_send`) and sends.
 */
export function uncrossCrankInstruction(
  market: { readonly orderbook: Address; readonly splines: Address },
  matches: bigint = UNCROSS_MATCHES,
): Instruction {
  const data = new Uint8Array(UNCROSS_CRANK.length + 8);
  data.set(UNCROSS_CRANK);
  new DataView(data.buffer).setBigUint64(UNCROSS_CRANK.length, matches, true);
  return {
    programAddress: PHOENIX_ETERNAL_ADDRESS,
    accounts: [
      ro(PHOENIX_ETERNAL_ADDRESS),
      ro(PHOENIX_LOG_AUTHORITY),
      rw(PHOENIX_GLOBAL_CONFIG),
      rw(PHOENIX_PERP_ASSET_MAP),
      rw(PHOENIX_GLOBAL_TRADER_INDEX),
      rw(PHOENIX_ACTIVE_TRADER_BUFFER),
      rw(market.orderbook),
      rw(market.splines),
    ],
    data,
  };
}

/** Phoenix's public API: positions and margin as Phoenix computes them, and mark prices. */
export const PHOENIX_API_URL = "https://perp-api.phoenix.trade";

/** How to reach the API: another URL or `fetch`, for tests and proxies. */
export interface PhoenixApi {
  readonly url?: string;
  readonly fetch?: typeof fetch;
}

/** A position as Phoenix reports it. */
export interface PhoenixPosition {
  readonly symbol: string;
  /** Signed size in base lots: negative for a short. */
  readonly baseLots: bigint;
  /** Average entry price, in micro-dollars. */
  readonly entryPrice: bigint;
  /**
   * Where Phoenix liquidates if nothing else moves, in micro-dollars; `null` if nowhere, and
   * always from the chain (`readPhoenix`), whose views do not say.
   */
  readonly liquidationPrice: bigint | null;
}

/** A subaccount of the trader account: 0 is cross margin, 1 to 100 isolated. */
export interface PhoenixSubaccount {
  readonly index: number;
  /** Deposited collateral, in micro-dollars. */
  readonly collateral: bigint;
  readonly positions: readonly PhoenixPosition[];
  /** Phoenix's margin view, in micro-dollars; `null` if Phoenix could not compute it. */
  readonly margin: {
    readonly effectiveCollateral: bigint;
    readonly maintenance: bigint;
    readonly riskTier: string;
  } | null;
}

/** A wallet's trader account; no subaccounts if it has none. */
export interface PhoenixTrader {
  readonly slot: bigint;
  readonly subaccounts: readonly PhoenixSubaccount[];
}

/** A market's size unit and mark price. */
export interface PhoenixMarketInfo {
  readonly symbol: string;
  /** A base lot is 10^-baseLotsDecimals of a token. */
  readonly baseLotsDecimals: number;
  /** Mark price, in micro-dollars. */
  readonly markPrice: bigint;
}

/** The trader account of `authority` (PDA index 0) with Phoenix's margin view. */
export async function fetchPhoenixTrader(
  authority: Address,
  api: PhoenixApi = {},
): Promise<PhoenixTrader> {
  const body = (await get(api, `/v1/trader/state/${authority}`)) as TraderStateResponse;
  return {
    slot: BigInt(body.slot),
    subaccounts: body.snapshot.subaccounts.map((sub) => {
      const margin = sub.margin;
      return {
        index: sub.subaccountIndex,
        collateral: BigInt(sub.collateral),
        positions: sub.positions.map((p) => {
          const liquidation = margin?.positions?.[p.symbol]?.liquidationPrice;
          return {
            symbol: p.symbol,
            baseLots: BigInt(p.basePositionLots),
            entryPrice: decimalToMicros(p.entryPriceUsd),
            liquidationPrice:
              liquidation === undefined || liquidation.value < 0 ? null : micros(liquidation),
          };
        }),
        margin:
          margin === undefined || margin === null
            ? null
            : {
                effectiveCollateral: micros(margin.effectiveCollateral),
                maintenance: micros(margin.maintenanceMargin),
                riskTier: margin.riskTier,
              },
      };
    }),
  };
}

/** Every market's size unit and mark price, by symbol. */
export async function fetchPhoenixMarkets(
  api: PhoenixApi = {},
): Promise<ReadonlyMap<string, PhoenixMarketInfo>> {
  const [exchange, stats] = (await Promise.all([
    get(api, "/v1/view/exchange"),
    get(api, "/v1/markets/stats/latest"),
  ])) as [ExchangeResponse, StatsResponse];
  const prices = new Map(stats.markets.map((m) => [m.symbol, m.mark_price]));
  const markets = new Map<string, PhoenixMarketInfo>();
  for (const market of exchange.markets) {
    const price = prices.get(market.symbol);
    if (price !== undefined && Number.isFinite(price) && price > 0) {
      markets.set(market.symbol, {
        symbol: market.symbol,
        baseLotsDecimals: market.baseLotsDecimals,
        markPrice: decimalToMicros(String(price)),
      });
    }
  }
  return markets;
}

/** Phoenix's answer to a registration is not what a wallet may be asked to sign. */
export class PhoenixRegistrationError extends Error {
  override readonly name = "PhoenixRegistrationError";
}

/** What registers and activates a trader account, as Phoenix's API built it. */
export interface PhoenixRegistration {
  /**
   * Phoenix's instructions, for a transaction of their own with nothing added (a bare
   * `TransactionPlan`): the API checks the transaction before it co-signs.
   */
  readonly instructions: readonly Instruction[];
  /** Phoenix's key, which signs the transaction at the API. */
  readonly onboarder: Address;
}

/** The most accounts and bytes of data one instruction of a registration may have. */
const REGISTRATION_LIMIT = { instructions: 2, accounts: 16, data: 64 };

/**
 * The instructions that register the trader account of `authority` (a Ballast account) and
 * activate it, from Phoenix's API (`POST /v1/exchange/build-register-ixs`). `payer` pays the
 * account's rent and the fee, and is the only one who signs here.
 *
 * The API's answer is checked before anyone is asked to sign it: every instruction is
 * Eternal's, nobody signs but `payer` and Phoenix's onboarder, and the trader account is the
 * one this SDK derives. An answer that fails a check throws {@link PhoenixRegistrationError}.
 */
export async function buildPhoenixRegistration(
  input: { readonly authority: Address; readonly payer: Address },
  api: PhoenixApi = {},
): Promise<PhoenixRegistration> {
  const { authority, payer } = input;
  const body = (await post(api, "/v1/exchange/build-register-ixs", {
    traderAuthority: authority,
    txFeePayer: payer,
  })) as Partial<RegisterResponse> | null;
  const refuse = (why: string): never => {
    throw new PhoenixRegistrationError(`Phoenix's registration ${why}`);
  };
  const onboarder = body?.traderOnboarder;
  if (typeof onboarder !== "string" || !isAddress(onboarder)) {
    return refuse("names no onboarder");
  }
  if (onboarder === payer || onboarder === authority) {
    return refuse("names the owner's own address as its onboarder");
  }
  if (body?.traderPda !== (await phoenixTraderAddress(authority))) {
    return refuse("is for another trader account");
  }
  const given = body.instructions;
  if (
    !Array.isArray(given) ||
    given.length === 0 ||
    given.length > REGISTRATION_LIMIT.instructions
  ) {
    return refuse("is not one or two instructions");
  }
  const instructions = given.map((one: Partial<RegisterInstruction> | null): Instruction => {
    if (one?.programId !== PHOENIX_ETERNAL_ADDRESS) {
      return refuse("calls a program that is not Phoenix's");
    }
    const { keys, data } = one;
    if (
      !Array.isArray(keys) ||
      keys.length > REGISTRATION_LIMIT.accounts ||
      !Array.isArray(data) ||
      data.length > REGISTRATION_LIMIT.data ||
      !data.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ) {
      return refuse("is not an instruction");
    }
    return {
      programAddress: PHOENIX_ETERNAL_ADDRESS,
      accounts: keys.map((key: Partial<RegisterKey> | null): AccountMeta => {
        const at = key?.pubkey;
        if (
          typeof at !== "string" ||
          !isAddress(at) ||
          typeof key?.isSigner !== "boolean" ||
          typeof key.isWritable !== "boolean"
        ) {
          return refuse("names an account that is not one");
        }
        if (key.isSigner && at !== payer && at !== onboarder) {
          return refuse("asks for a signature that is not the payer's or Phoenix's");
        }
        return {
          address: at,
          role: key.isSigner
            ? key.isWritable
              ? AccountRole.WRITABLE_SIGNER
              : AccountRole.READONLY_SIGNER
            : key.isWritable
              ? AccountRole.WRITABLE
              : AccountRole.READONLY,
        };
      }),
      data: Uint8Array.from(data),
    };
  });
  return { instructions, onboarder };
}

/**
 * Hands the registration's transaction, signed by `payer`, to Phoenix's API
 * (`POST /v1/exchange/send-register-ixs`): Phoenix checks it, signs as onboarder and sends
 * it. Returns its signature, to wait for like any other.
 */
export async function sendPhoenixRegistration(
  input: { readonly transaction: Uint8Array; readonly authority: Address; readonly payer: Address },
  api: PhoenixApi = {},
): Promise<Signature> {
  const body = (await post(api, "/v1/exchange/send-register-ixs", {
    transaction: getBase64Decoder().decode(input.transaction),
    traderAuthority: input.authority,
    txFeePayer: input.payer,
  })) as { readonly signature?: unknown } | null;
  const signature = body?.signature;
  if (typeof signature !== "string" || !isSignature(signature)) {
    throw new PhoenixRegistrationError("Phoenix answered the registration without a signature");
  }
  return signature;
}

async function post(api: PhoenixApi, path: string, body: unknown): Promise<unknown> {
  const response = await (api.fetch ?? fetch)(`${api.url ?? PHOENIX_API_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Phoenix API ${path}: HTTP ${response.status}`);
  }
  return response.json();
}

async function get(api: PhoenixApi, path: string): Promise<unknown> {
  const response = await (api.fetch ?? fetch)(`${api.url ?? PHOENIX_API_URL}${path}`);
  if (!response.ok) {
    throw new Error(`Phoenix API ${path}: HTTP ${response.status}`);
  }
  return response.json();
}

/** A decimal string such as `"89.66"` in millionths, truncated past six places. */
export function decimalToMicros(decimal: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(decimal);
  if (match === null) {
    throw new TypeError(`not a decimal: ${decimal}`);
  }
  const [, sign, whole, fraction = ""] = match;
  const value = BigInt(whole ?? "0") * 1_000_000n + BigInt(fraction.slice(0, 6).padEnd(6, "0"));
  return sign === "-" ? -value : value;
}

interface Amount {
  readonly value: number;
  readonly decimals: number;
}

/** An API amount in millionths. */
function micros(amount: Amount): bigint {
  const value = BigInt(amount.value);
  return amount.decimals <= 6
    ? value * 10n ** BigInt(6 - amount.decimals)
    : value / 10n ** BigInt(amount.decimals - 6);
}

interface TraderStateResponse {
  readonly slot: number;
  readonly snapshot: {
    readonly subaccounts: readonly {
      readonly subaccountIndex: number;
      readonly collateral: string;
      readonly positions: readonly {
        readonly symbol: string;
        readonly basePositionLots: string;
        readonly entryPriceUsd: string;
      }[];
      readonly margin?: {
        readonly effectiveCollateral: Amount;
        readonly maintenanceMargin: Amount;
        readonly riskTier: string;
        readonly positions?: Readonly<Record<string, { readonly liquidationPrice: Amount }>>;
      } | null;
    }[];
  };
}

interface RegisterKey {
  readonly pubkey: string;
  readonly isSigner: boolean;
  readonly isWritable: boolean;
}

interface RegisterInstruction {
  readonly programId: string;
  readonly keys: readonly (Partial<RegisterKey> | null)[];
  readonly data: readonly number[];
}

interface RegisterResponse {
  readonly instructions: readonly (Partial<RegisterInstruction> | null)[];
  readonly traderPda: string;
  readonly traderOnboarder: string;
}

interface ExchangeResponse {
  readonly markets: readonly { readonly symbol: string; readonly baseLotsDecimals: number }[];
}

interface StatsResponse {
  readonly markets: readonly { readonly symbol: string; readonly mark_price: number }[];
}
