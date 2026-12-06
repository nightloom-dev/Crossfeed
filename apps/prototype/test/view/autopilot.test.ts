import { describe, expect, it } from "vitest";
import { createI18n } from "../../src/app/i18n.js";
import { MINUTE } from "../../src/app/session.js";
import { DATA } from "../../src/data/scenarios.generated.js";
import {
  costLines,
  crashLine,
  doneTitle,
  historyDays,
  midSentence,
  modeChangeLine,
  suggestionLine,
  whyLine,
} from "../../src/view/autopilot.js";

const en = createI18n("en");
const ru = createI18n("ru");
const NB = " ";

// Days are counted on the reader's calendar: vitest.config.ts sets it to UTC.
const START = Date.UTC(2026, 11, 4, 10, 30);

describe("actions in words", () => {
  const record = DATA.scenarios.acting.now?.protect.acting[0];
  const settings = DATA.scenarios.acting.settings;

  it("say what was done, what is suggested and why", () => {
    if (record === undefined) {
      throw new Error("the acting scenario has an action in flight");
    }
    expect(doneTitle(record.action, en)).toMatch(/^Closed \d+% of each Phoenix position$/u);
    expect(whyLine(record, settings, en)).toBe(
      "Margin level fell to 597%, and Kamino can’t lend more: borrowing would push Kamino above its trigger.",
    );
    const suggestion = DATA.scenarios.warnOnly.suggestion?.action.action;
    if (suggestion === undefined) {
      throw new Error("warnOnly has a suggestion");
    }
    expect(suggestionLine(suggestion, ru)).toMatch(
      /^Занять [\d\s]+\s\$ в Kamino и внести на Phoenix$/u,
    );
  });

  it("show slippage only when positions or collateral were sold, never understated", () => {
    if (record === undefined) {
      throw new Error("the acting scenario has an action in flight");
    }
    const lines = costLines(record, en);
    expect(lines[0]).toBe("Network fee $0.002");
    expect(lines[1]).toMatch(/^Slippage \$\d/u);
    const topUp = DATA.scenarios.calm.history[0];
    expect(topUp === undefined ? [] : costLines(topUp, en)).toHaveLength(1);
  });
});

describe("history by day", () => {
  const calm = DATA.scenarios.calm;
  const days = historyDays(calm.history, calm.settings, calm.age, START, START, en);

  it("covers every day since the account opened, newest first", () => {
    // Opened 14 days before 10:30 on December 4: from November 20 to today.
    expect(days).toHaveLength(15);
    expect(days[0]?.heading).toBe("Today");
    expect(days[1]?.heading).toBe("Yesterday");
    expect(days.at(-1)?.heading).toBe("November 20, 2026");
  });

  it("counts a check a minute while the account existed", () => {
    // Today until 10:30; the opening day from 10:30; full days in between.
    expect(days[0]?.tally).toBe("630 checks, no action needed");
    expect(days[2]?.tally).toMatch(/^1,440 checks/u);
    expect(days.at(-1)?.tally).toMatch(/^810 checks/u);
  });

  it("puts each action on its day and tallies the day", () => {
    const items = days.flatMap((day) => day.items);
    expect(items).toHaveLength(calm.history.length);
    // The newest top-up happened 1,479 minutes (24 h 39 min) before 10:30: yesterday.
    expect(days[1]?.items[0]?.title).toMatch(
      /^Borrowed \$[\d,]+ on Kamino and added it to Phoenix$/u,
    );
    expect(days[1]?.tally).toBe("1,440 checks, 1 action");
    expect(days[1]?.items[0]?.time).toBe("9:51 AM");
  });

  it("counts on from the clock when the prototype skips ahead", () => {
    const later = historyDays(
      calm.history,
      calm.settings,
      calm.age,
      START,
      START + 60 * MINUTE,
      en,
    );
    expect(later[0]?.tally).toBe("690 checks, no action needed");
  });
});

describe("the crash line", () => {
  it("sums up the move, what the autopilot did and that nothing is needed from the owner", () => {
    const rally = DATA.scenarios.rally;
    const line = crashLine(rally.headline, rally.history, [], null, ru);
    expect(line).toMatch(
      new RegExp(
        `^Крипта выросла на 29${NB}% за 3 дня\\. Автопилот занял в Kamino и внёс на Phoenix [\\d\\s]+\\s\\$\\. Ваших действий не требуется\\.$`,
        "u",
      ),
    );
  });

  it("names what the autopilot is doing now and what the owner has to do", () => {
    const acting = DATA.scenarios.acting;
    const inFlight = acting.now?.protect.acting ?? [];
    const line = crashLine(acting.headline, acting.history, inFlight, "Borrow $100 on Kamino", en);
    expect(line).toContain("The autopilot is closing");
    expect(line?.endsWith("borrow $100 on Kamino.")).toBe(true);
    expect(crashLine(null, [], [], null, en)).toBeNull();
  });
});

describe("a change of mode", () => {
  it("names both modes and reads on inside a sentence", () => {
    expect(modeChangeLine("protect", "off", ru)).toBe("Режим «Защищать» → «Выключен»");
    expect(
      ru.t("autopilot.pending.applied.body", {
        change: midSentence(modeChangeLine("protect", "off", ru), ru),
      }),
    ).toBe("Изменение вступило в силу: режим «Защищать» → «Выключен».");
    expect(midSentence("Mode “Protect” → “Off”", en)).toBe("mode “Protect” → “Off”");
  });
});
