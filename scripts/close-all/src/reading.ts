/**
 * One reading of everything close-all decides from, all from the chain (ADR 0013, "What it
 * reads, and how"): the Ballast account; its obligation and both reserves; Hawkeye's views of
 * its trader account; Phoenix's withdraw queue; every token account the account's address
 * owns; and the owner's wallet. Each round reads afresh.
 */
import {
  ACCOUNT_SIZE,
  type AssetView,
  associatedTokenAddress,
  BALLAST_PROGRAM_ADDRESS,
  type BallastAccount,
  type BboView,
  decodeAssetView,
  decodeBallastAccount,
  decodeBboView,
  decodeKaminoObligation,
  decodeKaminoReserve,
  decodeMarginView,
  JLP_MINT,
  type KaminoAccounts,
  type KaminoConfig,
  type KaminoObligation,
  type KaminoReserve,
  KLEND_PROGRAM_ADDRESS,
  kaminoOwed,
  type MarginView,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_USDC_MINT,
  PHOENIX_WITHDRAW_QUEUE,
  type PhoenixAccounts,
  type PhoenixConfig,
  type PhoenixMarket,
  readWithdrawQueue,
  resolveKaminoAccounts,
  resolvePhoenixAccounts,
  USDC_MINT,
  viewAssetInstruction,
  viewBboInstruction,
  viewMarginInstruction,
  type WithdrawQueueReading,
} from "@ballast/sdk";
import type { Address, Instruction } from "@solana/kit";
import {
  type Chain,
  decodeTokenAccount,
  payerCannotPay,
  type Stored,
  type TokenAccount,
  WalletError,
} from "./chain.js";
import { describe } from "./format.js";

/** Data a venue returned that the CLI does not read: it stops rather than guess. */
export class VenueDataError extends Error {
  override readonly name = "VenueDataError";
}

/** There is no Ballast account where the owner and the index say. */
export class NoAccount extends Error {
  override readonly name = "NoAccount";
}

/** What the lending venue holds for the account. */
export interface KaminoReading {
  readonly accounts: KaminoAccounts;
  /** `null` once klend has closed it, after a withdrawal of everything. */
  readonly obligation: KaminoObligation | null;
  /** The collateral deposited, in the collateral reserve's collateral units. */
  readonly collateral: bigint;
  /** The debt now, in base units of the debt token, rounded up: interest since klend last refreshed it included. */
  readonly debt: bigint;
}

/** One market the trading venue pinned, as Hawkeye reports the trader's place in it. */
export interface MarketReading {
  readonly market: PhoenixMarket;
  readonly position: AssetView;
  /** The market's prices and the slot they were read in: read only for a market with a position. */
  readonly prices: { readonly view: BboView; readonly slot: bigint } | null;
}

/** What the trading venue holds for the account. */
export interface PhoenixReading {
  readonly accounts: PhoenixAccounts;
  readonly margin: MarginView;
  readonly markets: readonly MarketReading[];
  readonly queue: WithdrawQueueReading;
}

/** An account no instruction closes yet: its rent stays (ADR 0008, "Later"). */
export interface Kept {
  readonly what: string;
  readonly address: Address;
  readonly lamports: bigint;
}

/** The owner's wallet: its SOL, and its associated token accounts of the venues' mints. */
export interface WalletReading {
  readonly lamports: bigint;
  /** By mint: the associated account's address, and what it holds; `null` if it does not exist. */
  readonly tokens: ReadonlyMap<
    Address,
    { readonly address: Address; readonly amount: bigint | null }
  >;
}

export interface Reading {
  /** The slot the reading began in. */
  readonly slot: bigint;
  /** The owner's address. */
  readonly owner: Address;
  /** The Ballast account's address. */
  readonly address: Address;
  readonly account: BallastAccount;
  /** The Ballast account's lamports, and its rent-exempt minimum. */
  readonly lamports: bigint;
  readonly rent: bigint;
  /** `null` while the account has no lending venue open. */
  readonly kamino: KaminoReading | null;
  /** `null` while the account has no trading venue open. */
  readonly phoenix: PhoenixReading | null;
  /** Every SPL Token account the account's address owns. */
  readonly tokens: readonly TokenAccount[];
  readonly wallet: WalletReading;
  readonly kept: readonly Kept[];
  /** The mints close-all moves to the owner: the venues'. Tokens of others stay. */
  readonly venueMints: ReadonlySet<Address>;
}

