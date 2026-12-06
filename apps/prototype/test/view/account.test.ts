import { bannersFor, closeSteps, moneyOf, venueMeters, yieldRows } from "@ballast/ui";
import { describe, expect, it } from "vitest";
import { createI18n } from "../../src/app/i18n.js";
import { reduce, startSession } from "../../src/app/session.js";
import { DATA } from "../../src/data/scenarios.generated.js";
import type { ScenarioId, State } from "../../src/model/data.js";
import { currentOf } from "../../src/view/account.js";

const en = createI18n("en");
const NOW = Date.UTC(2026, 11, 4, 12, 0);
const scenario = (id: ScenarioId) => DATA.scenarios[id];
const session = (id: ScenarioId) => startSession(scenario(id).settings.mode, NOW);
const now = (id: ScenarioId): State => {
  const state = scenario(id).now;
  if (state === null) {
    throw new Error("no account");
  }
  return state;
};

describe("what the screens show", () => {
  it("follows the mode in force", () => {
    const calm = currentOf(scenario("calm"), session("calm"));
    expect(calm.view).toBe(now("calm").protect);
    const warnOnly = currentOf(scenario("warnOnly"), session("warnOnly"));
    expect(warnOnly.view).toBe(now("warnOnly").notActing);
    expect(warnOnly.acting).toEqual([]);
    expect(warnOnly.suggestion).toBe(scenario("warnOnly").suggestion);
  });

  it("shows the protect mode acting at once when protection is switched on", () => {
    const switched = reduce(session("warnOnly"), {
      type: "modeChanged",
      to: "protect",
      delay: null,
      at: NOW,
    });
    const current = currentOf(scenario("warnOnly"), switched);
    expect(current.acting.map((record) => record.action.kind)).toEqual(["topUpTrading"]);
    expect(current.suggestion).toBeNull();
  });

  it("moves on to the account after the suggestion, and to nothing once closed", () => {
    const done = reduce(session("warnOnly"), { type: "suggestionDone" });
    expect(currentOf(scenario("warnOnly"), done).state).toBe(
      scenario("warnOnly").suggestion?.after,
    );
    expect(currentOf(scenario("warnOnly"), done).suggestion).toBeNull();
    const closed = reduce(session("calm"), { type: "closed" });
    expect(currentOf(scenario("calm"), closed)).toMatchObject({ state: null, view: null });
    expect(currentOf(scenario("empty"), session("empty")).state).toBeNull();
  });
});

describe("venue health scales", () => {
  it("fill towards liquidation on the right, Phoenix's axis reversed", () => {
    const state = now("calm");
    const [kamino, phoenix] = venueMeters(
      state.account,
      scenario("calm").settings,
      state.decision,
      en,
    );
    expect(kamino).toMatchObject({
      health: "ok",
      value: "71%",
      threshold: "Above 85% the autopilot repays down to 70%",
    });
    expect(kamino?.fill).toBeCloseTo(71.34, 2);
    expect(kamino?.ticks).toEqual([
      { at: 70, label: "70%" },
      { at: 85, label: "85%" },
    ]);
    // 1,500% on the left, 100% on the right: 869% sits 45% of the way.
    expect(phoenix?.fill).toBeCloseTo(45.08, 1);
    expect(phoenix?.ticks.map((tick) => tick.label)).toEqual(["1,500%", "900%", "600%"]);
    expect(phoenix?.valueText).toBe(
      "Margin level 869%. Below 600% the autopilot tops up to 900%; above 1,500% it returns the excess to Kamino. Liquidation at 100%",
    );
  });

  it("say a venue is at risk when the autopilot has to cut positions", () => {
    const state = now("acting");
    const meters = venueMeters(state.account, scenario("acting").settings, state.decision, en);
    expect(meters.map((meter) => [meter.venue, meter.health, meter.tone])).toEqual([
      ["kamino", "ok", "good"],
      ["phoenix", "danger", "serious"],
    ]);
  });
});

describe("where the money is", () => {
  it("splits the assets into earning and idle parts that fill the bar", () => {
    const state = now("calm");
    const money = moneyOf(state.account, state.yield, en);
    expect(money.parts.map((part) => [part.id, part.earning])).toEqual([
      ["collateral", true],
      ["margin", false],
      ["free", false],
    ]);
    const shares = money.parts.reduce((sum, part) => sum + part.share, 0);
    expect(shares).toBeGreaterThan(99.9);
    expect(shares).toBeLessThanOrEqual(100);
    expect(money.debt.amount).toMatch(/^−\$24,4/u);
    expect(money.debt.rate).toBe("≈\u00a08.5% a year");
    expect(money.earningShare).toMatch(
      /^\$[\d,]+ is earning yield, 201% of net value: the loan is invested too\.$/u,
    );
    expect(money.positions.map((position) => position.side)).toEqual(["Short", "Short", "Short"]);
  });

  it("sums the yield's parts, signed", () => {
    const rows = yieldRows(now("calm").yield, en);
    expect(rows.at(-1)).toMatchObject({ total: true, amount: "+$4,976" });
    expect(rows[1]?.amount).toMatch(/^−\$/u);
  });
});

describe("banners", () => {
  it("come most urgent first", () => {
    const banners = bannersFor(
      {
        state: now("calm"),
        settings: scenario("calm").settings,
        degraded: "phoenix",
        staleSince: NOW - 4 * 60_000,
        pendingDue: NOW + 59 * 60_000,
        now: NOW,
      },
      en,
    );
    expect(banners.map((banner) => [banner.id, banner.dismissible])).toEqual([
      ["venueDegraded", false],
      ["stale", true],
      ["pending", true],
    ]);
    expect(banners[1]?.body).toBe(
      "Last updated 4 minutes ago. Until the data refreshes, actions that increase risk are unavailable.",
    );
    expect(banners[2]?.title).toBe("Autopilot settings change in 59 min");
  });
});

describe("close everything", () => {
  it("lists the steps with what each moves", () => {
    const steps = closeSteps(now("calm").closeAll.steps, en);
    expect(steps.map((step) => step.step)).toEqual([
      "closePositions",
      "withdrawMargin",
      "repayDebt",
      "withdrawCollateral",
    ]);
    expect(steps[3]?.detail).toMatch(/^[\d,.]+\sJLP · \$/u);
  });
});
