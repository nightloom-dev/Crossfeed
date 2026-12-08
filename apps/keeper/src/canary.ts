/**
 * The canary (ADR 0015, "The canary"; docs/ops/canary.md): the team's own account, whose owner's
 * operations one keeper simulates, a small amount each, and never sends. A venue's change
 * that breaks an owner's way in or out shows here first, before an owner needs it (threat
 * model T-39). The keeper simulates a remedy whenever an account needs one (`src/probe.ts`),
 * and the canary needs one before the others do. What only an owner signs is simulated by
 * nobody until an owner sends it; a simulation checks no signature, so the keeper can ask
 * about the canary's.
 *
 * Each operation is simulated alone, in a transaction of its own, as an owner sends it with
 * nothing of the team's: the owner pays its fee, and no lookup table shortens it.
 * - a deposit of collateral, and a withdrawal of the receipts as much would add;
 * - a repayment, and a borrow;
 * - a deposit of margin, and a withdrawal of as much;
 * - on each pinned market, an immediate-or-cancel buy of one lot at one tick, which no book
 *   reaches, so that it fills nothing;
 * - a withdrawal of USDC to the owner's own token account.
 * Alone, a withdrawal meets the account as it stands. A venue's change that breaks both a
 * deposit and its withdrawal still shows on the withdrawal, and nothing depends on what a
 * deposit in the same slot allows. Each operation moves what the canary holds
 * (docs/ops/canary.md, "Its shape"); one it cannot run now is skipped, with the reason.
 *
 * Not probed here: a reduction, a cancellation and a claim, Phoenix's other steps of the way
 * out. A reduction needs the position's side and size, which only Hawkeye's views tell, and on
 * an empty market Phoenix refuses it; a claim has something to move only after Phoenix paid a
 * queued withdrawal. `close-all plan` simulates the next of them on the canary, by the runbook.
 *
 * The program refuses some operations for the account's own state: its envelopes, which it
 * checks after the venue did what was asked, and the autopilot's pending withdrawal. That is
 * "refused": an owner would meet it too, and the keepers' other alerts tell of it. Any other
 * failure is "broken", a venue's refusal included: an alert when it begins, and the rules page
 * when a step of the way out stays broken two rounds in a row (`src/rules.ts`).
 */
import {
  associatedTokenAddress,
  borrowInstruction,
  decodeBallastAccount,
  decodeKaminoObligation,
  decodeKaminoReserve,
  depositCollateralInstruction,
  depositMarginInstruction,
  type KaminoReserve,
  type ProgramErrorName,
  placeOrderInstruction,
  repayInstruction,
  type Simulation,
  USDC_MINT,
  withdrawCollateralInstruction,
  withdrawMarginInstruction,
  withdrawTokensInstruction,
} from "@ballast/sdk";
import type { Address, Instruction } from "@solana/kit";
import { amountOf, type Chain, type Stored } from "./chain.js";
import type { Config } from "./config.js";
import type { Fields, Log } from "./log.js";
import type { KeeperMetrics } from "./metrics.js";
import { answerOf, describe } from "./probe.js";
import { resolveVenues, type Venues, venueConfigs } from "./remedies.js";

/** The owner's operations the canary is probed with, by the SDK's names of their instructions. */
export const CANARY_OPERATIONS = [
  "depositCollateral",
  "withdrawCollateral",
  "borrow",
  "repay",
  "depositMargin",
  "withdrawMargin",
  "placeOrder",
  "withdrawTokens",
] as const;

export type CanaryOperation = (typeof CANARY_OPERATIONS)[number];

/** Steps of the owner's way out (ADR 0013): when one breaks, owners cannot leave. */
export const EXIT_OPERATIONS: readonly CanaryOperation[] = [
  "withdrawCollateral",
  "repay",
  "withdrawMargin",
  "withdrawTokens",
];

/** What an operation did in a round, from the best to the worst. */
export const CANARY_STATES = ["runs", "skipped", "refused", "broken"] as const;

export type CanaryState = (typeof CANARY_STATES)[number];

/** What an operation did in a round, and why, unless it ran. */
export interface Outcome {
  readonly state: CanaryState;
  readonly reason?: string;
  /** The market an order was placed on: an order runs once on each pinned market. */
  readonly market?: Address;
}

/**
 * The refusals each operation may meet on a sound path, for the account's own state
 * (`docs/reference/instructions.md`): the envelopes, which the program checks after the venue
 * did what was asked, and the autopilot's pending withdrawal. A deposit, a repayment or a
 * withdrawal of tokens checks nothing after it (ADR 0008), so any refusal of one is a break.
 *
 * Not here: `PriceChecksMissing` and `ObligationStale`. klend itself refuses a borrow, or a
 * withdrawal with debt, at prices it has not checked, with its own error, before the program
 * reads anything (`docs/research/kamino-jupiter.md`, "What v2 enforces instead"). Once klend
 * has accepted, either one is the program misreading the obligation. Once the beta's limits are
 * in the program (ADR 0015), `AboveDepositLimit` joins the deposits' refusals.
 */
