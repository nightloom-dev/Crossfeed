/**
 * The product's global metrics (ADR 0017, "Global metrics"): what the program's events
 * support, summed over the accounts' summaries, and, said as plainly, what they do not.
 */
import type { AccountSummary, Autopilot, Orders, RemedyName, WithdrawalStatus } from "./derive.js";
import type { View } from "./store.js";

export interface GlobalMetrics {
  readonly commitment: View;
  /** What the view holds: its newest slot, its transactions of the program and their events. */
  readonly indexed: {
    readonly slot: string | null;
    readonly transactions: number;
    readonly events: number;
  };
  readonly accounts: {
    readonly total: number;
    /** Distinct owners among the accounts whose creation is indexed. */
    readonly owners: number;
    /** By the mode of the settings in force. */
    readonly byMode: Readonly<Record<"off" | "warnOnly" | "protect" | "other", number>>;
    readonly withKamino: number;
    readonly withPhoenix: number;
    /** Accounts with an event the indexer does not have: their figures are partial. */
    readonly incomplete: number;
  };
  readonly autopilot: Autopilot;
  readonly withdrawals: Readonly<Record<WithdrawalStatus, number>>;
  /** Totals across accounts (ADR 0015: the indexer watches them). */
  readonly flows: {
    readonly collateral: readonly {
      readonly mint: string;
      readonly deposited: string;
      readonly withdrawn: string;
      readonly net: string;
    }[];
    readonly margin: {
      readonly deposited: string;
      readonly withdrawn: string;
      readonly queued: string;
      readonly counter: string;
    };
    readonly autopilot: { readonly toppedUp: string; readonly withdrawn: string };
  };
  readonly orders: Orders;
  /** The product's metrics that the events cannot give, and why. */
  readonly notComputable: readonly { readonly metric: string; readonly reason: string }[];
}

/** Said on every answer: the API does not pretend to know these (ADR 0017). */
export const NOT_COMPUTABLE: GlobalMetrics["notComputable"] = [
  {
    metric: "amountSaved",
    reason:
      "What a liquidation would have cost needs the venues' liquidation penalties and close factors at that moment; no event carries them. protectedValue is the exposure, not the loss avoided.",
  },
  {
    metric: "flightVolume",
    reason:
      "OrderSent carries an order's size and limit price, not what filled and at what price; fills are in Phoenix's own events, which the SDK does not decode.",
  },
  {
    metric: "capital",
    reason:
      "What accounts hold moves with prices, interest and profit between events. Flows give what was deposited, and each account's last known health is a snapshot at its last event; current capital needs snapshots of the accounts, which the indexer does not take yet.",
  },
  {
    metric: "kaminoJlpShare",
    reason:
      "Whether an owner came from Kamino's JLP market is in Kamino's history of the owner's wallet, not in the program's events.",
  },
  {
    metric: "yieldingCapitalShare",
    reason:
      "The share of capital that earns against idle margin needs positions and rates at a moment: snapshots of the accounts, which the indexer does not take yet.",
  },
];

/** The global metrics of `view` from every account's summary in it. */
export function globalMetrics(
  view: View,
  summaries: readonly AccountSummary[],
  indexed: GlobalMetrics["indexed"],
): GlobalMetrics {
  const byMode = { off: 0, warnOnly: 0, protect: 0, other: 0 };
  const withdrawals = { pending: 0, missed: 0, paid: 0, unpaid: 0 };
  const orders = { placed: 0, reduced: 0, cancelled: 0, other: 0 };
  const byRemedy: Record<RemedyName | "other", number> = {
    topUpTrading: 0,
    repayLending: 0,
    returnExcess: 0,
    reduceTrading: 0,
    other: 0,
  };
  const autopilot = { protections: 0, episodes: 0, preventedLiquidations: 0, unresolved: 0 };
  let protectedValue = 0n;
  let moved = 0n;
  const collateral = new Map<string, { deposited: bigint; withdrawn: bigint }>();
  const margin = { deposited: 0n, withdrawn: 0n, queued: 0n, counter: 0n };
  const autopilotMargin = { toppedUp: 0n, withdrawn: 0n };
  const owners = new Set<string>();
  let withKamino = 0;
  let withPhoenix = 0;
  let incomplete = 0;

  for (const one of summaries) {
    const mode = one.settings.inForce?.mode;
    byMode[mode === "off" || mode === "warnOnly" || mode === "protect" ? mode : "other"] += 1;
    if (one.owner !== null) {
      owners.add(one.owner);
    }
    withKamino += one.venues.kamino ? 1 : 0;
    withPhoenix += one.venues.phoenix ? 1 : 0;
    incomplete += one.events.missing === "0" ? 0 : 1;
    for (const status of Object.keys(withdrawals) as WithdrawalStatus[]) {
      withdrawals[status] += one.withdrawals[status];
    }
    for (const action of Object.keys(orders) as (keyof Orders)[]) {
      orders[action] += one.orders[action];
    }
    for (const remedy of Object.keys(byRemedy) as (RemedyName | "other")[]) {
      byRemedy[remedy] += one.autopilot.byRemedy[remedy];
    }
    autopilot.protections += one.autopilot.protections;
    autopilot.episodes += one.autopilot.episodes;
    autopilot.preventedLiquidations += one.autopilot.preventedLiquidations;
    autopilot.unresolved += one.autopilot.unresolved;
    protectedValue += BigInt(one.autopilot.protectedValue);
    moved += BigInt(one.autopilot.moved);
    for (const held of one.flows.collateral) {
      const sum = collateral.get(held.mint) ?? { deposited: 0n, withdrawn: 0n };
      sum.deposited += BigInt(held.deposited);
      sum.withdrawn += BigInt(held.withdrawn);
      collateral.set(held.mint, sum);
    }
    margin.deposited += BigInt(one.flows.margin.deposited);
    margin.withdrawn += BigInt(one.flows.margin.withdrawn);
    margin.queued += BigInt(one.flows.margin.queued);
    margin.counter += BigInt(one.flows.margin.counter);
    autopilotMargin.toppedUp += BigInt(one.flows.autopilot.toppedUp);
    autopilotMargin.withdrawn += BigInt(one.flows.autopilot.withdrawn);
  }

  return {
    commitment: view,
    indexed,
    accounts: {
      total: summaries.length,
      owners: owners.size,
      byMode,
      withKamino,
      withPhoenix,
      incomplete,
    },
    autopilot: {
      ...autopilot,
      byRemedy,
      protectedValue: protectedValue.toString(),
      moved: moved.toString(),
    },
    withdrawals,
    flows: {
      collateral: [...collateral.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([mint, { deposited, withdrawn }]) => ({
          mint,
          deposited: deposited.toString(),
          withdrawn: withdrawn.toString(),
          net: (deposited - withdrawn).toString(),
        })),
      margin: {
        deposited: margin.deposited.toString(),
        withdrawn: margin.withdrawn.toString(),
        queued: margin.queued.toString(),
        counter: margin.counter.toString(),
      },
      autopilot: {
        toppedUp: autopilotMargin.toppedUp.toString(),
        withdrawn: autopilotMargin.withdrawn.toString(),
      },
    },
    orders,
    notComputable: NOT_COMPUTABLE,
  };
}
