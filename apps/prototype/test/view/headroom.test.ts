import {
  axisFor,
  barsFor,
  boundsOf,
  compareBars,
  compareMoves,
  headroomRows,
  headroomWords,
  movesOf,
  NARROW_TICK,
  positionOf,
  scaleFor,
  TICK_GAP,
  tickLabels,
  ticksFor,
  WIDE_TICK,
} from "@ballast/ui";
import { describe, expect, it } from "vitest";
import { createI18n } from "../../src/app/i18n.js";
import { DATA } from "../../src/data/scenarios.generated.js";
import type { Headroom } from "../../src/model/data.js";

const ru = createI18n("ru");
const en = createI18n("en");
const NB = " ";

const headroomOf = (id: "calm" | "warnOnly" | "acting"): Headroom => {
  const now = DATA.scenarios[id].now;
  if (now === null) {
    throw new Error("no account");
  }
  return id === "warnOnly" ? now.notActing.risk.headroom : now.protect.risk.headroom;
};

describe("headroom words", () => {
  it("say the same numbers in the hero, the header and the caption", () => {
    // calm: the portfolio is at risk from +60.5%; no fall within 90% puts it at risk.
    const words = headroomWords(headroomOf("calm"), ru);
    expect(words.hero).toEqual([`+60${NB}%`, `дальше −90${NB}%`]);
    expect(words.header).toBe(`Запас хода: падение больше 90${NB}% · рост 60${NB}%`);
    expect(words.summary).toBe(
      `Крипта может вырасти на 60${NB}% или упасть больше чем на 90${NB}%, прежде чем портфель окажется под угрозой.`,
    );
    expect(words.compare).toBe(
      `Без Crossfeed Phoenix ликвидировал бы хедж при росте крипты на 14${NB}%, а Kamino — заём при падении на 45${NB}%.`,
    );
  });

  it("round towards zero, so headroom is never overstated", () => {
    // Kamino alone liquidates at −45.79%: it reads −45%, not −46%.
    expect(headroomRows(boundsOf(headroomOf("calm")), en)[1]?.fall).toBe("−45%");
  });

  it("speak English too", () => {
    const words = headroomWords(headroomOf("warnOnly"), en);
    expect(words.summary).toBe(
      "Crypto can rise 7.8% or fall 49% before your portfolio is at risk.",
    );
  });
});

describe("headroom axis", () => {
  it("reaches 10% past the farthest point, rounded out to a tick", () => {
    const bounds = boundsOf(headroomOf("calm"));
    // Points: +60.5% (portfolio), −90% (beyond), −45.8% (Kamino), +14.3% (Phoenix).
    expect(axisFor(movesOf(bounds), WIDE_TICK)).toEqual({
      min: -10_000,
      max: 8_000,
      ticks: [-10_000, -8_000, -6_000, -4_000, -2_000, 0, 2_000, 4_000, 6_000, 8_000],
    });
    expect(axisFor(movesOf(bounds), NARROW_TICK).ticks).toEqual([
      -10_000, -5_000, 0, 5_000, 10_000,
    ]);
  });

  it("is never narrower than ±40%, so a small headroom doesn't look large", () => {
    const small: Headroom = { up: 500, down: -700, kamino: -900, phoenix: 300 };
    expect(axisFor(movesOf(boundsOf(small)), WIDE_TICK)).toMatchObject({ min: -4_000, max: 4_000 });
  });

  it("places moves from 0 to 100 and clamps what lies outside", () => {
    const axis = { min: -10_000, max: 8_000, ticks: [] };
    expect(positionOf(-10_000, axis)).toBe(0);
    expect(positionOf(0, axis)).toBeCloseTo(55.56, 2);
    expect(positionOf(9_000, axis)).toBe(100);
  });
});

