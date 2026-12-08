/**
 * Adding and withdrawing funds (`/account/{id}/deposit`, `/account/{id}/withdraw`, ADR 0008):
 * from the owner's wallet into the account's token account and on to a venue, or back the
 * same way, in one transaction.
 */
import { type BallastMath, loadBallastMath, type Mode, type Settings } from "@ballast/math";
import {
  type AccountReading,
  ALL,
  associatedTokenAddress,
  borrowInstruction,
  claimMarginInstruction,
  createTokenAccountInstruction,
  decodeKaminoReserve,
  depositCollateralInstruction,
  depositMarginInstruction,
  isKnownSettings,
  JLP_MINT,
  type KaminoAccounts,
  openKaminoInstruction,
  PHOENIX_USDC_MINT,
  type PhoenixAccounts,
  readTokenBalances,
  repayInstruction,
  resolveKaminoAccounts,
  resolvePhoenixAccounts,
  transferInstruction,
  USDC_MINT,
  withdrawCollateralInstruction,
  withdrawMarginInstruction,
  withdrawTokensInstruction,
} from "@ballast/sdk";
import {
  type Account,
  hasPositions,
  jlpPrice,
  lending,
  type State,
  stateOf,
  trading,
} from "@ballast/sdk/risk";
import { type Address, getBase64Encoder, type Instruction } from "@solana/kit";
import { useEffect, useState } from "react";
import { accountReading, useReadings } from "./account.js";
import { rpc } from "./rpc.js";

/** Where funds go: JLP to Kamino as collateral, USDC to Phoenix as margin. */
export type Destination = "kamino" | "phoenix";

export const TOKENS: Readonly<
  Record<Destination, { readonly mint: Address; readonly symbol: string }>
> = {
  kamino: { mint: JLP_MINT, symbol: "JLP" },
  phoenix: { mint: USDC_MINT, symbol: "USDC" },
};

/** Both tokens count millionths. */
export const DECIMALS = 6;

/** What the screen reads before the owner types anything. */
export interface Funds {
  readonly reading: AccountReading;
  readonly settings: Settings;
  readonly rule: BallastMath;
  /** What the wallet holds of each destination's token, in base units. */
  readonly available: Readonly<Record<Destination, bigint>>;
  /** What Phoenix paid from its queue and the account has not claimed yet, in micro-dollars. */
  readonly unclaimed: bigint;
  /** The venue's accounts; `null` for a venue the account has not opened. */
  readonly kamino: KaminoAccounts | null;
  readonly phoenix: PhoenixAccounts | null;
  /**
   * Whether klend closed the Kamino obligation: it does when the last of the collateral is
   * withdrawn ("Close everything"). Nothing goes to Kamino until `open_kamino` creates it again.
   */
  readonly obligationClosed: boolean;
}

/** What `units` of JLP (millionths) are worth at the prices read, in micro-dollars. */
export function jlpWorth(funds: Pick<Funds, "reading">, units: bigint): bigint {
  const { positions } = funds.reading;
  return (units * 1_000n * jlpPrice(positions.jlp, positions.prices)) / 1_000_000_000n;
}

