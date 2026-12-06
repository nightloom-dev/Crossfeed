/**
 * Kamino Lend (klend): reading reserves and obligations, deriving the accounts Ballast's
 * Kamino instructions take, and laying them out in the adapter's groups (ADR 0006, ADR 0008,
 * `programs/ballast/src/venues/kamino/accounts.rs`).
 *
 * Offsets are klend's Pod layouts (`klend-interface` at the commit the program is checked
 * against), after the 8-byte discriminator, as `docs/research/kamino-jupiter.md` section 6
 * lists them. Nothing here is a number of Kamino's risk model: LTVs, thresholds and prices
 * are read from the accounts.
 */
import type { LendingHealth } from "@ballast/math";
import {
  type AccountMeta,
  AccountRole,
  type Address,
  address,
  type Base58EncodedBytes,
  type GetProgramAccountsApi,
  getAddressEncoder,
  getBase64Encoder,
  getProgramDerivedAddress,
  type Rpc,
} from "@solana/kit";
import type { KaminoConfig } from "../account.js";
import { ByteReader, SYSTEM_PROGRAM_ADDRESS, startsWith } from "../core.js";

export const KLEND_PROGRAM_ADDRESS = address("KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD");
export const KAMINO_FARMS_PROGRAM_ADDRESS = address("FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr");
export const TOKEN_PROGRAM_ADDRESS = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ADDRESS = address(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);
export const SYSVAR_INSTRUCTIONS_ADDRESS = address("Sysvar1nstructions1111111111111111111111111");
export const SYSVAR_RENT_ADDRESS = address("SysvarRent111111111111111111111111111111111");

/** The JLP market, the only one the Kamino venue opens on (ADR 0008). */
export const JLP_MARKET_ADDRESS = address("DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek");
/** JLP's mint; a JLP is a million base units. */
export const JLP_MINT = address("27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4");
/** The JLP market's JLP reserve: the collateral. */
export const JLP_RESERVE_ADDRESS = address("DdTmCCjv7zHRD1hJv3E8bpnSEQBzdKkzB1j9ApXX5QoP");
/** The JLP market's USDC reserve: the debt. */
export const USDC_RESERVE_ADDRESS = address("Ga4rZytCpq1unD4DbEJ5bkHeUz9g3oh9AAFEi6vSauXp");

/** `sha256("account:Reserve")[..8]`. */
export const RESERVE_DISCRIMINATOR = new Uint8Array([
  0x2b, 0xf2, 0xcc, 0xca, 0x1a, 0xf7, 0x3b, 0x7f,
]);
/** `sha256("account:Obligation")[..8]`. */
export const OBLIGATION_DISCRIMINATOR = new Uint8Array([
  0xa8, 0xce, 0x8d, 0x6a, 0x58, 0x4c, 0xac, 0xa7,
]);
/** `sha256("account:LendingMarket")[..8]`. */
export const LENDING_MARKET_DISCRIMINATOR = new Uint8Array([
  0xf6, 0x72, 0x32, 0x62, 0x48, 0x9d, 0x1c, 0x78,
]);
const RESERVE_SIZE = 8 + 8616;
const OBLIGATION_SIZE = 8 + 3336;
const NO_KEY = address("11111111111111111111111111111111");

/** When klend last refreshed a reserve or an obligation. */
export interface KaminoLastUpdate {
  readonly slot: bigint;
  /** Whether an operation marked the values stale since. */
  readonly stale: boolean;
  /** klend's price checks that passed, as bits; all of them is 63. */
  readonly priceStatus: number;
}

