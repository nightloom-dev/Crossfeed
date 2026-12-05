/**
 * An account's derived data (ADR 0017, "Derived data"): its events, in one view, folded
 * into its summary and its lists of settings, protections and withdrawals.
 *
 * A pure function of the events kept: the order they were fetched in, a rebuild and a
 * repeat give the same result. One event per `seq` counts (ADR 0005: the key is the
 * account and `seq`, and the finalized version wins).
 */
import { type BallastEvent, INSTRUCTION_TAG } from "@ballast/sdk";
import type { Jsonified } from "./json.js";
import type { Commitment, DerivedRows, EventRow, RecordKind, View } from "./store.js";

/**
 * The version of the rules below. A store derived by other rules is derived again from its
 * events when the indexer starts: no transaction is fetched again.
 */
export const DERIVATION_VERSION = "1";

/** An event as the store keeps it. */
export type StoredEvent = Jsonified<BallastEvent>;
type Of<N extends StoredEvent["name"]> = Extract<StoredEvent, { name: N }>;
export type Portfolio = Of<"Protected">["before"];
export type LendingHealth = Portfolio["lending"];
export type TradingHealth = Portfolio["trading"];
export type Settings = Of<"SettingsChanged">["settings"];

/** The remedies by their instruction's tag (ADR 0009). */
export const REMEDIES = {
  [INSTRUCTION_TAG.topUpTrading]: "topUpTrading",
  [INSTRUCTION_TAG.repayLending]: "repayLending",
  [INSTRUCTION_TAG.returnExcess]: "returnExcess",
  [INSTRUCTION_TAG.reduceTrading]: "reduceTrading",
} as const;
export type RemedyName = (typeof REMEDIES)[keyof typeof REMEDIES];

/**
 * The remedies that answer a venue in danger. `return_excess` moves margin above the band's
 * maximum: nothing was at risk, so it is no protection against a liquidation.
 */
const PROTECTIVE: ReadonlySet<RemedyName | number> = new Set<RemedyName>([
  "topUpTrading",
  "repayLending",
  "reduceTrading",
]);

/**
 * Two protections of an account at most this far apart, in seconds, answer the same move of
 * the market: one episode (ADR 0017, assumption A1). The keeper checks every account at
 * least once a minute and a reduction may take several steps; an hour leaves room for both.
 */
export const EPISODE_GAP_SECONDS = 3_600n;

/** Where an event landed. */
export interface Ref {
  readonly seq: string;
  readonly signature: string;
  readonly slot: string;
  /** The Unix time the program's rules used (the event's own clock). */
  readonly time: string;
  readonly commitment: Commitment;
}

export interface EventRecord {
  readonly seq: string;
  readonly signature: string;
  readonly slot: string;
  /** When the block was produced, by the node; `null` if it did not say. */
  readonly blockTime: string | null;
  readonly commitment: Commitment;
  readonly event: StoredEvent;
}

export interface SettingsRecord extends Ref {
  readonly change: Of<"SettingsChanged">["change"];
  readonly effectiveAt: string;
  readonly settings: Settings;
}

export interface ProtectionRecord extends Ref {
  readonly remedy: RemedyName | number;
  readonly caller: string;
  readonly amount: string;
  readonly fractionBps: number;
  readonly queued: boolean;
  readonly before: Portfolio;
  readonly after: Portfolio;
}

/**
 * Where an autopilot's withdrawal from the trading venue stands (ADR 0009): `pending` while
 * Phoenix holds it in its queue, `missed` once `finish_withdrawal` first did not find the
 * payout, `paid` once it was repaid or paid at once, `unpaid` once the window passed without it.
 */
export type WithdrawalStatus = "pending" | "missed" | "paid" | "unpaid";

export interface WithdrawalRecord {
  /** The `seq` of its first event: the request, or the first one the indexer has. */
  readonly seq: string;
  readonly remedy: RemedyName | number;
  /** In base units of USDC. */
  readonly requested: string;
  readonly status: WithdrawalStatus;
  /** Phoenix queued it, instead of paying at once. */
  readonly queued: boolean;
  /** The remedy that asked; `null` if its event is not in the indexer. */
  readonly request: Ref | null;
  readonly missed: (Ref & { readonly clearableFrom: string }) | null;
  readonly finished: (Ref & { readonly unwrapped: string }) | null;
  /** What repaid lending debt; `null` until known. */
  readonly repaid: string | null;
}