/** Reads the account at `account` and what `wallet` holds; `null` if there is no account. */
export async function readFunds(account: Address, wallet: Address): Promise<Funds | null> {
  const [reading, balances, [unclaimed], rule] = await Promise.all([
    accountReading(account),
    readTokenBalances(rpc, wallet, [TOKENS.kamino.mint, TOKENS.phoenix.mint]),
    readTokenBalances(rpc, account, [PHOENIX_USDC_MINT]),
    loadBallastMath(),
  ]);
  if (reading === null) {
    return null;
  }
  const { lending, trading, settings } = reading.account;
  if (!isKnownSettings(settings)) {
    throw new Error(`account ${account} has settings this app does not know`);
  }
  let kamino: KaminoAccounts | null = null;
  let obligationClosed = false;
  if (lending?.venue === "kamino" && !(lending.config instanceof Uint8Array)) {
    const { config } = lending;
    const { value } = await rpc
      .getMultipleAccounts([config.collateralReserve, config.debtReserve, config.obligation], {
        encoding: "base64",
      })
      .send();
    const [collateral, debt] = value
      .slice(0, 2)
      .map((stored) =>
        stored === null
          ? null
          : decodeKaminoReserve(getBase64Encoder().encode(stored.data[0]) as Uint8Array),
      );
    // As the program reads it: no data, or no lamports.
    const obligation = value[2];
    obligationClosed =
      obligation == null || obligation.data[0] === "" || obligation.lamports === 0n;
    if (collateral == null || debt == null) {
      throw new Error("the account's reserves are not on this chain");
    }
    kamino = await resolveKaminoAccounts({
      account,
      config,
      collateralReserve: collateral,
      debtReserve: debt,
    });
  }
  const phoenix =
    trading?.venue === "phoenix" && !(trading.config instanceof Uint8Array)
      ? await resolvePhoenixAccounts({ account, traderAccount: trading.config.traderAccount })
      : null;
  return {
    reading,
    settings,
    rule,
    available: { kamino: balances[0] ?? 0n, phoenix: balances[1] ?? 0n },
    unclaimed: unclaimed ?? 0n,
    kamino,
    phoenix,
    obligationClosed,
  };
}

/** The transaction that creates the obligation klend closed (`obligationClosed`) again. */
export function reopenKaminoInstructions(funds: Funds, wallet: Address): Instruction[] {
  if (funds.kamino === null) {
    throw new Error("the account has no Kamino position");
  }
  return [
    openKaminoInstruction({ owner: wallet, account: funds.reading.address, kamino: funds.kamino }),
  ];
}

export type AmountProblem = "notNumber" | "tooPrecise" | "positive" | "tooMuch";

/** An amount as the owner typed it, in base units; at most `max`. A comma is a decimal point too. */
export function parseAmount(
  text: string,
  max: bigint,
): { readonly amount: bigint } | { readonly problem: AmountProblem } {
  const match = /^(\d*)(?:[.,](\d*))?$/u.exec(text.trim().replace(/[\s ]/gu, ""));
  if (match === null || `${match[1]}${match[2] ?? ""}` === "") {
    return { problem: "notNumber" };
  }
  const fraction = match[2] ?? "";
  if (fraction.length > DECIMALS) {
    return { problem: "tooPrecise" };
  }
  const amount = BigInt(`${match[1]}${fraction.padEnd(DECIMALS, "0")}`);
  return amount === 0n
    ? { problem: "positive" }
    : amount > max
      ? { problem: "tooMuch" }
      : { amount };
}

/** `amount` base units as a number to type: all of its digits, no grouping. */
export function amountText(amount: bigint): string {
  const digits = amount.toString().padStart(DECIMALS + 1, "0");
  const fraction = digits.slice(-DECIMALS).replace(/0+$/u, "");
  return `${digits.slice(0, -DECIMALS)}${fraction === "" ? "" : `.${fraction}`}`;
}

/** The digits an amount shows with, four: "Max" fills in what its hint says. */
const SHOWN_DIGITS = 4;

/** The most there is as "Max" types it: cut to the digits shown, never rounded up. */
export function maxText(max: bigint): string {
  const step = 10n ** BigInt(DECIMALS - SHOWN_DIGITS);
  return amountText(max - (max % step));
}

/**
 * The transaction's instructions: the account's token account if it is missing, the transfer,
 * the deposit. `free` takes margin from the USDC the account already holds, with no transfer.
 */