/** What Ballast reads from a klend reserve. */
export interface KaminoReserve {
  readonly lastUpdate: KaminoLastUpdate;
  readonly lendingMarket: Address;
  /** The reserve's collateral farm, or `null`. */
  readonly farmCollateral: Address | null;
  /** The reserve's debt farm, or `null`. */
  readonly farmDebt: Address | null;
  readonly liquidityMint: Address;
  readonly liquiditySupplyVault: Address;
  readonly liquidityFeeVault: Address;
  readonly liquidityTokenProgram: Address;
  /** Liquidity the reserve can lend now, in base units. */
  readonly availableAmount: bigint;
  /** Price of one whole liquidity token in dollars, U68F60 (`market_price_sf`). */
  readonly marketPriceSf: bigint;
  readonly mintDecimals: number;
  /**
   * All the reserve's liquidity times 2^60: available plus borrowed, less the fees klend
   * keeps. Collateral tokens redeem for a share of it.
   */
  readonly totalSupplySf: bigint;
  /** Interest accrued on one unit borrowed at the start, times 2^60 (`BigFractionBytes`). */
  readonly cumulativeBorrowRateBsf: bigint;
  readonly collateralMint: Address;
  /** Collateral tokens in circulation, which value deposits in liquidity. */
  readonly collateralMintTotalSupply: bigint;
  readonly collateralSupplyVault: Address;
  /** Maximum loan-to-value for new borrows, in percent. */
  readonly loanToValuePct: number;
  /** Loan-to-value at which liquidation starts, in percent. */
  readonly liquidationThresholdPct: number;
  readonly borrowFactorPct: bigint;
  /** Pyth, Switchboard price, Switchboard TWAP and Scope prices, in klend's order; `null` if unused. */
  readonly oracles: readonly [Address | null, Address | null, Address | null, Address | null];
}

/** Decodes a klend reserve. Throws if `data` is not one. */
export function decodeKaminoReserve(data: Uint8Array): KaminoReserve {
  if (data.length < RESERVE_SIZE || !startsWith(data, RESERVE_DISCRIMINATOR)) {
    throw new TypeError("not a klend reserve");
  }
  const r = new ByteReader(data);
  const key = (at: number): Address | null => (r.isZero(at, 32) ? null : r.address(at));
  return {
    lastUpdate: lastUpdate(r, 16),
    lendingMarket: r.address(32),
    farmCollateral: key(64),
    farmDebt: key(96),
    liquidityMint: r.address(128),
    liquiditySupplyVault: r.address(160),
    liquidityFeeVault: r.address(192),
    availableAmount: r.u64(224),
    marketPriceSf: u128(r, 248),
    mintDecimals: Number(r.u64(272)),
    totalSupplySf: (r.u64(224) << 60n) + u128(r, 232) - u128(r, 344) - u128(r, 360) - u128(r, 376),
    cumulativeBorrowRateBsf: u256(r, 296),
    liquidityTokenProgram: r.address(408),
    collateralMint: r.address(2560),
    collateralMintTotalSupply: r.u64(2592),
    collateralSupplyVault: r.address(2600),
    loanToValuePct: r.u8(4872),
    liquidationThresholdPct: r.u8(4873),
    borrowFactorPct: r.u64(5008),
    // token_info at 5032: scope price feed at 5112, Switchboard price and TWAP at 5160 and
    // 5192, Pyth at 5224.
    oracles: [key(5224), key(5160), key(5192), key(5112)],
  };
}

/** A klend obligation: its positions and the values klend computed at its last refresh. */
export interface KaminoObligation {
  readonly tag: bigint;
  readonly lastUpdate: KaminoLastUpdate;
  readonly lendingMarket: Address;
  readonly owner: Address;
  /** Deposits: reserve and collateral-token amount. */
  readonly deposits: readonly { readonly reserve: Address; readonly amount: bigint }[];
  /** Borrows: reserve and amount owed, in liquidity base units times 2^60. */
  readonly borrows: readonly {
    readonly reserve: Address;
    readonly amountSf: bigint;
    /** The reserve's cumulative borrow rate when klend last refreshed the obligation. */
    readonly cumulativeBorrowRateBsf: bigint;
  }[];
  /** klend's values, dollars times 2^60. */
  readonly depositedValueSf: bigint;
  readonly borrowFactorAdjustedDebtValueSf: bigint;
  readonly allowedBorrowValueSf: bigint;
  readonly unhealthyBorrowValueSf: bigint;
}