export interface Flows {
  /** The owner's collateral, by mint: `deposit_collateral` and `withdraw_collateral`. */
  readonly collateral: readonly {
    readonly mint: string;
    readonly deposited: string;
    readonly withdrawn: string;
    readonly net: string;
  }[];
  /** The owner's margin, in base units of USDC. */
  readonly margin: {
    readonly deposited: string;
    /** Paid at once, and claimed. */
    readonly withdrawn: string;
    /** Asked for and queued by Phoenix: claimed later. */
    readonly queued: string;
    /**
     * The owner's net margin deposits as ADR 0015's counter counts them: deposits add, paid
     * withdrawals and claims subtract, never below zero.
     */
    readonly counter: string;
  };
  /** The owner's borrowing and repayments on the lending venue, in base units of its token. */
  readonly borrowed: string;
  readonly repaid: string;
  /** The autopilot's margin, in base units of USDC: borrowed and deposited, and taken back. */
  readonly autopilot: { readonly toppedUp: string; readonly withdrawn: string };
}

export interface Autopilot {
  /** Every `Protected` event. */
  readonly protections: number;
  readonly byRemedy: Readonly<Record<RemedyName | "other", number>>;
  /** Runs of protective remedies (ADR 0017, A1). */
  readonly episodes: number;
  /** Episodes whose last remedy left both venues above their liquidation lines (A1). */
  readonly preventedLiquidations: number;
  /** Episodes whose last remedy left a venue at or below its liquidation line. */
  readonly unresolved: number;
  /**
   * Over the prevented liquidations, the value at the endangered venue before the first
   * remedy, in base units of USDC (A2): exposure, not the loss avoided.
   */
  readonly protectedValue: string;
  /** What every remedy moved, in base units of USDC. */
  readonly moved: string;
}

export interface Orders {
  readonly placed: number;
  readonly reduced: number;
  readonly cancelled: number;
  readonly other: number;
}

export interface AccountSummary {
  readonly address: string;
  readonly commitment: View;
  /** Who created the account, from `create_account`; `null` if its creation is not indexed. */
  readonly owner: string | null;
  readonly created: Ref | null;
  readonly events: {
    readonly count: number;
    readonly lastSeq: string;
    /** `seq`s below the last that the indexer has no event for. */
    readonly missing: string;
    readonly firstMissing: string | null;
    /** `seq`s with more than one event: a rollback not yet settled. */
    readonly conflicts: number;
    /** Events of a type the SDK does not know. */
    readonly unknown: number;
    /** Events of a newer version than the SDK knows, read as far as it knows them. */
    readonly newer: number;
  };
  readonly settings: {
    readonly inForce: Settings | null;
    readonly pending: { readonly settings: Settings; readonly effectiveAt: string } | null;
  };
  readonly venues: {
    readonly kamino: boolean;
    readonly phoenix: boolean;
    readonly reopened: number;
  };
  readonly flows: Flows;
  readonly autopilot: Autopilot;
  readonly withdrawals: Readonly<Record<WithdrawalStatus, number>>;
  readonly orders: Orders;
  /** The last health an event carried for each venue, as the program read it then. */
  readonly lastKnown: {
    readonly lending: (Ref & { readonly health: LendingHealth }) | null;
    readonly trading: (Ref & { readonly health: TradingHealth }) | null;
  };
}

/** An event of the account, decoded from the store. */
interface Row extends Omit<EventRow, "body"> {
  readonly event: StoredEvent;
}

/** `account`'s derived rows in `view` from its events; `null` if it has none there. */
export function derive(
  account: string,
  events: readonly EventRow[],
  view: View,
): DerivedRows | null {
  const rows = events
    .filter((row) => view === "confirmed" || row.commitment === "finalized")
    .map((row) => ({ ...row, event: JSON.parse(row.body) as StoredEvent }));
  const { chosen, conflicts } = resolve(rows);
  if (chosen.length === 0) {
    return null;
  }
  const fold = new Fold();
  for (const row of chosen) {
    fold.add(row);
  }
  const summary = fold.summary(account, view, chosen, conflicts);
  const records: { kind: RecordKind; seq: bigint; body: string }[] = [
    ...chosen.map((row) => ({ kind: "event" as const, seq: row.seq, body: eventRecord(row) })),
    ...fold.settings.map((one) => record("settings", one.seq, one)),
    ...fold.protections.map((one) => record("protection", one.seq, one)),
    ...fold.withdrawals.map((one) => record("withdrawal", one.seq, one)),
  ];
  return { owner: summary.owner, summary: JSON.stringify(summary), records };
}

const record = (kind: RecordKind, seq: string, body: unknown) => ({
  kind,
  seq: BigInt(seq),
  body: JSON.stringify(body),
});

