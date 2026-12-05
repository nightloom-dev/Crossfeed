/**
 * The instructions the keeper sends, built by the SDK from an account and its venues'
 * accounts: the four remedies, `finish_withdrawal` with Phoenix's crank, `apply_settings`,
 * and the associated token accounts a transaction needs that the owner closed.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  type BallastAccount,
  createTokenAccountInstruction,
  finishWithdrawalInstruction,
  type KaminoAccounts,
  type KaminoConfig,
  type KaminoReserve,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_GLOBAL_VAULT,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  PHOENIX_USDC_MINT,
  PHOENIX_WITHDRAW_QUEUE,
  type PhoenixAccounts,
  type PhoenixConfig,
  type PhoenixMarketAccounts,
  reduceTradingInstruction,
  repayLendingInstruction,
  resolveKaminoAccounts,
  resolvePhoenixAccounts,
  returnExcessInstruction,
  TOKEN_PROGRAM_ADDRESS,
  topUpTradingInstruction,
  USDC_MINT,
} from "@ballast/sdk";
import { AccountRole, type Address, type Instruction } from "@solana/kit";

/** The remedies, by the SDK's names of their instructions. */
export type RemedyName = "topUpTrading" | "reduceTrading" | "repayLending" | "returnExcess";

/**
 * The order the keeper asks in (ADR 0012): what keeps the trader from liquidation first,
 * then lending's repayment, then the return of excess margin.
 */
export const PROBE_ORDER: readonly RemedyName[] = [
  "topUpTrading",
  "reduceTrading",
  "repayLending",
  "returnExcess",
];

/** Everything an account's remedies name of its venues. */
export interface Venues {
  readonly kamino: KaminoAccounts;
  readonly phoenix: PhoenixAccounts;
  /** The markets the trading venue pinned, in its configuration's order. */
  readonly markets: readonly PhoenixMarketAccounts[];
}

/** The configurations both venues pinned, if both are open in versions this SDK reads. */
export function venueConfigs(
  account: BallastAccount,
): { readonly kamino: KaminoConfig; readonly phoenix: PhoenixConfig } | null {
  const { lending, trading } = account;
  if (
    lending?.venue !== "kamino" ||
    lending.config instanceof Uint8Array ||
    trading?.venue !== "phoenix" ||
    trading.config instanceof Uint8Array
  ) {
    return null;
  }
  return { kamino: lending.config, phoenix: trading.config };
}

/**
 * The accounts of both venues for the account at `address`, from its pinned configurations
 * and its reserves; `null` if a venue is not open or a reserve is not known.
 */
export async function resolveVenues(
  address: Address,
  account: BallastAccount,
  reserves: ReadonlyMap<Address, KaminoReserve>,
): Promise<Venues | null> {
  const configs = venueConfigs(account);
  if (configs === null) {
    return null;
  }
  const collateralReserve = reserves.get(configs.kamino.collateralReserve);
  const debtReserve = reserves.get(configs.kamino.debtReserve);
  if (collateralReserve === undefined || debtReserve === undefined) {
    return null;
  }
  return {
    kamino: await resolveKaminoAccounts({
      account: address,
      config: configs.kamino,
      collateralReserve,
      debtReserve,
    }),
    phoenix: await resolvePhoenixAccounts({
      account: address,
      traderAccount: configs.phoenix.traderAccount,
    }),
    markets: configs.phoenix.markets.map(({ orderbook, splines }) => ({ orderbook, splines })),
  };
}

/** The remedy `name` for the account at `account`, sent by `caller`. */
export function remedyInstruction(
  name: RemedyName,
  caller: Address,
  account: Address,
  venues: Venues,
): Instruction {
  const input = { caller, account, kamino: venues.kamino, phoenix: venues.phoenix };
  switch (name) {
    case "topUpTrading":
      return topUpTradingInstruction(input);
    case "reduceTrading":
      return reduceTradingInstruction({ ...input, markets: venues.markets });
    case "repayLending":
      return repayLendingInstruction(input);
    case "returnExcess":
      return returnExcessInstruction(input);
  }
}

/** `finish_withdrawal` for the account at `account`, naming `payout` as the payout account. */
export function finishInstruction(
  caller: Address,
  account: Address,
  venues: Venues,
  payout: Address,
): Instruction {
  return finishWithdrawalInstruction({
    caller,
    account,
    kamino: venues.kamino,
    phoenix: venues.phoenix,
    payoutAccount: payout,
  });
}

/**
 * Phoenix's `ConsumeWithdrawQueue` for the account's queued request, paying into its
 * associated account of Phoenix's wrapped USDC. It takes no arguments, and 12 accounts: the
 * wallet among them, the trader's authority, which is the Ballast account (the fork's
 * `consume_withdraw_queue`; the program's `venues/phoenix/cpi.rs`).
 *
 * The SDK's `phoenixCrankAccounts` names 11, without the wallet: until part B adds it, the
 * crank is built here, from the SDK's addresses (ADR 0012, "The withdrawal's second step").
 */
export function crankInstruction(account: Address, phoenix: PhoenixAccounts): Instruction {
  const ro = (address: Address) => ({ address, role: AccountRole.READONLY });
  const rw = (address: Address) => ({ address, role: AccountRole.WRITABLE });
  return {
    programAddress: PHOENIX_ETERNAL_ADDRESS,
    accounts: [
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
      rw(phoenix.phoenixUsdcTokenAccount),
      rw(phoenix.traderAccount),
    ],
    data: CONSUME_WITHDRAW_QUEUE,
  };
}

/** `ConsumeWithdrawQueue`'s discriminator, from Phoenix Eternal's IDL. */
export const CONSUME_WITHDRAW_QUEUE = new Uint8Array([228, 40, 211, 139, 39, 212, 116, 113]);

/** The account's associated token accounts a transaction may need: USDC and wrapped USDC. */
export function associatedAccounts(
  venues: Venues,
): ReadonlyArray<{ readonly mint: Address; readonly address: Address }> {
  return [
    { mint: USDC_MINT, address: venues.phoenix.usdcTokenAccount },
    { mint: PHOENIX_USDC_MINT, address: venues.phoenix.phoenixUsdcTokenAccount },
  ];
}

/**
 * `CreateIdempotent` for each of the account's associated token accounts that `instructions`
 * name and that are not in `existing`: the owner may close them, and anyone may create them
 * again (AS-13). The keeper pays their rent.
 */
export function missingAccountCreates(
  payer: Address,
  account: Address,
  venues: Venues,
  instructions: readonly Instruction[],
  existing: ReadonlySet<Address>,
): Instruction[] {
  const named = new Set(
    instructions.flatMap((instruction) =>
      instruction.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS
        ? []
        : (instruction.accounts ?? []).map((meta) => meta.address),
    ),
  );
  return associatedAccounts(venues)
    .filter(({ address }) => named.has(address) && !existing.has(address))
    .map(({ mint, address }) =>
      createTokenAccountInstruction({ payer, owner: account, mint, tokenAccount: address }),
    );
}
