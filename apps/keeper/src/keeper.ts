/**
 * The keeper's loop (ADR 0012): what it follows, when it looks at each account, in what
 * order, and what it does with the program's answers.
 *
 * Every tick it takes the accounts that are due, reads them again, and checks them, the most
 * urgent first. A check applies settings that are due, asks the program about the remedies of
 * an account in `Protect`, and runs a withdrawal's second step. The chain is the only state
 * that matters: what is kept here is rebuilt, or harmlessly reset, by a restart.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  type AutopilotWithdrawal,
  applySettingsInstruction,
  type BallastAccount,
  compile,
  consumeWithdrawQueueInstruction,
  decodeBallastAccount,
  decodeKaminoReserve,
  type KaminoReserve,
  PHOENIX_USDC_MINT,
  type Simulation,
  uncrossCrankInstruction,
} from "@ballast/sdk";
import type { Address, AddressesByLookupTableAddress, Instruction, Signature } from "@solana/kit";
import { type Chain, SIMULATION_LIFETIME } from "./chain.js";
import type { Config } from "./config.js";
import {
  type Executor,
  MAX_TRANSACTION_SIZE,
  PRICE_INSTRUCTION_SIZE,
  type Sent,
  type Signer,
} from "./executor.js";
import type { Log } from "./log.js";
import type { AlertKind, KeeperMetrics } from "./metrics.js";
import { answerOf, describe, probe, type Verdict } from "./probe.js";
import {
  associatedAccounts,
  finishInstruction,
  missingAccountCreates,
  type RemedyName,
  remedyInstruction,
  resolveVenues,
  type Venues,
  venueConfigs,
} from "./remedies.js";
import { finishStep, payoutAccount } from "./withdrawal.js";

/** Where an account stands, as the keeper last found it. */
export type Outcome =
  | { readonly kind: "new" }
  /**
   * A venue is not open, or its reserves were not read: no remedies, but settings and
   * withdrawals.
   */
  | { readonly kind: "notProtected" }
  | { readonly kind: "inBand" }
  | { readonly kind: "sent"; readonly what: string }
  | { readonly kind: "landed"; readonly what: string; readonly signature: Signature }
  /** It landed and failed: the state changed between the simulation and the send. */
  | { readonly kind: "failed"; readonly what: string; readonly reason: string }
  | { readonly kind: "expired"; readonly what: string }
  | { readonly kind: "unsent"; readonly what: string; readonly reason: string }
  /** The rule names an action no instruction runs: the owner is told (ADR 0009). */
  | { readonly kind: "noInstruction" }
  /** The rule names `remedy`, which waits on a pending withdrawal. */
  | { readonly kind: "waiting"; readonly remedy: RemedyName }
  /** A withdrawal's payout is still in Phoenix's queue. */
  | { readonly kind: "queued" }
  /** A withdrawal's payout was missed, and its window is open. */
  | { readonly kind: "windowOpen" }
  /** The mode in force is not `Protect`: no remedies, but settings and withdrawals. */
  | { readonly kind: "off" }
  /** A remedy or the withdrawal's second step fails otherwise: a broken venue integration. */
  | { readonly kind: "broken"; readonly what: string; readonly reason: string }
  /** The keeper created this account's token accounts as often as a day allows (review A-4). */
  | { readonly kind: "rentBudgetSpent" }
  /** No provider answered. */
  | { readonly kind: "unreachable"; readonly reason: string };

/** What the keeper knows of one account. */
interface Tracked {
  readonly address: Address;
  account: BallastAccount | null;
  venues: Venues | null;
  /** The reserves' version the venues were resolved with. */
  venuesOf: number;
  /** Which of its associated token accounts exist. */
  existing: ReadonlySet<Address>;
  /** When its remedies are next asked about. */
  checkAt: number;
  /** When its withdrawal's second step next runs, while it has a record. */
  finishAt: number;
  /** When its due settings are next applied. */
  applyAt: number;
  /** A transaction of its is waiting to land. */
  inFlight: boolean;
  outcome: Outcome;
  since: number;
  /** Since when it has needed something done, while it does. */
  outOfBandSince: number | null;
  /** Since when a remedy of its has waited on a pending withdrawal, while one does. */
  waitingSince: number | null;
  lastChecked: number;
  /** The remedy it needed last, asked about first. */
  hint: RemedyName | undefined;
  /** Token accounts the keeper created for it on `day` (UTC days since the epoch). */
  rent: { day: number; created: number };
}