function eventRecord(row: Row): string {
  const body: EventRecord = {
    seq: row.seq.toString(),
    signature: row.signature,
    slot: row.slot.toString(),
    blockTime: row.blockTime === null ? null : row.blockTime.toString(),
    commitment: row.commitment,
    event: row.event,
  };
  return JSON.stringify(body);
}

/**
 * One event per `seq`: a finalized one first, then the one in the latest slot, then by
 * signature. More than one is a conflict, which a rollback settles.
 */
function resolve(rows: readonly Row[]): { chosen: Row[]; conflicts: number } {
  const bySeq = new Map<bigint, Row[]>();
  for (const row of rows) {
    bySeq.set(row.seq, [...(bySeq.get(row.seq) ?? []), row]);
  }
  const chosen: Row[] = [];
  let conflicts = 0;
  for (const seq of [...bySeq.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const candidates = [...(bySeq.get(seq) ?? [])].sort(preferred);
    const first = candidates[0];
    if (first !== undefined) {
      chosen.push(first);
    }
    conflicts += candidates.length > 1 ? 1 : 0;
  }
  return { chosen, conflicts };
}

function preferred(a: Row, b: Row): number {
  if (a.commitment !== b.commitment) {
    return a.commitment === "finalized" ? -1 : 1;
  }
  if (a.slot !== b.slot) {
    return a.slot > b.slot ? -1 : 1;
  }
  if (a.signature !== b.signature) {
    return a.signature < b.signature ? -1 : 1;
  }
  return a.position - b.position;
}

function refOf(row: Row, time: string): Ref {
  return {
    seq: row.seq.toString(),
    signature: row.signature,
    slot: row.slot.toString(),
    time,
    commitment: row.commitment,
  };
}

const remedyOf = (tag: number): RemedyName | number =>
  (REMEDIES as Record<number, RemedyName | undefined>)[tag] ?? tag;

const max0 = (value: bigint) => (value < 0n ? 0n : value);

/** The state an account's events build, one event at a time in `seq` order. */
class Fold {
  owner: string | null = null;
  created: Ref | null = null;
  inForce: Settings | null = null;
  pending: { settings: Settings; effectiveAt: string } | null = null;
  readonly settings: SettingsRecord[] = [];
  readonly protections: ProtectionRecord[] = [];
  readonly withdrawals: WithdrawalRecord[] = [];
  /** The withdrawal not yet finished, by its place in {@link withdrawals}. */
  open: number | null = null;
  venues = { kamino: false, phoenix: false, reopened: 0 };
  readonly collateral = new Map<string, { deposited: bigint; withdrawn: bigint }>();
  margin = { deposited: 0n, withdrawn: 0n, queued: 0n, counter: 0n };
  borrowed = 0n;
  repaid = 0n;
  autopilotMargin = { toppedUp: 0n, withdrawn: 0n };
  readonly orders = { placed: 0, reduced: 0, cancelled: 0, other: 0 };
  lending: (Ref & { health: LendingHealth }) | null = null;
  trading: (Ref & { health: TradingHealth }) | null = null;
  unknown = 0;
  newer = 0;

  add(row: Row): void {
    const { event } = row;
    if (event.name === "Unknown") {
      this.unknown += 1;
      return;
    }
    if (event.rest !== undefined) {
      this.newer += 1;
    }
    const ref = refOf(row, event.unixTimestamp);
    switch (event.name) {
      case "SettingsChanged":
        this.#settingsChanged(row, ref, event);
        break;
      case "VenueOpened":
        if (event.venue === "kamino" || event.venue === "phoenix") {
          this.venues[event.venue] = true;
        }
        this.venues.reopened += event.reopened ? 1 : 0;
        break;
      case "FundsMoved":
        this.#fundsMoved(event);
        this.#health(ref, event.health);
        break;
      case "OrderSent":
        this.orders[typeof event.action === "string" ? event.action : "other"] += 1;
        this.#health(ref, event.health);
        break;
      case "Protected":
        this.#protected(ref, event);
        break;
      case "WithdrawalUnpaid":
        this.#unpaid(ref, event);
        break;
      case "WithdrawalFinished":
        this.#finished(ref, event);
        break;
    }
  }

  #settingsChanged(row: Row, ref: Ref, event: Of<"SettingsChanged">): void {
    this.settings.push({
      ...ref,
      change: event.change,
      effectiveAt: event.effectiveAt,
      settings: event.settings,
    });
    switch (event.change) {
      case "created":
        if (this.created === null) {
          this.created = ref;
          this.owner = row.owner;
        }
        this.inForce = event.settings;
        this.pending = null;
        return;
      case "applied":
      case "appliedAfterDelay":
        this.inForce = event.settings;
        this.pending = null;
        return;
      case "scheduled":
        this.pending = { settings: event.settings, effectiveAt: event.effectiveAt };
        return;
      default:
      // A change this SDK does not know: kept in the list, read as nothing.
    }
  }

  #fundsMoved(event: Of<"FundsMoved">): void {
    const amount = BigInt(event.amount);
    const collateral = () => {
      const found = this.collateral.get(event.mint) ?? { deposited: 0n, withdrawn: 0n };
      this.collateral.set(event.mint, found);
      return found;
    };
    switch (event.operation) {
      case "depositCollateral":
        collateral().deposited += amount;
        return;
      case "withdrawCollateral":
        collateral().withdrawn += amount;
        return;
      case "borrow":
        this.borrowed += amount;
        return;
      case "repay":
        this.repaid += amount;
        return;
      case "depositMargin":
        this.margin.deposited += amount;
        this.margin.counter += amount;
        return;
      case "withdrawMargin":
        if (event.queued) {
          this.margin.queued += amount;
          return;
        }
        this.#marginOut(amount);
        return;
      case "claimMargin":
        this.#marginOut(amount);
        return;
      default:
      // Out of the account (to the owner, rent, lamports), or an operation this SDK does not know.
    }
  }

  #marginOut(amount: bigint): void {
    this.margin.withdrawn += amount;
    this.margin.counter = max0(this.margin.counter - amount);
  }

  #health(ref: Ref, health: Of<"FundsMoved">["health"]): void {
    if (health.kind === "lending") {
      this.lending = { ...ref, health: health.lending };
    } else if (health.kind === "trading") {
      this.trading = { ...ref, health: health.trading };
    }
  }

  #protected(ref: Ref, event: Of<"Protected">): void {
    const amount = BigInt(event.amount);
    const remedy = remedyOf(event.remedy);
    this.protections.push({
      ...ref,
      remedy,
      caller: event.caller,
      amount: event.amount,
      fractionBps: event.fractionBps,
      queued: event.queued,
      before: event.before,
      after: event.after,
    });
    this.lending = { ...ref, health: event.after.lending };
    this.trading = { ...ref, health: event.after.trading };
    if (event.remedy === INSTRUCTION_TAG.topUpTrading) {
      this.autopilotMargin.toppedUp += amount;
    }
    if (
      event.remedy !== INSTRUCTION_TAG.repayLending &&
      event.remedy !== INSTRUCTION_TAG.returnExcess
    ) {
      return;
    }
    if (!event.queued) {
      this.autopilotMargin.withdrawn += amount;
    }
    this.withdrawals.push({
      seq: ref.seq,
      remedy,
      requested: event.amount,
      status: event.queued ? "pending" : "paid",
      queued: event.queued,
      request: ref,
      missed: null,
      finished: null,
      repaid: event.queued ? null : event.amount,
    });
    this.open = event.queued ? this.withdrawals.length - 1 : null;
  }

  /** The open withdrawal, or one opened for an event whose request is not indexed. */
  #current(ref: Ref, remedy: number, requested: string): number {
    if (this.open !== null) {
      return this.open;
    }
    this.withdrawals.push({
      seq: ref.seq,
      remedy: remedyOf(remedy),
      requested,
      status: "pending",
      queued: true,
      request: null,
      missed: null,
      finished: null,
      repaid: null,
    });
    this.open = this.withdrawals.length - 1;
    return this.open;
  }

  #unpaid(ref: Ref, event: Of<"WithdrawalUnpaid">): void {
    const at = this.#current(ref, event.remedy, event.requested);
    const found = this.withdrawals[at];
    if (found !== undefined) {
      this.withdrawals[at] = {
        ...found,
        status: "missed",
        missed: { ...ref, clearableFrom: event.clearableFrom },
      };
    }
  }

  #finished(ref: Ref, event: Of<"WithdrawalFinished">): void {
    const at = this.#current(ref, event.remedy, event.requested);
    const found = this.withdrawals[at];
    if (found !== undefined) {
      const unwrapped = BigInt(event.unwrapped);
      this.withdrawals[at] = {
        ...found,
        status: unwrapped > 0n ? "paid" : "unpaid",
        finished: { ...ref, unwrapped: event.unwrapped },
        repaid: event.repaid,
      };
      this.autopilotMargin.withdrawn += unwrapped;
    }
    this.open = null;
  }

  summary(account: string, view: View, chosen: readonly Row[], conflicts: number): AccountSummary {
    const last = chosen[chosen.length - 1]?.seq ?? 0n;
    const withdrawals = { pending: 0, missed: 0, paid: 0, unpaid: 0 };
    for (const one of this.withdrawals) {
      withdrawals[one.status] += 1;
    }
    return {
      address: account,
      commitment: view,
      owner: this.owner,
      created: this.created,
      events: {
        count: chosen.length,
        lastSeq: last.toString(),
        missing: (last - BigInt(chosen.filter((row) => row.seq > 0n).length)).toString(),
        firstMissing: firstMissing(chosen),
        conflicts,
        unknown: this.unknown,
        newer: this.newer,
      },
      settings: { inForce: this.inForce, pending: this.pending },
      venues: this.venues,
      flows: {
        collateral: [...this.collateral.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([mint, { deposited, withdrawn }]) => ({
            mint,
            deposited: deposited.toString(),
            withdrawn: withdrawn.toString(),
            net: (deposited - withdrawn).toString(),
          })),
        margin: {
          deposited: this.margin.deposited.toString(),
          withdrawn: this.margin.withdrawn.toString(),
          queued: this.margin.queued.toString(),
          counter: this.margin.counter.toString(),
        },
        borrowed: this.borrowed.toString(),
        repaid: this.repaid.toString(),
        autopilot: {
          toppedUp: this.autopilotMargin.toppedUp.toString(),
          withdrawn: this.autopilotMargin.withdrawn.toString(),
        },
      },
      autopilot: autopilotOf(this.protections),
      withdrawals,
      orders: this.orders,
      lastKnown: { lending: this.lending, trading: this.trading },
    };
  }
}