export async function depositInstructions(
  funds: Funds,
  wallet: Address,
  to: Destination,
  amount: bigint,
  free = false,
): Promise<Instruction[]> {
  const account = funds.reading.address;
  const { mint } = TOKENS[to];
  const who = { owner: wallet, account };
  const fromWallet = async (tokenAccount: Address) => [
    createTokenAccountInstruction({ payer: wallet, owner: account, mint, tokenAccount }),
    transferInstruction({
      source: await associatedTokenAddress(wallet, mint),
      mint,
      destination: tokenAccount,
      owner: wallet,
      amount,
      decimals: DECIMALS,
    }),
  ];
  if (to === "kamino") {
    if (funds.kamino === null) {
      throw new Error("the account has no Kamino position");
    }
    return [
      ...(await fromWallet(funds.kamino.collateral.tokenAccount)),
      depositCollateralInstruction({ ...who, kamino: funds.kamino, amount }),
    ];
  }
  if (funds.phoenix === null) {
    throw new Error("the account has no Phoenix trader account");
  }
  return [
    ...(free ? [] : await fromWallet(funds.phoenix.usdcTokenAccount)),
    // Ember wraps the USDC into Phoenix's token, which needs its token account too.
    createTokenAccountInstruction({
      payer: wallet,
      owner: account,
      mint: PHOENIX_USDC_MINT,
      tokenAccount: funds.phoenix.phoenixUsdcTokenAccount,
    }),
    depositMarginInstruction({ ...who, phoenix: funds.phoenix, amount }),
  ];
}

/** The model's account after `amount` base units went to `to`. The model counts JLP in billionths. */
export function deposited(model: Account, to: Destination, amount: bigint, free = false): Account {
  return to === "kamino"
    ? { ...model, jlp: model.jlp + amount * 1_000n }
    : { ...model, margin: model.margin + amount, idle: model.idle - (free ? amount : 0n) };
}

/** What the owner does with the Kamino loan: borrow into the account, or repay from the wallet or the account. */
export type LoanMove = "borrow" | "repayFromWallet" | "repayFromFree";

const smaller = (a: bigint, b: bigint) => (a < b ? a : b);

/** Whether the model's lending venue passes the program's check after a borrow or a withdrawal. */
function lendingHolds(funds: Pick<Funds, "reading" | "settings">, account: Account): boolean {
  const { positions } = funds.reading;
  const after = lending(account, positions.jlp, positions.prices);
  const { borrowCapLtv, trigger } = funds.settings.lending;
  return (
    after.debt === 0n ||
    (after.debt * 10_000n <= after.collateral * BigInt(borrowCapLtv) &&
      after.debt * 10_000n <= after.liquidationDebt * BigInt(trigger))
  );
}

/**
 * The most each move takes, in micro-dollars: a borrow as far as the program's check after
 * it lets the debt grow, as the model sees it; a repayment up to the debt and what its
 * source holds.
 */
export function loanLimits(
  funds: Pick<Funds, "reading" | "settings" | "available">,
): Record<LoanMove, bigint> {
  const { model, positions } = funds.reading;
  const { collateral } = lending(model, positions.jlp, positions.prices);
  return {
    borrow: most(collateral, (amount) => lendingHolds(funds, loaned(model, "borrow", amount))),
    repayFromWallet: smaller(model.debt, funds.available.phoenix),
    repayFromFree: smaller(model.debt, model.idle),
  };
}

/** The model's account after the move. Borrowed USDC stays in the account, at no venue. */
export function loaned(model: Account, move: LoanMove, amount: bigint): Account {
  switch (move) {
    case "borrow":
      return { ...model, debt: model.debt + amount, idle: model.idle + amount };
    case "repayFromWallet":
      return { ...model, debt: model.debt - amount };
    case "repayFromFree":
      return { ...model, debt: model.debt - amount, idle: model.idle - amount };
  }
}

/**
 * What to send to repay `amount` of a debt read as `debt` from a source holding `held`:
 * all of the debt by name when the amount covers it and the source holds a little over,
 * since interest has accrued since the read. `sent` is what a wallet transfers first; the
 * rest of it stays in the account as free USDC.
 */
export function repayment(
  amount: bigint,
  debt: bigint,
  held: bigint,
): { readonly sent: bigint; readonly whole: boolean } {
  const over = debt + debt / 1_000n + 1n;
  const whole = amount >= debt && held >= over;
  return { sent: whole ? over : amount, whole };
}

