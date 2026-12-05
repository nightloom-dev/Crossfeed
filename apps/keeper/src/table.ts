/**
 * The shared lookup table (ADR 0012, "Transactions"). A remedy names up to 42 accounts, more
 * than a transaction holds by address, so the keeper sends it with one table of the
 * addresses every account's remedies share. The operator creates it once (`keeper table`),
 * fills it, and freezes it, so no one can change or close it.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  EVENT_AUTHORITY_ADDRESS,
  KAMINO_FARMS_PROGRAM_ADDRESS,
  type KaminoReserve,
  KLEND_PROGRAM_ADDRESS,
  kaminoMarketAuthority,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_EMBER_ADDRESS,
  PHOENIX_EMBER_STATE,
  PHOENIX_EMBER_VAULT,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_GLOBAL_VAULT,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  PHOENIX_USDC_MINT,
  PHOENIX_WITHDRAW_QUEUE,
  phoenixSplinesAddress,
  SYSTEM_PROGRAM_ADDRESS,
  SYSVAR_INSTRUCTIONS_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  USDC_MINT,
} from "@ballast/sdk";
import {
  AccountRole,
  type Address,
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Instruction,
} from "@solana/kit";

export const ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS = address(
  "AddressLookupTab1e1111111111111111111111111",
);

/** The most addresses a table holds. */
export const MAX_TABLE_ADDRESSES = 256;
/** Addresses one extension adds: 20 × 32 bytes keep the transaction well within its size. */
export const EXTEND_BATCH = 20;

/** A reserve the table names, by its address. */
export interface TableReserve {
  readonly address: Address;
  readonly reserve: KaminoReserve;
}

/**
 * Every address the accounts' remedies share, each once, in a fixed order: the programs
 * and sysvars, the event authority; klend's market, its authority, and each reserve with its
 * mints, vaults, farms and oracles; Phoenix's global accounts and the mints; each market's
 * order book and splines.
 */
export async function sharedAddresses(input: {
  readonly market: Address;
  readonly reserves: readonly TableReserve[];
  readonly markets: readonly Address[];
}): Promise<Address[]> {
  const reserves = input.reserves.flatMap(({ address: at, reserve }) => [
    at,
    reserve.liquidityMint,
    reserve.liquiditySupplyVault,
    reserve.liquidityFeeVault,
    reserve.collateralMint,
    reserve.collateralSupplyVault,
    ...[reserve.farmCollateral, reserve.farmDebt, ...reserve.oracles].filter(
      (found): found is Address => found !== null,
    ),
  ]);
  const markets = await Promise.all(
    input.markets.map(async (orderbook) => [orderbook, await phoenixSplinesAddress(orderbook)]),
  );
  const all = [
    TOKEN_PROGRAM_ADDRESS,
    ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    SYSTEM_PROGRAM_ADDRESS,
    SYSVAR_INSTRUCTIONS_ADDRESS,
    EVENT_AUTHORITY_ADDRESS,
    KLEND_PROGRAM_ADDRESS,
    KAMINO_FARMS_PROGRAM_ADDRESS,
    input.market,
    await kaminoMarketAuthority(input.market),
    ...reserves,
    PHOENIX_ETERNAL_ADDRESS,
    PHOENIX_HAWKEYE_ADDRESS,
    PHOENIX_EMBER_ADDRESS,
    PHOENIX_LOG_AUTHORITY,
    PHOENIX_GLOBAL_CONFIG,
    PHOENIX_PERP_ASSET_MAP,
    PHOENIX_GLOBAL_TRADER_INDEX,
    PHOENIX_ACTIVE_TRADER_BUFFER,
    PHOENIX_WITHDRAW_QUEUE,
    PHOENIX_GLOBAL_VAULT,
    PHOENIX_EMBER_STATE,
    PHOENIX_EMBER_VAULT,
    PHOENIX_USDC_MINT,
    USDC_MINT,
    ...markets.flat(),
  ];
  const unique = [...new Set(all)];
  if (unique.length > MAX_TABLE_ADDRESSES) {
    throw new RangeError(`${unique.length} addresses: more than a table holds`);
  }
  return unique;
}