/** The first `seq` from 1 with no event, below the last; `null` if none is missing. */
function firstMissing(chosen: readonly Row[]): string | null {
  let expected = 1n;
  for (const row of chosen) {
    if (row.seq > expected) {
      return expected.toString();
    }
    if (row.seq === expected) {
      expected += 1n;
    }
  }
  return null;
}

/** The autopilot's work on one account: protections, episodes and what they protected. */
export function autopilotOf(protections: readonly ProtectionRecord[]): Autopilot {
  const byRemedy: Record<RemedyName | "other", number> = {
    topUpTrading: 0,
    repayLending: 0,
    returnExcess: 0,
    reduceTrading: 0,
    other: 0,
  };
  let moved = 0n;
  for (const one of protections) {
    byRemedy[typeof one.remedy === "string" ? one.remedy : "other"] += 1;
    moved += BigInt(one.amount);
  }
  const counted = episodesOf(protections);
  return {
    protections: protections.length,
    byRemedy,
    episodes: counted.length,
    preventedLiquidations: counted.filter((one) => one.prevented).length,
    unresolved: counted.filter((one) => !one.prevented).length,
    protectedValue: counted
      .filter((one) => one.prevented)
      .reduce((sum, one) => sum + one.atRisk, 0n)
      .toString(),
    moved: moved.toString(),
  };
}