/** The transaction's instructions for a move of the loan. */
export async function loanInstructions(
  funds: Funds,
  wallet: Address,
  move: LoanMove,
  amount: bigint,
): Promise<Instruction[]> {
  const { kamino } = funds;
  if (kamino === null) {
    throw new Error("the account has no Kamino position");
  }
  const account = funds.reading.address;
  const who = { owner: wallet, account, kamino };
  const usdc = kamino.debt.tokenAccount;
  const create = createTokenAccountInstruction({
    payer: wallet,
    owner: account,
    mint: USDC_MINT,
    tokenAccount: usdc,
  });
  const { debt, idle } = funds.reading.model;
  switch (move) {
    case "borrow":
      return [create, borrowInstruction({ ...who, amount })];
    case "repayFromFree":
      return [
        repayInstruction({ ...who, amount: repayment(amount, debt, idle).whole ? ALL : amount }),
      ];
    case "repayFromWallet": {
      const { sent, whole } = repayment(amount, debt, funds.available.phoenix);
      return [
        create,
        transferInstruction({
          source: await associatedTokenAddress(wallet, USDC_MINT),
          mint: USDC_MINT,
          destination: usdc,
          owner: wallet,
          amount: sent,
          decimals: DECIMALS,
        }),
        repayInstruction({ ...who, amount: whole ? ALL : amount }),
      ];
    }
  }
}

/** Where a withdrawal comes from: a venue, or the USDC the account holds at no venue. */
export type Source = Destination | "free";

export const SOURCE_SYMBOL: Readonly<Record<Source, string>> = {
  kamino: "JLP",
  phoenix: "USDC",
  free: "USDC",
};

/** The largest amount up to `held` that `allowed` takes, if it takes every smaller one. */
function most(held: bigint, allowed: (amount: bigint) => boolean): bigint {
  if (allowed(held)) {
    return held;
  }
  let low = 0n;
  let high = held;
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    if (allowed(middle)) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return allowed(low) ? low : 0n;
}

/**
 * The most each source lets out, in base units, as the model sees the program's checks
 * after a withdrawal: on Kamino the debt within the borrow cap and not above the trigger,
 * on Phoenix no more than is withdrawable and the margin level not below the band's
 * minimum. An estimate: the program checks the venues as they are then.
 */
export function withdrawLimits(
  funds: Pick<Funds, "reading" | "settings" | "unclaimed">,
): Record<Source, bigint> {
  const { model, positions } = funds.reading;
  const { settings } = funds;
  return {
    free: model.idle + funds.unclaimed,
    kamino: most(model.jlp / 1_000n, (amount) =>
      lendingHolds(funds, withdrawn(model, "kamino", amount)),
    ),
    phoenix: most(trading(model, positions.prices).withdrawable, (amount) => {
      const after = trading(withdrawn(model, "phoenix", amount), positions.prices);
      return after.equity * 10_000n >= after.maintenance * BigInt(settings.trading.min);
    }),
  };
}

/** The model's account after `amount` base units left `from`. */
export function withdrawn(model: Account, from: Source, amount: bigint): Account {
  switch (from) {
    case "kamino":
      return { ...model, jlp: model.jlp - amount * 1_000n };
    case "phoenix":
      return { ...model, margin: model.margin - amount };
    case "free":
      return { ...model, idle: model.idle - amount };
  }
}

/** `amount` of a reserve's token in its collateral units, rounded down: what redeems for no more. */
export function collateralUnits(
  reserve: { readonly totalSupplySf: bigint; readonly collateralMintTotalSupply: bigint },
  amount: bigint,
): bigint {
  return reserve.totalSupplySf === 0n || reserve.collateralMintTotalSupply === 0n
    ? amount
    : (amount * (reserve.collateralMintTotalSupply << 60n)) / reserve.totalSupplySf;
}