/** Reads the Ballast account at `address`, which `owner` owns. */
export async function read(chain: Chain, owner: Address, address: Address): Promise<Reading> {
  const slot = await chain.slot();
  const [stored, wallet] = await chain.accounts([address, owner]);
  if (stored === null || stored === undefined) {
    throw new NoAccount(`there is no Ballast account at ${address}`);
  }
  if (stored.owner !== BALLAST_PROGRAM_ADDRESS) {
    throw new NoAccount(`${address} is not an account of the Ballast program`);
  }
  const account = decodeBallastAccount(stored.data);
  if (account.owner !== owner) {
    throw new NoAccount(`the Ballast account at ${address} is ${account.owner}'s, not ${owner}'s`);
  }
  const lending = kaminoConfig(account);
  const trading = phoenixConfig(account);
  const kamino = lending === null ? null : await readKamino(chain, address, lending);
  const phoenix = trading === null ? null : await readPhoenix(chain, owner, address, trading);
  const venueMints = new Set<Address>([JLP_MINT, USDC_MINT, PHOENIX_USDC_MINT]);
  if (kamino !== null) {
    venueMints.add(kamino.accounts.collateral.reserve.liquidityMint);
    venueMints.add(kamino.accounts.debt.reserve.liquidityMint);
  }
  const mints = [...venueMints];
  const walletAccounts = await Promise.all(
    mints.map((mint) => associatedTokenAddress(owner, mint)),
  );
  const keptAccounts = [
    ...(phoenix === null
      ? []
      : [{ what: "Phoenix's trader account", address: phoenix.accounts.traderAccount }]),
    ...(kamino === null ? [] : keptOfKamino(kamino.accounts)),
  ];
  const found = await chain.accounts([
    ...walletAccounts,
    ...keptAccounts.map(({ address: at }) => at),
  ]);
  const tokens = new Map(
    mints.map((mint, i) => {
      const at = walletAccounts[i] as Address;
      const held = found[i];
      const decoded = held === null || held === undefined ? null : decodeTokenAccount(at, held);
      return [mint, { address: at, amount: decoded === null ? null : decoded.amount }] as const;
    }),
  );
  const rent = await chain.rentExempt(ACCOUNT_SIZE);
  return {
    slot,
    owner,
    address,
    account,
    lamports: stored.lamports,
    rent,
    kamino,
    phoenix,
    tokens: await chain.tokenAccounts(address),
    wallet: { lamports: wallet?.lamports ?? 0n, tokens },
    kept: [
      { what: "the Ballast account", address, lamports: rent },
      ...keptAccounts.flatMap(({ what, address: at }, i) => {
        const held = found[walletAccounts.length + i];
        return held === null || held === undefined
          ? []
          : [{ what, address: at, lamports: held.lamports }];
      }),
    ],
    venueMints,
  };
}

/** The lending venue's configuration, if it is Kamino in a version this CLI reads. */
function kaminoConfig(account: BallastAccount): KaminoConfig | null {
  const slot = account.lending;
  if (slot === null) {
    return null;
  }
  if (slot.venue !== "kamino" || slot.config instanceof Uint8Array) {
    throw new VenueDataError(
      `the account's lending venue is ${String(slot.venue)} in configuration version ${slot.configVersion}: this CLI closes Kamino's, version 1`,
    );
  }
  return slot.config;
}

/** The trading venue's configuration, if it is Phoenix in a version this CLI reads. */
function phoenixConfig(account: BallastAccount): PhoenixConfig | null {
  const slot = account.trading;
  if (slot === null) {
    return null;
  }
  if (slot.venue !== "phoenix" || slot.config instanceof Uint8Array) {
    throw new VenueDataError(
      `the account's trading venue is ${String(slot.venue)} in configuration version ${slot.configVersion}: this CLI closes Phoenix's, version 1`,
    );
  }
  return slot.config;
}

async function readKamino(
  chain: Chain,
  address: Address,
  config: KaminoConfig,
): Promise<KaminoReading> {
  const [obligation, collateralReserve, debtReserve] = await chain.accounts([
    config.obligation,
    config.collateralReserve,
    config.debtReserve,
  ]);
  const accounts = await resolveKaminoAccounts({
    account: address,
    config,
    collateralReserve: reserve(collateralReserve, config.collateralReserve),
    debtReserve: reserve(debtReserve, config.debtReserve),
  });
  // klend closes an obligation it no longer needs: its data goes, and its lamports with it.
  if (
    obligation === null ||
    obligation === undefined ||
    obligation.lamports === 0n ||
    obligation.data.length === 0
  ) {
    return { accounts, obligation: null, collateral: 0n, debt: 0n };
  }
  if (obligation.owner !== KLEND_PROGRAM_ADDRESS) {
    throw new VenueDataError(`the obligation ${config.obligation} is not klend's`);
  }
  const decoded = venueData(() => decodeKaminoObligation(obligation.data));
  const foreign = [...decoded.deposits, ...decoded.borrows].find(
    ({ reserve: at }) => at !== config.collateralReserve && at !== config.debtReserve,
  );
  if (foreign !== undefined) {
    throw new VenueDataError(
      `the obligation holds a position in the reserve ${foreign.reserve}, which the account did not pin`,
    );
  }
  const collateral = decoded.deposits
    .filter(({ reserve: at }) => at === config.collateralReserve)
    .reduce((sum, { amount }) => sum + amount, 0n);
  const debt = decoded.borrows
    .filter(({ reserve: at }) => at === config.debtReserve)
    .reduce((sum, borrow) => sum + kaminoOwed(borrow, accounts.debt.reserve), 0n);
  if (decoded.deposits.some(({ reserve: at }) => at === config.debtReserve)) {
    throw new VenueDataError("the obligation holds a deposit in the debt reserve");
  }
  if (decoded.borrows.some(({ reserve: at }) => at === config.collateralReserve)) {
    throw new VenueDataError("the obligation borrows from the collateral reserve");
  }
  return { accounts, obligation: decoded, collateral, debt };
}