/** Decodes a klend obligation. Throws if `data` is not one. */
export function decodeKaminoObligation(data: Uint8Array): KaminoObligation {
  if (data.length < OBLIGATION_SIZE || !startsWith(data, OBLIGATION_DISCRIMINATOR)) {
    throw new TypeError("not a klend obligation");
  }
  const r = new ByteReader(data);
  const deposits = [];
  for (let i = 0; i < 8; i += 1) {
    const at = 96 + i * 136;
    if (!r.isZero(at, 32)) {
      deposits.push({ reserve: r.address(at), amount: r.u64(at + 32) });
    }
  }
  const borrows = [];
  for (let i = 0; i < 5; i += 1) {
    const at = 1208 + i * 200;
    if (!r.isZero(at, 32)) {
      borrows.push({
        reserve: r.address(at),
        amountSf: u128(r, at + 88),
        cumulativeBorrowRateBsf: u256(r, at + 32),
      });
    }
  }
  return {
    tag: r.u64(8),
    lastUpdate: lastUpdate(r, 16),
    lendingMarket: r.address(32),
    owner: r.address(64),
    deposits,
    borrows,
    depositedValueSf: u128(r, 1192),
    borrowFactorAdjustedDebtValueSf: u128(r, 2208),
    allowedBorrowValueSf: u128(r, 2240),
    unhealthyBorrowValueSf: u128(r, 2256),
  };
}

/**
 * The obligation's health in micro-dollars, as the program computes it: collateral, the
 * borrow limit and the liquidation limit rounded down, the debt up. The values are as of the
 * obligation's last refresh; a preview refreshes in a simulation first.
 */
export function kaminoLendingHealth(obligation: KaminoObligation): LendingHealth {
  return {
    collateral: sfToMicroUsd(obligation.depositedValueSf, "down"),
    debt: sfToMicroUsd(obligation.borrowFactorAdjustedDebtValueSf, "up"),
    allowedDebt: sfToMicroUsd(obligation.allowedBorrowValueSf, "down"),
    liquidationDebt: sfToMicroUsd(obligation.unhealthyBorrowValueSf, "down"),
  };
}

/** `sf`, dollars times 2^60, in micro-dollars rounded as asked (the program's `usd`). */
export function sfToMicroUsd(sf: bigint, rounding: "down" | "up"): bigint {
  const scaled = sf * 1_000_000n;
  const micros =
    (scaled >> 60n) + (rounding === "up" && (scaled & ((1n << 60n) - 1n)) !== 0n ? 1n : 0n);
  if (micros > 0x7fff_ffff_ffff_ffffn) {
    throw new RangeError(`${sf} sf does not fit 64-bit micro-dollars`);
  }
  return micros;
}

/** The liquidity, in base units, that `collateral` collateral tokens redeem for now, rounded down. */
export function kaminoRedeemable(reserve: KaminoReserve, collateral: bigint): bigint {
  if (reserve.collateralMintTotalSupply === 0n) {
    return collateral;
  }
  return (collateral * reserve.totalSupplySf) / (reserve.collateralMintTotalSupply << 60n);
}

/**
 * What a borrow owes now, in base units, rounded up: the amount at the obligation's last
 * refresh grown by the interest the reserve has accrued since.
 */
export function kaminoOwed(
  borrow: KaminoObligation["borrows"][number],
  reserve: KaminoReserve,
): bigint {
  const numerator = borrow.amountSf * reserve.cumulativeBorrowRateBsf;
  const denominator = borrow.cumulativeBorrowRateBsf << 60n;
  return denominator === 0n ? 0n : (numerator + denominator - 1n) / denominator;
}

/** `amount` base units of the reserve's token in micro-dollars at its price, rounded as asked. */
export function kaminoValue(
  reserve: KaminoReserve,
  amount: bigint,
  rounding: "down" | "up",
): bigint {
  return sfToMicroUsd(
    (amount * reserve.marketPriceSf) / 10n ** BigInt(reserve.mintDecimals),
    rounding,
  );
}

/** `owner`'s obligations in `market`, found by klend's owner and market fields. */
export async function findKaminoObligations(
  rpc: Rpc<GetProgramAccountsApi>,
  owner: Address,
  market: Address = JLP_MARKET_ADDRESS,
): Promise<{ readonly address: Address; readonly obligation: KaminoObligation }[]> {
  const found = await rpc
    .getProgramAccounts(KLEND_PROGRAM_ADDRESS, {
      encoding: "base64",
      filters: [
        { dataSize: BigInt(OBLIGATION_SIZE) },
        {
          memcmp: {
            offset: 32n,
            bytes: market as string as Base58EncodedBytes,
            encoding: "base58",
          },
        },
        {
          memcmp: { offset: 64n, bytes: owner as string as Base58EncodedBytes, encoding: "base58" },
        },
      ],
    })
    .send();
  return found.map(({ pubkey, account }) => ({
    address: pubkey,
    obligation: decodeKaminoObligation(getBase64Encoder().encode(account.data[0]) as Uint8Array),
  }));
}