/** An account's state as the status endpoint gives it (ADR 0012, "What the owner hears"). */
export interface AccountStatus {
  readonly account: Address;
  readonly outcome: Outcome["kind"];
  readonly detail: Readonly<Record<string, string>>;
  /** Since when the outcome has been of its kind: a new kind starts it again. */
  readonly since: string;
  /**
   * Since when the account has needed something done, while it does; `null` in band, off or
   * without a venue. Rounds of uncross cranks and the reduction they prepare keep it: it is
   * the episode a notice is given once for (part B's B13.4).
   */
  readonly outOfBandSince: string | null;
  readonly checkedAt: string | null;
}

export interface Health {
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly accounts: number;
  readonly oldestCheckSeconds: number;
  readonly balanceLamports: string | null;
}

export interface KeeperOptions {
  readonly chain: Chain;
  readonly executor: Executor;
  readonly signer: Signer;
  readonly config: Config;
  readonly metrics: KeeperMetrics;
  readonly log: Log;
  readonly now: () => number;
}

const DAY = 86_400_000;
/** The same alert about the same account is raised at most this often. */
const ALERT_EVERY = 600_000;
/** How often the key's balance is read. */
const BALANCE_EVERY = 60_000;

/**
 * What the keeper sends to uncross a pinned market's book (T-87): it prepares a reduction, and
 * does not end the time an account is out of band.
 */
const UNCROSS = "uncross";

/** A transaction to send: instructions a simulation ran, and the compute units it used. */
interface Planned {
  readonly instructions: readonly Instruction[];
  readonly units: number;
}

const URGENCY: Readonly<Record<RemedyName, number>> = {
  topUpTrading: 1,
  reduceTrading: 1,
  repayLending: 2,
  returnExcess: 3,
};

export class Keeper {
  readonly #tracked = new Map<Address, Tracked>();
  readonly #reserves = new Map<Address, KaminoReserve>();
  #reservesVersion = 0;
  #tables: AddressesByLookupTableAddress = {};
  #discoverAt = 0;
  #balanceAt = 0;
  #balance: bigint | null = null;
  #started = false;
  readonly #alerted = new Map<string, number>();
  readonly #sending = new Set<Promise<void>>();

  constructor(private readonly options: KeeperOptions) {}

  /** The lookup tables transactions are compiled with. */
  get lookupTables(): AddressesByLookupTableAddress {
    return this.#tables;
  }

  /** Looks at what is due and acts on it. Throws nothing: failures are logged and kept. */
  async tick(): Promise<void> {
    try {
      await this.step();
    } finally {
      // Whatever the step did: a keeper that cannot read is seen falling behind (plan 11.2).
      this.gauges();
    }
  }

