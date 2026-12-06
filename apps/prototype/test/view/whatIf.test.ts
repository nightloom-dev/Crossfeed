import { moveValueText, parseMove, whatIfAnswer, whatIfAt } from "@ballast/ui";
import { describe, expect, it } from "vitest";
import { createI18n } from "../../src/app/i18n.js";
import { DATA } from "../../src/data/scenarios.generated.js";
import type { WhatIf } from "../../src/model/data.js";

const ru = createI18n("ru");
const en = createI18n("en");
const NB = " ";

const points = (id: "calm" | "warnOnly", view: "protect" | "notActing"): readonly WhatIf[] => {
  const now = DATA.scenarios[id].now;
  if (now === null) {
    throw new Error("no account");
  }
  return now[view].risk.whatIf;
};

describe("what if: the field", () => {
  it("takes whole percent with or without a sign", () => {
    expect(parseMove("30")).toBe(3_000);
    expect(parseMove("+30")).toBe(3_000);
    expect(parseMove("−30")).toBe(-3_000);
    expect(parseMove("-30 %")).toBe(-3_000);
    expect(parseMove(" 0 ")).toBe(0);
    expect(parseMove("-0")).toBe(0);
    // A sign alone is a move still being typed.
    expect(parseMove("−")).toBeNull();
    expect(parseMove("")).toBeNull();
  });

  it("refuses anything else and anything past ±90%", () => {
    for (const text of ["91", "-91", "30,5", "abc", "1e2", "--3"]) {
      expect(parseMove(text)).toBe("invalid");
    }
  });

  it("names the slider's value in words", () => {
    expect(moveValueText(-3_000, ru)).toBe(`падение на 30${NB}%`);
    expect(moveValueText(4_500, en)).toBe("a rise of 45%");
    expect(moveValueText(0, en)).toBe("no change");
  });
});

describe("what if: the answer", () => {
  it("says the net value stays when nothing moves", () => {
    const answer = whatIfAnswer(whatIfAt(points("calm", "protect"), 0), "protect", en);
    expect(answer.netValue).toMatch(/^Net value stays about \$/u);
  });

  it("lists what the autopilot does on the way, and what would happen without it", () => {
    const answer = whatIfAnswer(whatIfAt(points("calm", "protect"), 3_000), "protect", en);
    // A hedged move leaves net value where it was: without today's to compare, it becomes.
    expect(answer.netValue).toBe("Net value becomes about $20,000");
    expect(answer.actions.lead).toBe("The autopilot takes 5 actions:");
    expect(answer.actions.items).toEqual([
      "Borrows on Kamino and adds to Phoenix 5 times, $8,485 in all",
    ]);
    expect(answer.venues).toEqual([
      "Without Crossfeed, Phoenix would already have liquidated your position.",
    ]);
    expect(answer.beyond).toBeNull();
  });

  it("says the net value stays when a move leaves it reading the same as today's", () => {
    const grid = points("calm", "protect");
    const today = whatIfAt(grid, 0).netValue;
    const answer = whatIfAnswer(whatIfAt(grid, 3_000), "protect", en, today);
    expect(answer.netValue).toBe("Net value stays about $20,000");
  });

  it("says calmly past the headroom where the autopilot only cuts the hedge", () => {
    const answer = whatIfAnswer(whatIfAt(points("calm", "protect"), 6_100), "protect", ru);
    expect(answer.actions.items).toHaveLength(2);
    // Nothing is liquidated: no "at risk" for a hedge the autopilot closes in part.
    expect(answer.beyond).toEqual({
      text: "За пределом запаса хода автопилот закрывает часть хеджа, а не переносит деньги. Дальше портфель частично движется вместе с криптой; ликвидации нет.",
      serious: false,
    });
  });

  it("says the autopilot isn't protecting in the other modes", () => {
    const answer = whatIfAnswer(whatIfAt(points("warnOnly", "notActing"), 1_000), "warnOnly", en);
    expect(answer.actions.items).toEqual([]);
    expect(answer.actions.lead).toMatch(/warn/iu);
    expect(answer.venues).toEqual(["Phoenix would already have liquidated your position."]);
    expect(answer.beyond).toEqual({
      text: "This is past your headroom: the portfolio is at risk.",
      serious: true,
    });
  });

  it("finds the point of the grid for a move", () => {
    expect(whatIfAt(points("calm", "protect"), -9_000).move).toBe(-9_000);
    expect(() => whatIfAt(points("calm", "protect"), 150)).toThrow(RangeError);
  });
});