function lastUpdate(r: ByteReader, at: number): KaminoLastUpdate {
  return { slot: r.u64(at), stale: r.u8(at + 8) !== 0, priceStatus: r.u8(at + 9) };
}

function u256(r: ByteReader, at: number): bigint {
  return u128(r, at) | (u128(r, at + 16) << 128n);
}

function u128(r: ByteReader, at: number): bigint {
  return r.u64(at) | (r.u64(at + 8) << 64n);
}

const encoder = getAddressEncoder();

type Seeds = Parameters<typeof getProgramDerivedAddress>[0]["seeds"];

async function pda(program: Address, seeds: Seeds): Promise<Address> {
  const [found] = await getProgramDerivedAddress({ programAddress: program, seeds });
  return found;
}

/** The lending market's authority, which klend derives and signs with. */
export function kaminoMarketAuthority(market: Address): Promise<Address> {
  return pda(KLEND_PROGRAM_ADDRESS, ["lma", encoder.encode(market)]);
}

/** `owner`'s default obligation in `market` (tag 0, id 0): the one the venue pins. */
export function kaminoObligationAddress(owner: Address, market: Address): Promise<Address> {
  const none = encoder.encode(NO_KEY);
  return pda(KLEND_PROGRAM_ADDRESS, [
    new Uint8Array([0]),
    new Uint8Array([0]),
    encoder.encode(owner),
    encoder.encode(market),
    none,
    none,
  ]);
}

/** `owner`'s user metadata, which klend creates with the first obligation. */
export function kaminoUserMetadataAddress(owner: Address): Promise<Address> {
  return pda(KLEND_PROGRAM_ADDRESS, ["user_meta", encoder.encode(owner)]);
}

/** The obligation's account in a farm (Kamino Farms' user state). */
export function kaminoFarmUserStateAddress(farm: Address, obligation: Address): Promise<Address> {
  return pda(KAMINO_FARMS_PROGRAM_ADDRESS, [
    "user",
    encoder.encode(farm),
    encoder.encode(obligation),
  ]);
}

/** `owner`'s associated token account of `mint` (SPL Token). */
export function associatedTokenAddress(owner: Address, mint: Address): Promise<Address> {
  return pda(ASSOCIATED_TOKEN_PROGRAM_ADDRESS, [
    encoder.encode(owner),
    encoder.encode(TOKEN_PROGRAM_ADDRESS),
    encoder.encode(mint),
  ]);
}

/** One reserve as the groups take it. */
export interface KaminoReserveAccounts {
  readonly address: Address;
  readonly reserve: KaminoReserve;
  /** The farm of this reserve's side (collateral or debt), or `null`. */
  readonly farm: Address | null;
  /** The obligation's account in that farm, or `null` without a farm. */
  readonly farmUserState: Address | null;
  /** The Ballast account's token account of the reserve's liquidity mint. */
  readonly tokenAccount: Address;
}

/** Everything Ballast's Kamino instructions name, for one Ballast account. */
export interface KaminoAccounts {
  readonly market: Address;
  readonly marketAuthority: Address;
  readonly obligation: Address;
  readonly userMetadata: Address;
  readonly collateral: KaminoReserveAccounts;
  readonly debt: KaminoReserveAccounts;
}

/**
 * Derives the Kamino accounts of the Ballast account at `account`, from its pinned
 * configuration (or, before the venue is opened, the JLP market's) and the two reserves.
 */