  private async step(): Promise<void> {
    const { metrics, config } = this.options;
    const now = this.options.now();
    metrics.ticks.inc();
    if (now >= this.#discoverAt) {
      try {
        await this.discover();
        this.#discoverAt = now + config.intervals.discover;
        this.#started = true;
      } catch (error) {
        // Tried again soon, not every tick: a provider that is down is not asked in a loop.
        this.#discoverAt = now + config.intervals.due;
        this.options.log.error("the program's accounts were not listed", {
          error: describe(error),
        });
      }
    }
    if (!this.#started) {
      return;
    }
    if (now >= this.#balanceAt) {
      try {
        await this.readBalance();
        this.#balanceAt = now + BALANCE_EVERY;
      } catch (error) {
        this.#balanceAt = now + config.intervals.due;
        this.options.log.warn("the key's balance was not read", { error: describe(error) });
      }
    }
    const due = [...this.#tracked.values()].filter(
      (tracked) => !tracked.inFlight && this.nextAt(tracked) <= now,
    );
    if (due.length > 0) {
      try {
        await this.refresh(due);
      } catch (error) {
        this.options.log.error("accounts were not read", { error: describe(error) });
        return;
      }
      const ordered = due
        .filter((tracked) => this.#tracked.has(tracked.address))
        .sort((a, b) => urgency(a) - urgency(b) || this.nextAt(a) - this.nextAt(b));
      await limited(ordered, config.limits.maxProbes, (tracked) => this.check(tracked));
    }
  }

  /** Resolves once every transaction sent so far has landed, failed or expired. */
  async settled(): Promise<void> {
    while (this.#sending.size > 0) {
      await Promise.all([...this.#sending]);
    }
  }

  /** The account's state, or `undefined` if the keeper does not follow it. */
  status(address: Address): AccountStatus | undefined {
    const tracked = this.#tracked.get(address);
    if (tracked === undefined) {
      return undefined;
    }
    const { kind, ...detail } = tracked.outcome;
    return {
      account: address,
      outcome: kind,
      detail: Object.fromEntries(Object.entries(detail).map(([k, v]) => [k, String(v)])),
      since: new Date(tracked.since).toISOString(),
      outOfBandSince:
        tracked.outOfBandSince === null ? null : new Date(tracked.outOfBandSince).toISOString(),
      checkedAt: tracked.lastChecked === 0 ? null : new Date(tracked.lastChecked).toISOString(),
    };
  }

  /** What `/health` answers (ADR 0012, "Observability"). */
  health(): Health {
    const { config } = this.options;
    const reasons: string[] = [];
    const oldest = this.oldestCheck();
    if (!this.#started) {
      reasons.push("the program's accounts were not listed yet");
    }
    if (oldest > (2 * config.intervals.check) / 1_000) {
      reasons.push(`an account was last checked ${Math.round(oldest)} s ago`);
    }
    if (this.#balance !== null && this.#balance < config.alerts.minBalance) {
      reasons.push(`the key holds ${this.#balance} lamports`);
    }
    return {
      ok: reasons.length === 0,
      reasons,
      accounts: this.#tracked.size,
      oldestCheckSeconds: Math.round(oldest),
      balanceLamports: this.#balance === null ? null : this.#balance.toString(),
    };
  }

  /** Lists the program's accounts, reads the reserves they pin, and the lookup table. */
  private async discover(): Promise<void> {
    const { chain, config } = this.options;
    const found = await chain.discover();
    const now = this.options.now();
    for (const { address, data } of found) {
      if (!this.#tracked.has(address)) {
        this.#tracked.set(address, fresh(address, now));
      }
      const tracked = this.#tracked.get(address);
      if (tracked !== undefined) {
        tracked.account = this.decode(address, data);
      }
    }
    const reserves = [
      ...new Set(
        [...this.#tracked.values()].flatMap((tracked) => {
          const configs = tracked.account === null ? null : venueConfigs(tracked.account);
          return configs === null
            ? []
            : [configs.kamino.collateralReserve, configs.kamino.debtReserve];
        }),
      ),
    ];
    const stored = await chain.read(reserves);
    reserves.forEach((address, i) => {
      const reserve = stored[i];
      if (reserve !== null && reserve !== undefined) {
        try {
          this.#reserves.set(address, decodeKaminoReserve(reserve.data));
        } catch (error) {
          this.options.log.error("a reserve was not read", {
            reserve: address,
            error: describe(error),
          });
        }
      }
    });
    this.#reservesVersion += 1;
    this.#tables =
      config.lookupTable === null
        ? {}
        : { [config.lookupTable]: await chain.lookupTable(config.lookupTable) };
    this.options.log.info("accounts listed", {
      accounts: this.#tracked.size,
      reserves: this.#reserves.size,
    });
  }

  private async readBalance(): Promise<void> {
    const { chain, signer, config, metrics } = this.options;
    this.#balance = await chain.balance(signer.address);
    metrics.balance.set(Number(this.#balance));
    if (this.#balance < config.alerts.minBalance) {
      this.alert("lowBalance", null, "the keeper's key is low on SOL", {
        lamports: this.#balance,
      });
    }
  }

  /** Reads the due accounts again, with their associated token accounts. */
  private async refresh(due: readonly Tracked[]): Promise<void> {
    const { chain, config } = this.options;
    const stored = await chain.read(due.map((tracked) => tracked.address));
    due.forEach((tracked, i) => {
      const found = stored[i];
      if (found === null || found === undefined || found.owner !== config.programAddress) {
        // Closed: it no longer exists, or it is no longer the program's.
        this.#tracked.delete(tracked.address);
        return;
      }
      tracked.account = this.decode(tracked.address, found.data);
    });
    const live = due.filter((tracked) => this.#tracked.has(tracked.address));
    await Promise.all(
      live.map(async (tracked) => {
        if (
          tracked.account !== null &&
          (tracked.venues === null || tracked.venuesOf !== this.#reservesVersion)
        ) {
          tracked.venues = await resolveVenues(tracked.address, tracked.account, this.#reserves);
          tracked.venuesOf = this.#reservesVersion;
        }
      }),
    );
    const associated = live.flatMap((tracked) =>
      tracked.venues === null ? [] : associatedAccounts(tracked.venues).map((a) => a.address),
    );
    const existing = await chain.existing(associated);
    for (const tracked of live) {
      tracked.existing = existing;
    }
  }

  private decode(address: Address, data: Uint8Array): BallastAccount | null {
    try {
      return decodeBallastAccount(data);
    } catch (error) {
      // A layout this keeper does not read: a newer program. Nothing is sent for it.
      this.alert("unreadable", address, "an account was not decoded", { error: describe(error) });
      return null;
    }
  }

  /** When the account is next due: its settings, its remedies or its withdrawal. */
  private nextAt(tracked: Tracked): number {
    return Math.min(tracked.checkAt, tracked.finishAt, tracked.applyAt);
  }

  private async check(tracked: Tracked): Promise<void> {
    const { config } = this.options;
    const now = this.options.now();
    const account = tracked.account;
    if (account === null || tracked.inFlight) {
      tracked.checkAt = now + config.intervals.check;
      return;
    }
    tracked.lastChecked = now;
    try {
      if (account.pending === null) {
        tracked.applyAt = Number.POSITIVE_INFINITY;
      } else {
        const dueAt = Number(account.pending.effectiveAt) * 1_000;
        if (!Number.isFinite(tracked.applyAt) || tracked.applyAt < dueAt) {
          tracked.applyAt = dueAt;
        }
        if (tracked.applyAt <= now && (await this.applySettings(tracked))) {
          return;
        }
      }
      if (tracked.checkAt <= now && (await this.remedies(tracked, account))) {
        return;
      }
      if (account.withdrawal === null) {
        tracked.finishAt = Number.POSITIVE_INFINITY;
      } else {
        if (!Number.isFinite(tracked.finishAt)) {
          // A record the keeper did not see appear: its second step runs now.
          tracked.finishAt = now;
        }
        if (tracked.finishAt <= now) {
          await this.finish(tracked, account.withdrawal);
        }
      }
    } catch (error) {
      // The pool tried every provider: the account stays due.
      this.record(tracked, { kind: "unreachable", reason: describe(error) });
      tracked.checkAt = Math.min(tracked.checkAt, now + config.intervals.due);
      this.options.log.warn("an account was not checked", {
        account: tracked.address,
        error: describe(error),
      });
    }
  }

  /** Applies settings whose delay has passed: the owner's change, scheduled through it. */
  private async applySettings(tracked: Tracked): Promise<boolean> {
    const { config } = this.options;
    const now = this.options.now();
    const instructions = [applySettingsInstruction({ account: tracked.address })];
    const answer = answerOf(await this.simulate(instructions));
    if (answer.kind === "runs") {
      tracked.applyAt = now + config.intervals.due;
      return this.send(tracked, "applySettings", [{ instructions, units: answer.units }]);
    }
    // Not due by the chain's clock yet, or applied since the account was read.
    tracked.applyAt = now + config.intervals.due;
    if (
      answer.kind === "failed" ||
      (answer.error !== "SettingsNotDue" && answer.error !== "NoPendingSettings")
    ) {
      this.options.log.warn("settings were not applied", {
        account: tracked.address,
        reason: answer.kind === "failed" ? answer.reason : answer.error,
      });
    }
    return false;
  }

  /** Asks the program about the account's remedies, and acts on its answer. */
  private async remedies(tracked: Tracked, account: BallastAccount): Promise<boolean> {
    const { config, signer } = this.options;
    const now = this.options.now();
    const venues = tracked.venues;
    if (account.settings.mode !== "protect" || venues === null) {
      // No remedies: the mode is not `Protect`, or a venue is not open.
      this.record(
        tracked,
        account.settings.mode !== "protect" ? { kind: "off" } : { kind: "notProtected" },
      );
      tracked.checkAt = now + config.intervals.check;
      tracked.outOfBandSince = null;
      tracked.waitingSince = null;
      return false;
    }
    const transaction = (remedy: RemedyName): Instruction[] => {
      const instruction = remedyInstruction(remedy, signer.address, tracked.address, venues);
      return [
        ...missingAccountCreates(
          signer.address,
          tracked.address,
          venues,
          [instruction],
          tracked.existing,
        ),
        instruction,
      ];
    };
    const verdict = await probe({
      transaction,
      simulate: (instructions) => this.simulate(instructions),
      first: tracked.hint,
    });
    if (verdict.kind === "outOfCompute" && verdict.remedy === "reduceTrading") {
      return this.uncross(tracked, venues, verdict.reason);
    }
    return this.act(tracked, verdict);
  }

  /**
   * A reduction ran out of compute: the pinned markets' books are crossed deeper than a
   * transaction pays to match (T-87; ADR 0012, "a crossed book"). Simulates Phoenix's uncross
   * crank for each pinned market and sends each that runs in a transaction of its own; once
   * they land, the program is asked again. A crank on a book that is not crossed matches
   * nothing: sending one for every market costs fees, not time.
   */
  private async uncross(tracked: Tracked, venues: Venues, reason: string): Promise<boolean> {
    const { config, log } = this.options;
    const now = this.options.now();
    tracked.checkAt = now + config.intervals.check;
    tracked.hint = "reduceTrading";
    tracked.outOfBandSince ??= now;
    tracked.waitingSince = null;
    this.alertIfLong(tracked, "outOfBand", "an account stays out of band");
    const planned: Planned[] = [];
    const refused: string[] = [];
    for (const market of venues.markets) {
      const instructions = [uncrossCrankInstruction(market)];
      const answer = answerOf(await this.simulate(instructions));
      if (answer.kind === "runs") {
        planned.push({ instructions, units: answer.units });
      } else {
        refused.push(
          `${market.orderbook}: ${answer.kind === "refused" ? answer.error : answer.reason}`,
        );
      }
    }
    if (planned.length === 0) {
      tracked.checkAt = now + config.intervals.due;
      const why = `reduceTrading ran out of compute (${reason}), and no pinned market's uncross crank runs: ${refused.join("; ")}`;
      this.record(tracked, { kind: "broken", what: "reduceTrading", reason: why });
      this.alert("broken", tracked.address, "a remedy fails in simulation", {
        remedy: "reduceTrading",
        reason: why,
      });
      return false;
    }
    log.info("a reduction ran out of compute: uncrossing the pinned markets' books", {
      account: tracked.address,
      reason,
      cranks: planned.length,
      ...(refused.length === 0 ? {} : { refused: refused.join("; ") }),
    });
    return this.send(tracked, UNCROSS, planned);
  }

  private act(tracked: Tracked, verdict: Verdict): boolean {
    const { config } = this.options;
    const now = this.options.now();
    tracked.checkAt = now + config.intervals.check;
    switch (verdict.kind) {
      case "send":
        tracked.hint = verdict.remedy;
        tracked.outOfBandSince ??= now;
        tracked.waitingSince = null;
        this.alertIfLong(tracked, "outOfBand", "an account stays out of band");
        return this.send(tracked, verdict.remedy, [
          { instructions: verdict.instructions, units: verdict.units },
        ]);
      case "inBand":
        tracked.hint = undefined;
        tracked.outOfBandSince = null;
        tracked.waitingSince = null;
        this.record(tracked, { kind: "inBand" });
        return false;
      case "off":
        tracked.outOfBandSince = null;
        this.record(tracked, { kind: "off" });
        return false;
      case "noInstruction":
        tracked.hint = undefined;
        tracked.outOfBandSince ??= now;
        this.record(tracked, { kind: "noInstruction" });
        this.alertIfLong(tracked, "noInstruction", "the rule names an action no instruction runs");
        return false;
      case "waiting":
        tracked.hint = verdict.remedy;
        tracked.outOfBandSince ??= now;
        tracked.waitingSince ??= now;
        // The withdrawal's second step runs now: it is what the remedy waits for.
        tracked.finishAt = Math.min(tracked.finishAt, now);
        this.record(tracked, { kind: "waiting", remedy: verdict.remedy });
        if (now - tracked.waitingSince >= config.alerts.pendingAfter) {
          this.alert("waiting", tracked.address, "a remedy waits on a pending withdrawal", {
            remedy: verdict.remedy,
          });
        }
        return false;
      // Only a reduction sends orders, which a crossed book makes heavy: another remedy short
      // of compute is broken.
      case "outOfCompute":
      case "broken":
        tracked.hint = verdict.remedy;
        tracked.outOfBandSince ??= now;
        tracked.checkAt = now + config.intervals.due;
        this.record(tracked, { kind: "broken", what: verdict.remedy, reason: verdict.reason });
        this.alert("broken", tracked.address, "a remedy fails in simulation", {
          remedy: verdict.remedy,
          reason: verdict.reason,
        });
        return false;
    }
  }

  /** The withdrawal's second step, for an account with a record. */
  private async finish(tracked: Tracked, record: AutopilotWithdrawal): Promise<void> {
    const { chain, config, signer } = this.options;
    const now = this.options.now();
    tracked.finishAt = now + config.intervals.pending;
    const venues = tracked.venues;
    if (venues === null) {
      // Its venues cannot be named: an account whose configuration this keeper does not read.
      this.record(tracked, {
        kind: "broken",
        what: "finishWithdrawal",
        reason: "venues not known",
      });
      return;
    }
    const associated = venues.phoenix.phoenixUsdcTokenAccount;
    const holdings = await chain.tokenAccounts(tracked.address, PHOENIX_USDC_MINT);
    const withCreates = (instructions: Instruction[]) => [
      ...missingAccountCreates(
        signer.address,
        tracked.address,
        venues,
        instructions,
        tracked.existing,
      ),
      ...instructions,
    ];
    const verdict = await finishStep({
      simulate: (instructions) => this.simulate(instructions),
      payout: payoutAccount(record, holdings, associated),
      finish: (payout) =>
        withCreates([finishInstruction(signer.address, tracked.address, venues, payout)]),
      crankAndFinish: () =>
        withCreates([
          consumeWithdrawQueueInstruction(tracked.address, venues.phoenix),
          finishInstruction(signer.address, tracked.address, venues, associated),
        ]),
    });
    switch (verdict.kind) {
      case "send":
        await this.send(tracked, verdict.crank ? "crankAndFinishWithdrawal" : "finishWithdrawal", [
          { instructions: verdict.instructions, units: verdict.units },
        ]);
        return;
      case "queued":
        this.record(tracked, { kind: "queued" });
        return;
      case "windowOpen":
        this.record(tracked, { kind: "windowOpen" });
        return;
      case "none":
        tracked.finishAt = Number.POSITIVE_INFINITY;
        return;
      case "broken":
        this.record(tracked, { kind: "broken", what: "finishWithdrawal", reason: verdict.reason });
        this.alert("broken", tracked.address, "finishing a withdrawal fails in simulation", {
          reason: verdict.reason,
        });
        return;
    }
  }

  /**
   * Simulates `instructions` as the keeper would send them. A transaction too large to send
   * is not asked about: it fails here, as a lookup table without the addresses it needs.
   */
  private async simulate(instructions: readonly Instruction[]): Promise<Simulation> {
    const { chain, signer, metrics } = this.options;
    const plan = { payer: signer.address, instructions, lookupTables: this.#tables };
    // What is sent also sets a priority fee.
    const size =
      compile({ ...plan, lifetime: SIMULATION_LIFETIME }).length + PRICE_INSTRUCTION_SIZE;
    const simulation: Simulation =
      size > MAX_TRANSACTION_SIZE
        ? {
            ok: false,
            error: `${size} bytes: more than a transaction holds`,
            programError: undefined,
            logs: [],
          }
        : await chain.simulate(plan);
    const answer = answerOf(simulation);
    metrics.simulations.inc({ answer: answer.kind === "refused" ? answer.error : answer.kind });
    return simulation;
  }

  /**
   * Sends `transactions` for the account, side by side, unless too many transactions wait or
   * its token accounts were created as often as a day allows. Returns whether it sent.
   */
  private send(tracked: Tracked, what: string, transactions: readonly Planned[]): boolean {
    const { config, executor, metrics, log } = this.options;
    const now = this.options.now();
    if (executor.inFlight + transactions.length > config.limits.maxInFlight) {
      // It stays due: the next tick asks again.
      tracked.checkAt = now;
      this.record(tracked, {
        kind: "unsent",
        what,
        reason: `${executor.inFlight} transactions wait to land: it is sent when one has`,
      });
      return false;
    }
    const creates = transactions
      .flatMap(({ instructions }) => instructions)
      .filter(
        (instruction) => instruction.programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      ).length;
    const day = Math.floor(now / DAY);
    if (tracked.rent.day !== day) {
      tracked.rent = { day, created: 0 };
    }
    if (creates > 0 && tracked.rent.created + creates > config.limits.rentBudget) {
      this.record(tracked, { kind: "rentBudgetSpent" });
      this.alert("rentBudget", tracked.address, "the account's token accounts keep being closed");
      return false;
    }
    tracked.rent.created += creates;
    if (creates > 0) {
      metrics.rentCreations.inc({}, creates);
    }
    tracked.inFlight = true;
    this.record(tracked, { kind: "sent", what });
    const dueSince = tracked.outOfBandSince ?? now;
    const sending = Promise.all(
      transactions.map(({ instructions, units }) => executor.execute(instructions, units)),
    )
      .then((sent) => this.landed(tracked, what, sent, dueSince))
      .catch((error: unknown) => {
        tracked.inFlight = false;
        log.error("a send ended unexpectedly", {
          account: tracked.address,
          error: describe(error),
        });
      })
      .finally(() => {
        this.#sending.delete(sending);
      });
    this.#sending.add(sending);
    return true;
  }

  /**
   * How the account's transactions ended. Each is counted and logged; the account's outcome is
   * the first that did not land, or the last if all did.
   */
  private landed(tracked: Tracked, what: string, sents: readonly Sent[], dueSince: number): void {
    const { metrics, config } = this.options;
    const now = this.options.now();
    tracked.inFlight = false;
    for (const sent of sents) {
      metrics.transactions.inc({ what, status: sent.status });
    }
    const sent = sents.find(({ status }) => status !== "confirmed") ?? sents.at(-1);
    if (sent === undefined) {
      return;
    }
    // Whatever happened, the program is asked again at once: it decides afresh. A remedy
    // may have left a withdrawal's record, or a finish cleared one: the next check reads it.
    tracked.checkAt = sent.status === "unsent" ? now + config.intervals.due : now;
    tracked.finishAt = tracked.checkAt;
    for (const other of sents) {
      if (other !== sent) {
        this.ended(tracked, what, other, dueSince);
      }
    }
    this.ended(tracked, what, sent, dueSince);
  }

  /** Records and logs how one of the account's transactions ended. */
  private ended(tracked: Tracked, what: string, sent: Sent, dueSince: number): void {
    const { metrics, log } = this.options;
    const now = this.options.now();
    switch (sent.status) {
      case "confirmed":
        // An uncross prepares the reduction: the time to it is observed when that lands.
        if (what !== UNCROSS) {
          metrics.dueToLanded.observe((now - dueSince) / 1_000, { what });
        }
        this.record(tracked, { kind: "landed", what, signature: sent.signature });
        log.info("landed", { account: tracked.address, what, signature: sent.signature });
        return;
      case "failed":
        this.record(tracked, { kind: "failed", what, reason: describe(sent.error) });
        log.warn("landed and failed", {
          account: tracked.address,
          what,
          signature: sent.signature,
          error: sent.programError?.name ?? describe(sent.error),
        });
        return;
      case "expired":
        this.record(tracked, { kind: "expired", what });
        log.warn("expired", { account: tracked.address, what, signature: sent.signature });
        return;
      case "unsent":
        this.record(tracked, { kind: "unsent", what, reason: sent.reason });
        log.warn("not sent", { account: tracked.address, what, reason: sent.reason });
        return;
      case "lost":
        this.record(tracked, { kind: "unreachable", reason: sent.reason });
        log.warn("sent, and its fate not read", {
          account: tracked.address,
          what,
          signature: sent.signature,
        });
        return;
    }
  }

  private record(tracked: Tracked, outcome: Outcome): void {
    if (tracked.outcome.kind !== outcome.kind) {
      tracked.since = this.options.now();
    }
    tracked.outcome = outcome;
  }

  private alertIfLong(tracked: Tracked, kind: AlertKind, message: string): void {
    const since = tracked.outOfBandSince;
    if (since !== null && this.options.now() - since >= this.options.config.alerts.dueAfter) {
      this.alert(kind, tracked.address, message);
    }
  }

  /** Raises an alert, at most once every ten minutes for the same kind and account. */
  private alert(
    kind: AlertKind,
    account: Address | null,
    message: string,
    fields: Readonly<Record<string, unknown>> = {},
  ): void {
    const now = this.options.now();
    const key = `${kind}:${account ?? ""}`;
    const last = this.#alerted.get(key);
    if (last !== undefined && now - last < ALERT_EVERY) {
      return;
    }
    this.#alerted.set(key, now);
    this.options.metrics.alerts.inc({ kind });
    this.options.log.alert(message, { kind, ...(account === null ? {} : { account }), ...fields });
  }

  private oldestCheck(): number {
    const now = this.options.now();
    let oldest = 0;
    for (const tracked of this.#tracked.values()) {
      const checked = tracked.lastChecked === 0 ? tracked.since : tracked.lastChecked;
      oldest = Math.max(oldest, (now - checked) / 1_000);
    }
    return oldest;
  }

  private gauges(): void {
    const { metrics } = this.options;
    const counts = new Map<string, number>();
    for (const tracked of this.#tracked.values()) {
      counts.set(tracked.outcome.kind, (counts.get(tracked.outcome.kind) ?? 0) + 1);
    }
    for (const kind of OUTCOMES) {
      metrics.accounts.set(counts.get(kind) ?? 0, { state: kind });
    }
    metrics.oldestCheck.set(this.oldestCheck());
    metrics.healthy.set(this.health().ok ? 1 : 0);
  }
}

const OUTCOMES: readonly Outcome["kind"][] = [
  "new",
  "notProtected",
  "inBand",
  "sent",
  "landed",
  "failed",
  "expired",
  "unsent",
  "noInstruction",
  "waiting",
  "queued",
  "windowOpen",
  "off",
  "broken",
  "rentBudgetSpent",
  "unreachable",
];

function fresh(address: Address, now: number): Tracked {
  return {
    address,
    account: null,
    venues: null,
    venuesOf: -1,
    existing: new Set(),
    checkAt: now,
    finishAt: now,
    applyAt: now,
    inFlight: false,
    outcome: { kind: "new" },
    since: now,
    outOfBandSince: null,
    waitingSince: null,
    lastChecked: 0,
    hint: undefined,
    rent: { day: 0, created: 0 },
  };
}

/**
 * Most urgent first (ADR 0012, "In a crash, the most urgent account goes first"): a record
 * whose payout window runs, then what keeps the trader from liquidation, then lending's
 * repayment, then the return of excess.
 */
function urgency(tracked: Tracked): number {
  if (tracked.account?.withdrawal?.unpaidSince != null) {
    return 0;
  }
  if (tracked.hint !== undefined) {
    return URGENCY[tracked.hint];
  }
  return tracked.account?.withdrawal != null ? 2 : 4;
}

/** Runs `work` on each item, at most `limit` at once, in their order. */
async function limited<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) {
        await work(item);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