/**
 * The transaction's instructions: the owner's token account if it is missing, the venue's
 * withdrawal, then the tokens out of the account. `max` is the most the source lets out.
 *
 * Phoenix pays at once or queues the request. `queue` only asks Phoenix: when it would
 * queue, nothing reaches the account to send on, and the payout is withdrawn later as
 * free USDC.
 */
export async function withdrawInstructions(
  funds: Funds,
  wallet: Address,
  from: Source,
  amount: bigint,
  max: bigint,
  queue = false,
): Promise<Instruction[]> {
  const account = funds.reading.address;
  const who = { owner: wallet, account };
  const mint = from === "kamino" ? JLP_MINT : USDC_MINT;
  const destination = await associatedTokenAddress(wallet, mint);
  const create = createTokenAccountInstruction({
    payer: wallet,
    owner: wallet,
    mint,
    tokenAccount: destination,
  });
  const out = (source: Address, sent: bigint) =>
    withdrawTokensInstruction({ ...who, source, destination, amount: sent });
  if (from === "kamino") {
    if (funds.kamino === null) {
      throw new Error("the account has no Kamino position");
    }
    const { collateral } = funds.kamino;
    return [
      create,
      withdrawCollateralInstruction({
        ...who,
        kamino: funds.kamino,
        // All of it by name: klend then closes an obligation without debt.
        collateralAmount:
          amount * 1_000n >= funds.reading.model.jlp
            ? ALL
            : collateralUnits(collateral.reserve, amount),
      }),
      // The redemption rounds down, so what arrived is sent, not what was asked.
      out(collateral.tokenAccount, ALL),
    ];
  }
  if (funds.phoenix === null) {
    throw new Error("the account has no Phoenix trader account");
  }
  const { phoenix } = funds;
  if (from === "phoenix") {
    const ask = withdrawMarginInstruction({ ...who, phoenix, amount });
    return queue ? [ask] : [create, ask, out(phoenix.usdcTokenAccount, amount)];
  }
  return [
    create,
    ...(funds.unclaimed > 0n ? [claimMarginInstruction({ ...who, phoenix })] : []),
    out(phoenix.usdcTokenAccount, amount >= max ? ALL : amount),
  ];
}

/** The state the screens show for `model`; `null` for an account that holds nothing. */
export function stateFor(funds: Funds, model: Account): State | null {
  const empty =
    model.jlp === 0n &&
    model.debt === 0n &&
    model.margin === 0n &&
    model.idle === 0n &&
    !hasPositions(model);
  const { positions, address } = funds.reading;
  return empty
    ? null
    : stateOf(model, positions.jlp, positions.prices, funds.rule, funds.settings, {
        address,
        spent: 0n,
        minutes: 1,
      });
}

/** The mode that will be in force: the pending change's, if one waits and this app knows its mode. */
export function settledMode(funds: Pick<Funds, "settings" | "reading">): Mode {
  const pending = funds.reading.account.pending?.settings.mode;
  return typeof pending === "string" ? pending : funds.settings.mode;
}

export type FundsState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "none" }
  | { readonly status: "done"; readonly funds: Funds };

/**
 * Read again after a transaction, with what was read left on the page meanwhile; a component
 * keyed by the attempt starts over.
 */
export function useFunds(account: Address, wallet: Address | null): FundsState {
  const [state, setState] = useState<FundsState>({ status: "loading" });
  const round = useReadings();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new round means "read again"
  useEffect(() => {
    if (wallet === null) {
      return undefined;
    }
    let live = true;
    readFunds(account, wallet).then(
      (funds) => live && setState(funds === null ? { status: "none" } : { status: "done", funds }),
      (error: unknown) => {
        console.error("reading the account and the wallet failed", error);
        if (live) {
          // What was read stays under a form being filled in; the header says it is out of date.
          setState((was) => (was.status === "done" ? was : { status: "error" }));
        }
      },
    );
    return () => {
      live = false;
    };
  }, [account, wallet, round]);
  return state;
}