/** The table `authority` creates at `recentSlot`: `[authority, recentSlot]` under the program. */
export async function lookupTableAddress(
  authority: Address,
  recentSlot: bigint,
): Promise<{ readonly address: Address; readonly bump: number }> {
  const slot = new Uint8Array(8);
  new DataView(slot.buffer).setBigUint64(0, recentSlot, true);
  const [found, bump] = await getProgramDerivedAddress({
    programAddress: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
    seeds: [getAddressEncoder().encode(authority), slot],
  });
  return { address: found, bump };
}

const ro = (at: Address) => ({ address: at, role: AccountRole.READONLY });
const rw = (at: Address) => ({ address: at, role: AccountRole.WRITABLE });
/** The table's authority signs; it changes nothing of its own. */
const authority = (at: Address) => ({ address: at, role: AccountRole.READONLY_SIGNER });
/** The payer signs, and pays the table's rent. */
const payer = (at: Address) => ({ address: at, role: AccountRole.WRITABLE_SIGNER });

/** The program's instructions are bincode: a `u32` variant, then its fields. */
function variant(index: number, length: number): { data: Uint8Array; view: DataView } {
  const data = new Uint8Array(4 + length);
  const view = new DataView(data.buffer);
  view.setUint32(0, index, true);
  return { data, view };
}

/**
 * `CreateLookupTable`: the table at {@link lookupTableAddress}, owned by `authority`, which
 * also pays for it.
 */
export function createLookupTableInstruction(input: {
  readonly table: Address;
  readonly authority: Address;
  readonly recentSlot: bigint;
  readonly bump: number;
}): Instruction {
  const { data, view } = variant(0, 9);
  view.setBigUint64(4, input.recentSlot, true);
  view.setUint8(12, input.bump);
  return {
    programAddress: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
    accounts: [
      rw(input.table),
      authority(input.authority),
      payer(input.authority),
      ro(SYSTEM_PROGRAM_ADDRESS),
    ],
    data,
  };
}

/** `ExtendLookupTable`: `addresses` appended; the authority pays for the room. */
export function extendLookupTableInstruction(input: {
  readonly table: Address;
  readonly authority: Address;
  readonly addresses: readonly Address[];
}): Instruction {
  const { data, view } = variant(2, 8 + 32 * input.addresses.length);
  view.setBigUint64(4, BigInt(input.addresses.length), true);
  const encoder = getAddressEncoder();
  input.addresses.forEach((at, i) => {
    data.set(encoder.encode(at), 12 + 32 * i);
  });
  return {
    programAddress: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
    accounts: [
      rw(input.table),
      authority(input.authority),
      payer(input.authority),
      ro(SYSTEM_PROGRAM_ADDRESS),
    ],
    data,
  };
}

/** `FreezeLookupTable`: no one can extend, deactivate or close the table after it. */
export function freezeLookupTableInstruction(input: {
  readonly table: Address;
  readonly authority: Address;
}): Instruction {
  return {
    programAddress: ADDRESS_LOOKUP_TABLE_PROGRAM_ADDRESS,
    accounts: [rw(input.table), authority(input.authority)],
    data: variant(1, 0).data,
  };
}

/**
 * The transactions that make the table, in order: create it with the first batch of
 * addresses, then add the rest; and the one that freezes it, once they all landed.
 */
export function tableTransactions(input: {
  readonly table: Address;
  readonly authority: Address;
  readonly recentSlot: bigint;
  readonly bump: number;
  readonly addresses: readonly Address[];
}): { readonly fill: Instruction[][]; readonly freeze: Instruction[] } {
  const batches: Address[][] = [];
  for (let at = 0; at < input.addresses.length; at += EXTEND_BATCH) {
    batches.push(input.addresses.slice(at, at + EXTEND_BATCH));
  }
  const extend = (addresses: readonly Address[]) =>
    extendLookupTableInstruction({ table: input.table, authority: input.authority, addresses });
  const [first = [], ...rest] = batches;
  return {
    fill: [
      [createLookupTableInstruction(input), ...(first.length > 0 ? [extend(first)] : [])],
      ...rest.map((addresses) => [extend(addresses)]),
    ],
    freeze: [freezeLookupTableInstruction(input)],
  };
}
