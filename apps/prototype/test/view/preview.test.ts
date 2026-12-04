import { describe, expect, it } from "vitest";
import { createI18n } from "../../src/app/i18n.js";
import { DATA } from "../../src/data/scenarios.generated.js";
import type { ScenarioId, State } from "../../src/model/data.js";
import { headroomText, modeChange, narrows, suggestionChange } from "../../src/view/preview.js";

const en = createI18n("en");
const now = (id: ScenarioId): State => {
  const state = DATA.scenarios[id].now;
  if (state === null) {
    throw new Error("no account");
  }
  return state;
};

describe("a new mode, before and after", () => {
  it("raises risk exactly when the rule says protection gets weaker", () => {
    const calm = now("calm");
    const off = modeChange(calm, "protect", "off", DATA.riskIncrease.protect.off, en);
    expect(off.risk).toBe("up");
    expect(off.rows).toEqual([
      {
        id: "headroom",
        label: "Headroom",
        before: headroomText(calm.protect.risk.headroom, en),
        after: headroomText(calm.notActing.risk.headroom, en),
        worse: true,
      },
    ]);
    // Headroom moves, so it is drawn too: the portfolio now and with the new mode.
    expect(off.headroom).toEqual({
      before: calm.protect.risk.headroom,
      after: calm.notActing.risk.headroom,
    });
  });

  it("lowers risk when protection widens headroom, and keeps it when nothing changes", () => {
    const warnOnly = now("warnOnly");
    const on = modeChange(warnOnly, "warnOnly", "protect", DATA.riskIncrease.warnOnly.protect, en);
    expect(on.risk).toBe("down");
    expect(on.rows[0]?.worse).toBe(false);
    // Warn-only acts no more than off: the same headroom.
    const off = now("off");
    const same = modeChange(off, "off", "warnOnly", DATA.riskIncrease.off.warnOnly, en);
    expect(same.risk).toBe("same");
    // Nothing moves, so nothing is drawn.
    expect(same.headroom).toBeNull();
  });

  it("has nothing to compare without an account", () => {
    expect(modeChange(null, "protect", "off", true, en)).toEqual({
      risk: "up",
      rows: [],
      headroom: null,
    });
    expect(modeChange(null, "off", "protect", false, en)).toEqual({
      risk: "same",
      rows: [],
      headroom: null,
    });
  });
});

describe("the warn-only suggestion, done by hand", () => {
  it("lowers risk and marks where the other venue gives up room", () => {
    const scenario = DATA.scenarios.warnOnly;
    const before = now("warnOnly");
    const after = scenario.suggestion?.after;
    if (after === undefined) {
      throw new Error("warnOnly suggests nothing");
    }
    const change = suggestionChange(before, after, en);
    expect(change.risk).toBe("down");
    const row = (id: string) => change.rows.find((candidate) => candidate.id === id);
    // A top-up: Phoenix's margin level rises, Kamino's debt load rises with the loan.
    expect(row("marginLevel")?.worse).toBe(false);
    expect(row("debtLoad")?.worse).toBe(true);
    expect(row("headroom")?.after).toBe(headroomText(after.notActing.risk.headroom, en));
    expect(row("netValue")?.worse).toBe(false);
    expect(change.headroom).toEqual({
      before: before.notActing.risk.headroom,
      after: after.notActing.risk.headroom,
    });
  });
});

describe("narrowing", () => {
  it("counts beyond the search as its edge", () => {
    const wide = { up: null, down: null, kamino: null, phoenix: null };
    expect(narrows(wide, { ...wide, up: 8_000 })).toBe(true);
    expect(narrows({ ...wide, down: -5_000 }, { ...wide, down: -6_000 })).toBe(false);
    expect(narrows({ ...wide, down: -5_000 }, { ...wide, down: -4_000 })).toBe(true);
  });
});