function reserve(stored: Stored | null | undefined, at: Address): KaminoReserve {
  if (stored === null || stored === undefined || stored.owner !== KLEND_PROGRAM_ADDRESS) {
    throw new VenueDataError(`there is no klend reserve at ${at}`);
  }
  return venueData(() => decodeKaminoReserve(stored.data));
}

/** The accounts of Kamino's the venue opened that no instruction closes: rent that stays. */
function keptOfKamino(accounts: KaminoAccounts): Array<{ what: string; address: Address }> {
  return [
    { what: "Kamino's user metadata", address: accounts.userMetadata },
    ...(accounts.collateral.farmUserState === null
      ? []
      : [
          {
            what: "Kamino's farm account of the collateral",
            address: accounts.collateral.farmUserState,
          },
        ]),
    ...(accounts.debt.farmUserState === null
      ? []
      : [{ what: "Kamino's farm account of the debt", address: accounts.debt.farmUserState }]),
  ];
}

async function readPhoenix(
  chain: Chain,
  payer: Address,
  address: Address,
  config: PhoenixConfig,
): Promise<PhoenixReading> {
  const accounts = await resolvePhoenixAccounts({
    account: address,
    traderAccount: config.traderAccount,
  });
  const trader = accounts.traderAccount;
  const margined = await view(chain, payer, viewMarginInstruction(trader));
  const margin = venueData(() => decodeMarginView(margined.data, true));
  const markets: MarketReading[] = [];
  for (const market of config.markets) {
    const asset = await view(chain, payer, viewAssetInstruction(trader, market.assetId));
    const position = venueData(() => decodeAssetView(asset.data, market.assetId, true));
    if (position.baseLots === 0n) {
      markets.push({ market, position, prices: null });
      continue;
    }
    const bbo = await view(chain, payer, viewBboInstruction(market));
    const prices = venueData(() => decodeBboView(bbo.data, true));
    markets.push({ market, position, prices: { view: prices, slot: bbo.slot } });
  }
  const [queue] = await chain.accounts([PHOENIX_WITHDRAW_QUEUE]);
  if (queue === null || queue === undefined || queue.owner !== PHOENIX_ETERNAL_ADDRESS) {
    throw new VenueDataError("Phoenix's withdraw queue is not where Phoenix keeps it");
  }
  return {
    accounts,
    margin,
    markets,
    queue: venueData(() => readWithdrawQueue(queue.data, trader)),
  };
}

/** Simulates one of Hawkeye's views, `payer` paying, and returns the bytes it answered. */
async function view(
  chain: Chain,
  payer: Address,
  instruction: Instruction,
): Promise<{ readonly data: Uint8Array; readonly slot: bigint }> {
  const simulated = await chain.simulate(payer, [instruction]);
  if (!simulated.ok) {
    if (payerCannotPay(simulated.error)) {
      throw new WalletError(
        `your wallet ${payer} has too little SOL to pay for simulating Hawkeye's view, which reads Phoenix (${describe(simulated.error)}): send it some SOL`,
      );
    }
    throw new VenueDataError(`Hawkeye's view failed: ${describe(simulated.error)}`);
  }
  if (simulated.returnData?.programId !== PHOENIX_HAWKEYE_ADDRESS) {
    throw new VenueDataError("Hawkeye's view returned no data of Hawkeye's");
  }
  return { data: simulated.returnData.data, slot: simulated.slot };
}

/**
 * Runs a decoder of the SDK's on a venue's data: whatever it refuses, a plain error or the
 * SDK's own `VenueDataError`, stops the CLI as data it does not read, in the decoder's words.
 */
function venueData<T>(decode: () => T): T {
  try {
    return decode();
  } catch (error) {
    throw new VenueDataError(describe(error));
  }
}
