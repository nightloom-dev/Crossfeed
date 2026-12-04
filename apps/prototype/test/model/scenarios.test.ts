import { loadBallastMath } from "@ballast/math";
import { beforeAll, describe, expect, it } from "vitest";
import type { PrototypeData, Scenario, ScenarioId, State } from "../../src/model/data.js";
import { generate } from "../../src/model/generate.js";
import { DEFAULT_SETTINGS, OPENING } from "../../src/model/market.js";
import { DAY, HOUR, SCENARIOS } from "../../src/model/scenarios.js";

let data: PrototypeData;
beforeAll(async () => {
  data = generate(await loadBallastMath());
}, 60_000);

const get = (id: ScenarioId): Scenario => data.scenarios[id];
/** The account now; every scenario but `empty` has one. */
const now = (id: ScenarioId): State => {
  const state = get(id).now;
  if (state === null) {
    throw new Error(`${id} has no account`);
  }
  return state;
};
/** The view of the scenario's own mode. */
const view = (id: ScenarioId) =>
  get(id).settings.mode === "protect" ? now(id).protect : now(id).notActing;
const kinds = (scenario: Scenario) => scenario.history.map((entry) => entry.action.kind);
const ACCOUNTS = SCENARIOS.filter((definition) => definition.path.length > 0).map(({ id }) => id);

describe("every scenario with a strategy", () => {
  it.each(ACCOUNTS)("%s keeps the strategy neutral: worth its capital, less costs", (id) => {
    const drift = now(id).account.netValue - OPENING.capital;
    // Only reductions cost more than rounding, and they are well under a dollar here.
    expect(drift).toBeGreaterThan(-1_000_000n);
    expect(drift).toBeLessThan(1_000_000n);
  });

  it.each(ACCOUNTS)("%s lists its history newest first, within the account's life", (id) => {
    const scenario = get(id);
    const ages = scenario.history.map((entry) => entry.minutesAgo);
    expect(ages).toEqual([...ages].sort((a, b) => a - b));
    for (const age of ages) {
      expect(age).toBeGreaterThanOrEqual(0);
      expect(age).toBeLessThanOrEqual(scenario.age);
    }
  });

  it.each(ACCOUNTS)("%s samples every hour from the opening until now", (id) => {
    const { series, age } = get(id);
    expect(series[0]?.minutesAgo).toBe(age);
    expect(series.at(-1)?.minutesAgo).toBe(0);
    expect(series.length).toBe(Math.floor(age / HOUR) + (age % HOUR === 0 ? 1 : 2));
  });

  it.each(ACCOUNTS)("%s closes into what it is worth, less the costs of closing", (id) => {
    const { closeAll, account } = now(id);
    const network = 2_000n * BigInt(closeAll.steps.length);
    const value = closeAll.returned + closeAll.costs - network;
    expect(value - account.netValue).toBeLessThanOrEqual(5n);
    expect(value - account.netValue).toBeGreaterThanOrEqual(-5n);
    expect(closeAll.steps.map((step) => step.step).slice(0, 4)).toEqual([
      "closePositions",
      "withdrawMargin",
      "repayDebt",
      "withdrawCollateral",
    ]);
  });

  it("have made-up addresses and signatures in base58, all different", () => {
    const signatures = ACCOUNTS.flatMap((id) => get(id).history.map((entry) => entry.signature));
    for (const signature of signatures) {
      expect(signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{88}$/u);
    }
    expect(new Set(signatures).size).toBe(signatures.length);
    const addresses = ACCOUNTS.map((id) => now(id).account.address);
    expect(new Set(addresses).size).toBe(addresses.length);
  });
});