describe("headroom ticks", () => {
  // calm: every 20% the axis runs −100%…+80%, every 50% it runs −100%…+100%.
  const bounds = boundsOf(headroomOf("calm"));
  // A stand-in for the measured width: 8 px a character.
  const widthOf = (label: string) => label.length * 8;
  const shownLabels = (ticks: readonly { label: string; shown: boolean }[]) =>
    ticks.filter((tick) => tick.shown).map((tick) => tick.label);

  it("are every 20% where all their labels fit", () => {
    const { axis, ticks } = scaleFor(movesOf(bounds), 1_000, widthOf, en);
    expect(axis).toEqual(axisFor(movesOf(bounds), WIDE_TICK));
    expect(ticks.every((tick) => tick.shown)).toBe(true);
  });

  it("are every 50% where they don't, as on a phone", () => {
    const { axis, ticks } = scaleFor(movesOf(bounds), 300, widthOf, en);
    expect(axis).toEqual(axisFor(movesOf(bounds), NARROW_TICK));
    expect(shownLabels(ticks)).toEqual(["−100%", "−50%", "0%", "+50%", "+100%"]);
  });

  it("keep more room beside an end's label: crowded there, the scale goes every 50%", () => {
    // 621 px, every 20%: "−100%" takes 0–40 px, aligned inward; "−80%" starts at 53 px, 13 px
    // from it. Far enough for two middle labels, too close beside an end.
    const { axis } = scaleFor(movesOf(bounds), 621, widthOf, en);
    expect(axis).toEqual(axisFor(movesOf(bounds), NARROW_TICK));
  });

  it("leave out a label that would touch its neighbour, but keep the tick", () => {
    // 254 px: "−100%" takes 0–40 px, aligned inward; "−50%", centred at 63.5 px, would start
    // at 47.5 px, closer than the gap.
    const { axis, ticks } = scaleFor(movesOf(bounds), 254, widthOf, en);
    expect(ticks.map((tick) => tick.move)).toEqual(axis.ticks);
    expect(shownLabels(ticks)).toEqual(["−100%", "0%", "+100%"]);
  });

  it("label the ends first, then zero, then the rest from zero outward", () => {
    const axis = axisFor(movesOf(bounds), NARROW_TICK);
    // 100 px: the ends fit side by side; zero, between them, doesn't.
    expect(shownLabels(ticksFor(axis, 100, widthOf, en))).toEqual(["−100%", "+100%"]);
    // 260 px, narrow ends and wide middles: "−50%" (35–95 px) would fit beside "−100%"
    // (0–16 px), but not beside zero (100–160 px), which comes first.
    const narrowEnds = (label: string) => (label === "−100%" || label === "+100%" ? 16 : 60);
    expect(shownLabels(ticksFor(axis, 260, narrowEnds, en))).toEqual(["−100%", "0%", "+100%"]);
  });

  it("keep their labels apart by the gap", () => {
    const { ticks } = scaleFor(movesOf(bounds), 254, widthOf, en);
    const spans = ticks
      .filter((tick) => tick.shown)
      .map((tick) => {
        const x = (tick.at / 100) * 254;
        const w = widthOf(tick.label);
        return tick.at <= 0 ? [x, x + w] : tick.at >= 100 ? [x - w, x] : [x - w / 2, x + w / 2];
      });
    for (let i = 1; i < spans.length; i++) {
      expect((spans[i]?.[0] ?? 0) - (spans[i - 1]?.[1] ?? 0)).toBeGreaterThanOrEqual(TICK_GAP);
    }
  });

  it("are measured in advance for both spacings", () => {
    expect(tickLabels(movesOf(bounds), en)).toEqual([
      "−100%",
      "−80%",
      "−60%",
      "−40%",
      "−20%",
      "0%",
      "+20%",
      "+40%",
      "+60%",
      "+80%",
      "−50%",
      "+50%",
      "+100%",
    ]);
  });
});

describe("headroom bars", () => {
  const bounds = boundsOf(headroomOf("calm"));
  const axis = axisFor(movesOf(bounds), WIDE_TICK);

  it("draw the portfolio between its bounds and each venue from its point off the axis", () => {
    const [portfolio, kamino, phoenix] = barsFor(bounds, axis, 640, ru);
    expect(portfolio).toMatchObject({
      tone: "subject",
      label: "Портфель с Crossfeed",
      from: { mark: "beyond", label: `дальше −90${NB}%` },
      to: { mark: "point", label: `+60${NB}%` },
    });
    expect(kamino).toMatchObject({
      tone: "context",
      label: "Kamino без Crossfeed",
      from: { mark: "point", label: `−45${NB}%` },
      to: { mark: "open", label: null, at: 100 },
    });
    expect(phoenix).toMatchObject({
      label: "Phoenix без Crossfeed",
      from: { mark: "open", at: 0 },
      to: { mark: "point", label: `+14${NB}%` },
    });
  });

  it("put a label inside the bar when it doesn't fit outside the end", () => {
    // "beyond −90%" sits 5.6% from the left edge: no room outside, wide screen or not.
    const [wide] = barsFor(bounds, axis, 1_000, en);
    const [phone] = barsFor(bounds, axis, 300, en);
    expect(wide?.from.placement).toBe("inside");
    expect(phone?.from.placement).toBe("inside");
    // +60% has 17.5% of the width to its right: enough on a wide screen, not on a phone.
    expect(wide?.to.placement).toBe("outside");
    expect(phone?.to.placement).toBe("inside");
  });
});

describe("headroom before and after", () => {
  // calm: with the autopilot +60.5% / beyond −90%; warn-only, as Kamino and Phoenix alone.
  const calm = DATA.scenarios.calm.now;
  if (calm === null) {
    throw new Error("no account");
  }
  const before = calm.protect.risk.headroom;
  const after = calm.notActing.risk.headroom;

  it("put both on one axis that shows every end", () => {
    const moves = compareMoves(before, after);
    const { up, down } = boundsOf(before);
    const { up: upAfter, down: downAfter } = boundsOf(after);
    expect(moves).toEqual([up.move, down.move, upAfter.move, downAfter.move]);
  });

  it("draw the portfolio before the change as context and after it as the subject", () => {
    const axis = axisFor(compareMoves(before, after), NARROW_TICK);
    const [was, will] = compareBars(before, after, axis, 600, en);
    expect(was).toMatchObject({
      id: "before",
      label: "Before",
      tone: "context",
      from: { mark: "beyond", label: "beyond −90%" },
      to: { mark: "point", label: "+60%" },
    });
    expect(will).toMatchObject({
      id: "after",
      label: "After",
      tone: "subject",
      from: { mark: "point", label: "−45%" },
      to: { mark: "point", label: "+14%" },
    });
  });
});

describe("headroom table", () => {
  it("has a row per bar and says where a venue never liquidates", () => {
    expect(headroomRows(boundsOf(headroomOf("acting")), en)).toEqual([
      { id: "portfolio", label: "Portfolio with Crossfeed", fall: "−67%", rise: "beyond +90%" },
      { id: "kamino", label: "Kamino alone", fall: "−20%", rise: "never" },
      { id: "phoenix", label: "Phoenix alone", fall: "never", rise: "+14%" },
    ]);
  });
});
