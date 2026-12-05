import { describe, expect, it } from "vitest";
import { ALERT_KINDS, keeperMetrics, Registry } from "../src/metrics.js";

describe("metrics", () => {
  it("render in Prometheus' text format, labels sorted and quoted", () => {
    const registry = new Registry();
    const counter = registry.counter("a_total", "As.");
    counter.inc({ z: "1", a: 'x"y\\z\nw' });
    counter.inc({ z: "1", a: 'x"y\\z\nw' }, 2);
    registry.gauge("b", "Bs.").set(Number.NaN);
    expect(registry.render()).toBe(
      [
        "# HELP a_total As.",
        "# TYPE a_total counter",
        'a_total{a="x\\"y\\\\z\\nw",z="1"} 3',
        "# HELP b Bs.",
        "# TYPE b gauge",
        "b 0",
        "",
      ].join("\n"),
    );
  });

  it("histograms count each value in every bucket it fits, and in +Inf", () => {
    const registry = new Registry();
    const histogram = registry.histogram("h", "Hs.", [1, 5]);
    histogram.observe(0.5, { what: "x" });
    histogram.observe(3, { what: "x" });
    histogram.observe(9, { what: "x" });
    expect(registry.render().split("\n").slice(2, 7)).toEqual([
      'h_bucket{what="x",le="1"} 1',
      'h_bucket{what="x",le="5"} 2',
      'h_bucket{what="x",le="+Inf"} 3',
      'h_sum{what="x"} 12.5',
      'h_count{what="x"} 3',
    ]);
  });

  it("gauges stop exporting a series once it is deleted", () => {
    const registry = new Registry();
    const gauge = registry.gauge("holder", "Who holds it.");
    gauge.set(1, { holder: "a" });
    gauge.delete({ holder: "a" });
    gauge.set(1, { holder: "b" });
    expect(registry.render()).toBe(
      '# HELP holder Who holds it.\n# TYPE holder gauge\nholder{holder="b"} 1\n',
    );
    expect(gauge.get({ holder: "a" })).toBeUndefined();
  });

  it("refuse a name twice", () => {
    const registry = new Registry();
    registry.counter("x", "X.");
    expect(() => registry.gauge("x", "X.")).toThrow(/registered twice/);
  });

  it("the keeper's are all registered", () => {
    const { registry } = keeperMetrics();
    expect(registry.render()).toMatch(/# TYPE keeper_due_to_landed_seconds histogram/);
  });

  it("start every kind of alert at zero, so that Prometheus sees the first rise", () => {
    const text = keeperMetrics().registry.render();
    for (const kind of ALERT_KINDS) {
      expect(text).toContain(`keeper_alerts_total{kind="${kind}"} 0`);
    }
  });
});
