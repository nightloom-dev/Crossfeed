/**
 * The instructions the keeper sends, built by the SDK from an account and its venues'
 * accounts: the four remedies, `finish_withdrawal` with Phoenix's crank
 * (`consumeWithdrawQueueInstruction`), `apply_settings`, and the associated token accounts a
 * transaction needs that the owner closed. Phoenix's uncross crank is the SDK's too
 * (`uncrossCrankInstruction`).
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  type BallastAccount,
  createTokenAccountInstruction,
  finishWithdrawalInstruction,
  type KaminoAccounts,
  type KaminoConfig,
  type KaminoReserve,
  PHOENIX_USDC_MINT,
  type PhoenixAccounts,
  type PhoenixConfig,
  type PhoenixMarketAccounts,
  reduceTradingInstruction,
  repayLendingInstruction,
  resolveKaminoAccounts,
  resolvePhoenixAccounts,
  returnExcessInstruction,
  topUpTradingInstruction,
  USDC_MINT,
} from "@ballast/sdk";
import type { Address, Instruction } from "@solana/kit";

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