const EXPECTED: Readonly<Record<CanaryOperation, readonly ProgramErrorName[]>> = {
  depositCollateral: [],
  withdrawCollateral: ["AboveBorrowCap", "AboveLendingTrigger"],
  borrow: ["AboveBorrowCap", "AboveLendingTrigger"],
  repay: [],
  depositMargin: [],
  withdrawMargin: ["BelowTradingMinimum", "WithdrawalPending"],
  placeOrder: ["BelowTradingMinimum"],
  withdrawTokens: [],
};

/** Where the SDK's `compile` puts a transaction's own instruction: after the unit limit. */
const OPERATION_AT = 1;
/** The order no book reaches: one lot, bought at one tick. */
const UNREACHED_ORDER = { side: "buy", baseLots: 1n, priceLimit: 1n } as const;

/** An operation's transaction, of its one instruction. */
interface Asked {
  readonly operation: CanaryOperation;
  readonly instruction: Instruction;
  readonly market?: Address;
}

/** An operation that cannot run now, and why not. */
interface Skipped {
  readonly operation: CanaryOperation;
  readonly reason: string;
}

type Probe = Asked | Skipped;

/** What a round reads of the canary before it asks. */
interface Reading {
  readonly account: Address;
  readonly owner: Address;
  readonly venues: Venues;
  /** What the account's token accounts hold: the collateral's, the debt's, and USDC. */
  readonly idle: { readonly collateral: bigint; readonly debt: bigint; readonly usdc: bigint };
  /** The collateral reserve's receipts the obligation holds. */
  readonly deposited: bigint;
  /** What the obligation owes the debt reserve at klend's last refresh, in its base units. */
  readonly owed: bigint;
  /** The owner's associated USDC account, if it exists. */
  readonly ownerUsdc: Address | null;
}

/** The canary cannot be probed as configured: a person must look. */
export class CanaryUnreadable extends Error {
  override readonly name = "CanaryUnreadable";
}

/**
 * What `operation` did, from the simulation of the transaction that runs it alone. A failure
 * outside its instruction, or of the whole transaction, fails it too: an owner's transaction
 * would fail the same way.
 */
export function judge(operation: CanaryOperation, simulation: Simulation): Outcome {
  const answer = answerOf(simulation);
  if (answer.kind === "runs") {
    return { state: "runs" };
  }
  if (answer.kind === "refused") {
    const own = answer.at === OPERATION_AT && EXPECTED[operation].includes(answer.error);
    return { state: own ? "refused" : "broken", reason: answer.error };
  }
  return { state: "broken", reason: answer.reason };
}

/** The worse of two outcomes of one operation: an order runs once on each pinned market. */
export function worse(a: Outcome | undefined, b: Outcome): Outcome {
  return a === undefined || CANARY_STATES.indexOf(b.state) > CANARY_STATES.indexOf(a.state) ? b : a;
}

export interface CanaryOptions {
  readonly chain: Chain;
  readonly config: Config;
  readonly metrics: KeeperMetrics;
  readonly log: Log;
  readonly now: () => number;
}

export class Canary {
  readonly #account: Address;
  /** Each operation's state in the last round. */
  readonly #states = new Map<CanaryOperation, CanaryState>();
  /** Each operation's rounds in a row broken, kept through a round that skips it. */
  readonly #broken = new Map<CanaryOperation, number>();
  #at = 0;

  constructor(private readonly options: CanaryOptions) {
    const { account } = options.config.canary;
    if (account === null) {
      throw new Error("the canary is not configured: canary.account");
    }
    this.#account = account;
    // From zero: a series that appears at 1 is no increase to Prometheus. The first round
    // usually ends before the first scrape all the same, which `CanaryNotProbed` waits out.
    options.metrics.canaryRounds.inc({}, 0);
    for (const operation of CANARY_OPERATIONS) {
      options.metrics.canaryBrokenRounds.set(0, { operation });
    }
  }

  /** Probes the canary when due. Throws nothing: a failure is logged, and the round tried again. */
  async tick(): Promise<void> {
    const { config, log } = this.options;
    const now = this.options.now();
    if (now < this.#at) {
      return;
    }
    try {
      await this.round();
      this.#at = now + config.canary.every;
    } catch (error) {
      if (error instanceof CanaryUnreadable) {
        this.#at = now + config.canary.every;
        log.error("the canary cannot be probed", {
          account: this.#account,
          reason: error.message,
        });
      } else {
        this.#at = now + config.intervals.due;
        log.warn("the canary was not probed", {
          account: this.#account,
          error: describe(error),
        });
      }
    }
  }