describe("the scenarios show what they are written for", () => {
  it("calm: healthy, and yesterday's rise made the autopilot top up a day ago", () => {
    const calm = get("calm");
    expect(now("calm").health).toBe("ok");
    expect(calm.age).toBe(14 * DAY);
    const [last, ...earlier] = calm.history;
    expect(last?.action.kind).toBe("topUpTrading");
    // At any hour from 02:00 to 22:00 this lands on the reader's yesterday.
    expect(last?.minutesAgo).toBeGreaterThan(22.5 * HOUR);
    expect(last?.minutesAgo).toBeLessThan(25.5 * HOUR);
    expect(earlier.map((entry) => entry.action.kind)).toContain("returnExcess");
    expect(calm.history.filter((entry) => entry.by === "other")).toHaveLength(1);
  });

  it("calm: a 30% rise needs only transfers, though Phoenix alone would liquidate", () => {
    const point = view("calm").risk.whatIf.find((whatIf) => whatIf.move === 3_000);
    expect(point?.beyond).toBe(false);
    expect(point?.actions.map((total) => total.kind)).toEqual(["topUpTrading"]);
    expect(point?.alone).toEqual(["phoenix"]);
  });

  it("rally: crypto rose about 30% in three days, the autopilot kept topping up", () => {
    const rally = get("rally");
    expect(rally.headline?.move).toBeGreaterThan(2_500);
    expect(rally.headline?.minutes).toBe(3 * DAY);
    expect(kinds(rally).filter((kind) => kind === "topUpTrading").length).toBeGreaterThanOrEqual(3);
    expect(view("rally").risk.headroom.up ?? 0).toBeLessThan(view("calm").risk.headroom.up ?? 0);
  });

  it("crash: crypto fell about 25% in two days, the hedge's profit repaid debt", () => {
    const crash = get("crash");
    expect(crash.headline?.move).toBeLessThan(-2_000);
    expect(kinds(crash).filter((kind) => kind === "returnExcess").length).toBeGreaterThanOrEqual(2);
    expect(now("crash").account.kamino.debt).toBeLessThan(now("calm").account.kamino.debt);
  });

  it("acting: the autopilot is closing part of the hedge because Kamino can't lend", () => {
    const acting = get("acting");
    const state = now("acting");
    expect(state.health).toBe("danger");
    expect(state.decision.kind).toBe("reduceTrading");
    expect(state.limit).not.toBeNull();
    expect(kinds(acting).every((kind) => kind === "topUpTrading")).toBe(true);
    // The reduction is on its way: it is what the autopilot is doing now, and it costs.
    const [reduction] = state.protect.acting;
    expect(reduction?.action).toEqual(state.decision);
    expect(reduction?.cost.slippage).toBeGreaterThan(0n);
    expect(get("acting").suggestion).toBeNull();
  });

  it("warnOnly: the autopilot suggests a top-up and does nothing itself", () => {
    const warnOnly = get("warnOnly");
    const state = now("warnOnly");
    expect(warnOnly.settings.mode).toBe("warnOnly");
    expect(state.health).toBe("watch");
    expect(state.decision.kind).toBe("topUpTrading");
    expect(state.notActing.acting).toEqual([]);
    expect(warnOnly.history).toEqual([]);
    // Protection switched on acts at once: the same top-up the autopilot suggests.
    expect(state.protect.acting.map((record) => record.action)).toEqual([state.decision]);
  });

  it("warnOnly: done by the owner, the suggestion brings the account back to healthy", () => {
    const suggestion = get("warnOnly").suggestion;
    const state = now("warnOnly");
    expect(suggestion?.action.action).toEqual(state.decision);
    expect(suggestion?.after.health).toBe("ok");
    expect(suggestion?.after.account.kamino.debt).toBe(
      state.account.kamino.debt +
        (state.decision.kind === "topUpTrading" ? state.decision.amount : 0n),
    );
    // The venues' own headroom grows once Phoenix's margin is back at the target.
    expect(suggestion?.after.notActing.risk.headroom.phoenix ?? 0).toBeGreaterThan(
      state.notActing.risk.headroom.phoenix ?? 0,
    );
  });

  it("off: the headroom is the venues' own, and turning protection on widens it", () => {
    const off = get("off");
    const headroom = now("off").notActing.risk.headroom;
    expect(headroom.up).toBe(headroom.phoenix);
    expect(headroom.down).toBe(headroom.kamino);
    expect(now("off").protect.risk.headroom.up ?? 0).toBeGreaterThan(headroom.up ?? 0);
    expect(off.suggestion).toBeNull();
    expect(off.history).toEqual([]);
  });

  it("empty: a wallet without a strategy", () => {
    const empty = get("empty");
    expect(empty.now).toBeNull();
    expect(empty.history).toEqual([]);
  });
});

describe("settings", () => {
  it("allow at most the slippage the rule allows", async () => {
    const math = await loadBallastMath();
    const check = (maxSlippage: number) =>
      math.validateSettings({ ...DEFAULT_SETTINGS, maxSlippage });
    expect(check(data.slippageCeiling)).toBeUndefined();
    expect(check(data.slippageCeiling + 1)).toBe("slippage");
  });
});

describe("mode changes", () => {
  it("wait for the timelock exactly when protection gets weaker, as the rule says", () => {
    expect(data.riskIncrease).toEqual({
      protect: { protect: false, warnOnly: true, off: true },
      warnOnly: { protect: false, warnOnly: false, off: true },
      off: { protect: false, warnOnly: false, off: false },
    });
  });
});
