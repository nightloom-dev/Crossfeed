/**
 * The indexer's own metrics, in Prometheus' text format at `/metrics` (ADR 0017,
 * "Operation"): how ingestion goes, and the totals ADR 0015 asks the indexer to watch, for
 * rules whose thresholds the operator sets.
 */
import type { GlobalMetrics } from "./globals.js";
import type { Store, TransactionStatus } from "./store.js";

export class IndexerMetrics {
  readonly ticks = { ok: 0, failed: 0 };
  /** Failed RPC requests, by provider. */
  readonly rpcErrors = new Map<string, number>();
  /** Confirmed transactions a rollback dropped. */
  rollbacks = 0;
  /** Transactions kept without their events: they could not be read. */
  quarantined = 0;
  /** When the last tick ended well, in Unix milliseconds. */
  lastTick: number | null = null;
  finalizedSlot: bigint | null = null;

  rpcError(provider: string): void {
    this.rpcErrors.set(provider, (this.rpcErrors.get(provider) ?? 0) + 1);
  }

  /** Every metric, with what `store` and its confirmed view hold now. */
  render(store: Store, globals: GlobalMetrics | null): string {
    const counts = store.counts();
    const lines: string[] = [];
    const family = (
      name: string,
      type: "counter" | "gauge",
      help: string,
      values: readonly (readonly [string, number | bigint])[],
    ) => {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
      for (const [labels, value] of values) {
        lines.push(`${name}${labels} ${value.toString()}`);
      }
    };
    family("indexer_ticks_total", "counter", "Ticks of ingestion, by result.", [
      ['{result="ok"}', this.ticks.ok],
      ['{result="failed"}', this.ticks.failed],
    ]);
    family(
      "indexer_rpc_errors_total",
      "counter",
      "Failed RPC requests, by provider.",
      [...this.rpcErrors].map(([provider, n]) => [`{provider="${provider}"}`, n] as const),
    );
    family("indexer_rollbacks_total", "counter", "Confirmed transactions a rollback dropped.", [
      ["", this.rollbacks],
    ]);
    family(
      "indexer_quarantined_total",
      "counter",
      "Transactions kept without events: they could not be read.",
      [["", this.quarantined]],
    );
    family(
      "indexer_last_tick_timestamp_seconds",
      "gauge",
      "When the last tick ended well, in Unix seconds.",
      this.lastTick === null ? [] : [["", Math.floor(this.lastTick / 1_000)]],
    );
    family(
      "indexer_finalized_slot",
      "gauge",
      "The finalized slot at the last tick.",
      this.finalizedSlot === null ? [] : [["", this.finalizedSlot]],
    );
    family(
      "indexer_transactions",
      "gauge",
      "Transactions of the program kept, by what they gave.",
      (Object.keys(counts.transactions) as TransactionStatus[]).map(
        (status) => [`{status="${status}"}`, counts.transactions[status]] as const,
      ),
    );
    family("indexer_unsettled_transactions", "gauge", "Kept transactions not yet finalized.", [
      ["", counts.unsettled],
    ]);
    family("indexer_dirty_accounts", "gauge", "Accounts whose derived data waits to be written.", [
      ["", counts.dirty],
    ]);
    if (globals !== null) {
      family("indexer_accounts", "gauge", "Ballast accounts, in the confirmed view.", [
        ["", globals.accounts.total],
      ]);
      family(
        "indexer_incomplete_accounts",
        "gauge",
        "Accounts with an event the indexer does not have.",
        [["", globals.accounts.incomplete]],
      );
      family(
        "indexer_collateral_net",
        "gauge",
        "Owners' collateral deposited less withdrawn, in base units of its mint (ADR 0015).",
        globals.flows.collateral.map((one) => [`{mint="${one.mint}"}`, BigInt(one.net)] as const),
      );
      family(
        "indexer_margin_counter",
        "gauge",
        "Owners' net margin deposits as ADR 0015 counts them, summed, in base units of USDC.",
        [["", BigInt(globals.flows.margin.counter)]],
      );
      family(
        "indexer_autopilot_margin",
        "gauge",
        "Margin the autopilot moved, in base units of USDC, by direction.",
        [
          ['{direction="toppedUp"}', BigInt(globals.flows.autopilot.toppedUp)],
          ['{direction="withdrawn"}', BigInt(globals.flows.autopilot.withdrawn)],
        ],
      );
    }
    return `${lines.join("\n")}\n`;
  }
}
