/** The indexer's own metrics, in Prometheus' text format (ADR 0017, "Operation"). */
import { describe, expect, it } from "vitest";
import type { GlobalMetrics } from "../src/globals.js";
import { KEY } from "./fake.js";
import { harness } from "./harness.js";
import { story } from "./scenario.js";

describe("IndexerMetrics", () => {
  it("renders ingestion's counters and ADR 0015's totals", async () => {
    const h = harness();
    h.land((await story(KEY(1), 0, 1_000n)).steps);
    h.chain.finalized = 1_050n;
    h.chain.fail("getSlot", new Error("429"));
    await h.indexer.tick();
    h.metrics.ticks.ok += 1;
    h.metrics.lastTick = 1_765_000_000_500;
    const globals = JSON.parse(h.store.globals("confirmed") ?? "{}") as GlobalMetrics;

    const text = h.metrics.render(h.store, globals);

    expect(text).toContain('indexer_ticks_total{result="ok"} 1');
    expect(text).toContain('indexer_rpc_errors_total{provider="rpc1"} 1');
    expect(text).toContain("indexer_last_tick_timestamp_seconds 1765000000");
    expect(text).toContain("indexer_finalized_slot 1050");
    expect(text).toContain('indexer_transactions{status="events"} 14');
    expect(text).toContain("indexer_unsettled_transactions 8");
    expect(text).toContain("indexer_accounts 1");
    expect(text).toContain(
      'indexer_collateral_net{mint="27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4"} 1000000',
    );
    expect(text).toContain("indexer_margin_counter 0");
    expect(text).toContain('indexer_autopilot_margin{direction="toppedUp"} 1100000000');
    // Every line is a comment or a sample.
    for (const line of text.trim().split("\n")) {
      expect(line).toMatch(
        /^(# (HELP|TYPE) indexer_[a-z_]+ .+|indexer_[a-z_]+(\{[^}]*\})? -?\d+)$/,
      );
    }
  });

  it("leaves the totals out before the first tick", () => {
    const h = harness();
    const text = h.metrics.render(h.store, null);
    expect(text).not.toContain("indexer_accounts");
    expect(text).not.toContain("indexer_last_tick_timestamp_seconds 0");
  });
});