export async function resolveKaminoAccounts(input: {
  readonly account: Address;
  readonly config?: KaminoConfig;
  readonly collateralReserve: KaminoReserve;
  readonly debtReserve: KaminoReserve;
}): Promise<KaminoAccounts> {
  const market = input.config?.lendingMarket ?? JLP_MARKET_ADDRESS;
  const obligation =
    input.config?.obligation ?? (await kaminoObligationAddress(input.account, market));
  const side = async (
    reserveAddress: Address,
    reserve: KaminoReserve,
    farm: Address | null,
  ): Promise<KaminoReserveAccounts> => ({
    address: reserveAddress,
    reserve,
    farm,
    farmUserState: farm === null ? null : await kaminoFarmUserStateAddress(farm, obligation),
    tokenAccount: await associatedTokenAddress(input.account, reserve.liquidityMint),
  });
  return {
    market,
    marketAuthority: await kaminoMarketAuthority(market),
    obligation,
    userMetadata: await kaminoUserMetadataAddress(input.account),
    collateral: await side(
      input.config?.collateralReserve ?? JLP_RESERVE_ADDRESS,
      input.collateralReserve,
      input.collateralReserve.farmCollateral,
    ),
    debt: await side(
      input.config?.debtReserve ?? USDC_RESERVE_ADDRESS,
      input.debtReserve,
      input.debtReserve.farmDebt,
    ),
  };
}

const ro = (a: Address): AccountMeta => ({ address: a, role: AccountRole.READONLY });
const rw = (a: Address): AccountMeta => ({ address: a, role: AccountRole.WRITABLE });
/** A farm account, or the klend program in its place when the reserve has no farm. */
const farm = (a: Address | null): AccountMeta => (a === null ? ro(KLEND_PROGRAM_ADDRESS) : rw(a));

/** `Programs`: klend, SPL Token, Kamino Farms, the instructions sysvar. */
export function kaminoProgramsGroup(): AccountMeta[] {
  return [
    ro(KLEND_PROGRAM_ADDRESS),
    ro(TOKEN_PROGRAM_ADDRESS),
    ro(KAMINO_FARMS_PROGRAM_ADDRESS),
    ro(SYSVAR_INSTRUCTIONS_ADDRESS),
  ];
}

/** `Refresh`: the market, the obligation, each reserve with its four oracles. */
export function kaminoRefreshGroup(k: KaminoAccounts): AccountMeta[] {
  const oracles = (side: KaminoReserveAccounts) =>
    side.reserve.oracles.map((oracle) => ro(oracle ?? KLEND_PROGRAM_ADDRESS));
  return [
    ro(k.market),
    rw(k.obligation),
    rw(k.collateral.address),
    ...oracles(k.collateral),
    rw(k.debt.address),
    ...oracles(k.debt),
  ];
}

/** `Collateral`: a deposit to the collateral reserve or a withdrawal from it. */
export function kaminoCollateralGroup(k: KaminoAccounts): AccountMeta[] {
  const { reserve } = k.collateral;
  return [
    ro(k.marketAuthority),
    ro(reserve.liquidityMint),
    rw(reserve.liquiditySupplyVault),
    rw(reserve.collateralMint),
    rw(reserve.collateralSupplyVault),
    rw(k.collateral.tokenAccount),
    farm(k.collateral.farmUserState),
    farm(k.collateral.farm),
  ];
}

/** `Debt`: a borrow from the debt reserve or a repayment to it. */
export function kaminoDebtGroup(k: KaminoAccounts): AccountMeta[] {
  const { reserve } = k.debt;
  return [
    ro(k.marketAuthority),
    ro(reserve.liquidityMint),
    rw(reserve.liquiditySupplyVault),
    rw(reserve.liquidityFeeVault),
    rw(k.debt.tokenAccount),
    farm(k.debt.farmUserState),
    farm(k.debt.farm),
  ];
}

/** `Open`: the accounts klend and Kamino Farms create when the venue is opened. */
export function kaminoOpenGroup(k: KaminoAccounts): AccountMeta[] {
  return [
    ro(k.market),
    ro(k.marketAuthority),
    rw(k.collateral.address),
    farm(k.collateral.farm),
    farm(k.collateral.farmUserState),
    rw(k.debt.address),
    farm(k.debt.farm),
    farm(k.debt.farmUserState),
    rw(k.obligation),
    rw(k.userMetadata),
    ro(SYSVAR_RENT_ADDRESS),
    ro(SYSTEM_PROGRAM_ADDRESS),
  ];
}