  private async round(): Promise<void> {
    const reading = await this.read();
    if (this.#states.size === 0) {
      this.options.log.info("the keeper probes the canary", {
        account: reading.account,
        owner: reading.owner,
        every: this.options.config.canary.every / 1_000,
      });
    }
    const outcomes = new Map<CanaryOperation, Outcome>();
    for (const probe of this.probes(reading)) {
      const outcome: Outcome =
        "reason" in probe
          ? { state: "skipped", reason: probe.reason }
          : await this.ask(reading, probe);
      outcomes.set(probe.operation, worse(outcomes.get(probe.operation), outcome));
    }
    this.export(outcomes);
  }

  /** The canary's account, its venues and its idle tokens, all read afresh. */
  private async read(): Promise<Reading> {
    const { chain, config } = this.options;
    const account = this.#account;
    const [stored] = await chain.read([account]);
    if (stored === null || stored === undefined) {
      throw new CanaryUnreadable("the canary's account does not exist");
    }
    if (stored.owner !== config.programAddress) {
      throw new CanaryUnreadable("the canary's account is not the program's");
    }
    const decoded = unreadable("the canary's account", () => decodeBallastAccount(stored.data));
    const configs = venueConfigs(decoded);
    if (configs === null) {
      throw new CanaryUnreadable("the canary has not opened both venues");
    }
    const pinned = [configs.kamino.collateralReserve, configs.kamino.debtReserve];
    const reserves = new Map<Address, KaminoReserve>();
    (await chain.read(pinned)).forEach((reserve, i) => {
      const at = pinned[i];
      if (reserve !== null && reserve !== undefined && at !== undefined) {
        reserves.set(
          at,
          unreadable(`the reserve ${at}`, () => decodeKaminoReserve(reserve.data)),
        );
      }
    });
    const venues = await resolveVenues(account, decoded, reserves);
    if (venues === null) {
      throw new CanaryUnreadable("a reserve the canary pins does not exist");
    }
    const ownerUsdc = await associatedTokenAddress(decoded.owner, USDC_MINT);
    const [obligation, collateral, debt, usdc, owners] = await chain.read([
      venues.kamino.obligation,
      venues.kamino.collateral.tokenAccount,
      venues.kamino.debt.tokenAccount,
      venues.phoenix.usdcTokenAccount,
      ownerUsdc,
    ]);
    if (obligation === null || obligation === undefined) {
      // klend closes an obligation emptied of everything; open_kamino opens it again.
      throw new CanaryUnreadable("the canary's obligation is closed: it holds nothing on Kamino");
    }
    const { deposits, borrows } = unreadable("the canary's obligation", () =>
      decodeKaminoObligation(obligation.data),
    );
    const deposited = deposits
      .filter((deposit) => deposit.reserve === venues.kamino.collateral.address)
      .reduce((sum, deposit) => sum + deposit.amount, 0n);
    const owedSf = borrows
      .filter((borrow) => borrow.reserve === venues.kamino.debt.address)
      .reduce((sum, borrow) => sum + borrow.amountSf, 0n);
    return {
      account,
      owner: decoded.owner,
      venues,
      idle: { collateral: held(collateral), debt: held(debt), usdc: held(usdc) },
      deposited,
      owed: owedSf >> 60n,
      ownerUsdc: owners === null || owners === undefined ? null : ownerUsdc,
    };
  }

  /** The round's probes: each operation's transaction, or the reason it cannot run now. */
  private probes(reading: Reading): Probe[] {
    const { amount } = this.options.config.canary;
    const { venues, idle, deposited, owed, ownerUsdc } = reading;
    const who = { owner: reading.owner, account: reading.account };
    const { kamino, phoenix } = venues;
    const short = (what: string, held: bigint) =>
      held < amount
        ? `the canary's ${what} token account holds ${held}, less than the ${amount} a probe moves`
        : null;
    const receipts = receiptsFor(kamino.collateral.reserve, amount);
    return [
      unless("depositCollateral", short("collateral", idle.collateral), () =>
        depositCollateralInstruction({ ...who, kamino, amount }),
      ),
      unless(
        "withdrawCollateral",
        receipts === 0n
          ? `${amount} of collateral is no receipt at the reserve's rate`
          : deposited < receipts
            ? `the canary's obligation holds ${deposited} receipts, less than the ${receipts} a probe withdraws`
            : null,
        () => withdrawCollateralInstruction({ ...who, kamino, collateralAmount: receipts }),
      ),
      unless(
        "repay",
        owed < amount
          ? `the canary owes ${owed}, less than the ${amount} a probe repays`
          : short("debt", idle.debt),
        () => repayInstruction({ ...who, kamino, amount }),
      ),
      unless("borrow", null, () => borrowInstruction({ ...who, kamino, amount })),
      unless("depositMargin", short("USDC", idle.usdc), () =>
        depositMarginInstruction({ ...who, phoenix, amount }),
      ),
      unless("withdrawMargin", null, () => withdrawMarginInstruction({ ...who, phoenix, amount })),
      ...venues.markets.map(
        (market): Asked => ({
          operation: "placeOrder",
          market: market.orderbook,
          instruction: placeOrderInstruction({ ...who, phoenix, market, order: UNREACHED_ORDER }),
        }),
      ),
      ownerUsdc === null
        ? { operation: "withdrawTokens", reason: "the owner has no associated USDC account" }
        : unless("withdrawTokens", short("USDC", idle.usdc), () =>
            withdrawTokensInstruction({
              ...who,
              source: phoenix.usdcTokenAccount,
              destination: ownerUsdc,
              amount,
            }),
          ),
    ];
  }