/**
 * The episodes of protective remedies (ADR 0017, assumption A1): consecutive ones no more
 * than {@link EPISODE_GAP_SECONDS} apart. An episode prevented a liquidation if its last
 * remedy left both venues above their liquidation lines; its value at risk is the endangered
 * venue's before the first: the collateral for `repay_lending`, the equity otherwise.
 */
export function episodesOf(
  protections: readonly ProtectionRecord[],
): { prevented: boolean; atRisk: bigint }[] {
  const episodes: { first: ProtectionRecord; last: ProtectionRecord }[] = [];
  for (const one of protections) {
    if (!PROTECTIVE.has(one.remedy)) {
      continue;
    }
    const current = episodes[episodes.length - 1];
    if (
      current !== undefined &&
      BigInt(one.time) - BigInt(current.last.time) <= EPISODE_GAP_SECONDS
    ) {
      current.last = one;
    } else {
      episodes.push({ first: one, last: one });
    }
  }
  return episodes.map(({ first, last }) => ({
    prevented: aboveLiquidation(last.after),
    atRisk:
      first.remedy === "repayLending"
        ? max0(BigInt(first.before.lending.collateral))
        : max0(BigInt(first.before.trading.equity)),
  }));
}

/**
 * Both venues above the line at which they liquidate: the lending debt below its
 * liquidation debt, the trading equity above its maintenance margin. A venue without a
 * position (a line of zero) is never liquidated.
 */
export function aboveLiquidation(portfolio: Portfolio): boolean {
  const lending = BigInt(portfolio.lending.liquidationDebt);
  const maintenance = BigInt(portfolio.trading.maintenance);
  return (
    (lending <= 0n || BigInt(portfolio.lending.debt) < lending) &&
    (maintenance <= 0n || BigInt(portfolio.trading.equity) > maintenance)
  );
}