  /** Simulates the operation's transaction as the owner would send it. */
  private async ask(reading: Reading, probe: Asked): Promise<Outcome> {
    const simulation = await this.options.chain.simulate({
      payer: reading.owner,
      instructions: [probe.instruction],
    });
    const outcome = judge(probe.operation, simulation);
    return probe.market === undefined ? outcome : { ...outcome, market: probe.market };
  }

  /**
   * Each operation's state as metrics, one series a state, 1 for the one it is in, and its
   * rounds in a row broken, which the rules read. A break is an alert when it begins. A round
   * that skips an operation leaves its rounds broken as they were: a skip shows nothing.
   */
  private export(outcomes: ReadonlyMap<CanaryOperation, Outcome>): void {
    const { metrics, log } = this.options;
    for (const operation of CANARY_OPERATIONS) {
      const outcome = outcomes.get(operation) ?? { state: "skipped", reason: "not probed" };
      for (const state of CANARY_STATES) {
        metrics.canaryOperation.set(state === outcome.state ? 1 : 0, { operation, state });
      }
      const before = this.#states.get(operation);
      const failing = this.#broken.get(operation) ?? 0;
      const rounds =
        outcome.state === "broken" ? failing + 1 : outcome.state === "skipped" ? failing : 0;
      this.#states.set(operation, outcome.state);
      this.#broken.set(operation, rounds);
      metrics.canaryBrokenRounds.set(rounds, { operation });
      const fields: Fields = {
        account: this.#account,
        operation,
        exit: EXIT_OPERATIONS.includes(operation),
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        ...(outcome.market === undefined ? {} : { market: outcome.market }),
      };
      if (outcome.state === "broken" && failing === 0) {
        metrics.alerts.inc({ kind: "canary" });
        log.alert("an owner's operation fails on the canary", { kind: "canary", ...fields });
      } else if (failing > 0 && rounds === 0) {
        log.info("an owner's operation no longer fails on the canary", {
          ...fields,
          state: outcome.state,
        });
      } else if (
        outcome.state !== before &&
        (outcome.state === "refused" || outcome.state === "skipped")
      ) {
        log.info("an owner's operation does not run on the canary", {
          ...fields,
          state: outcome.state,
          ...(rounds === 0 ? {} : { brokenRounds: rounds }),
        });
      }
    }
    metrics.canaryRounds.inc();
  }
}

/** The probe of `operation`, or its skip if there is a `reason` it cannot run now. */
function unless(
  operation: CanaryOperation,
  reason: string | null,
  instruction: () => Instruction,
): Probe {
  return reason === null ? { operation, instruction: instruction() } : { operation, reason };
}

/**
 * The receipts `amount` of the reserve's liquidity is worth, at its rate when it was read: what
 * klend would add for a deposit of `amount`, and what the probe withdraws. A share of its
 * collateral tokens as `amount` is of its liquidity, rounded down; without either, klend's
 * first rate, one for one.
 */
export function receiptsFor(
  reserve: Pick<KaminoReserve, "totalSupplySf" | "collateralMintTotalSupply">,
  amount: bigint,
): bigint {
  const { totalSupplySf, collateralMintTotalSupply } = reserve;
  return totalSupplySf === 0n || collateralMintTotalSupply === 0n
    ? amount
    : (amount * (collateralMintTotalSupply << 60n)) / totalSupplySf;
}

/** What a token account holds: nothing if it does not exist. */
function held(stored: Stored | null | undefined): bigint {
  return stored === null || stored === undefined ? 0n : amountOf(stored.data);
}

/** `decode()`, or {@link CanaryUnreadable} naming `what` if it throws. */
function unreadable<T>(what: string, decode: () => T): T {
  try {
    return decode();
  } catch (error) {
    throw new CanaryUnreadable(`${what} was not decoded: ${describe(error)}`);
  }
}
