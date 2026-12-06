/**
 * "What if": the account after a move of crypto prices, in words
 * (docs/ux/risk-visualization.md, "Что если").
 */
import type { Mode } from "@ballast/math";
import type { ActionTotal, Venue, WhatIf } from "@ballast/sdk/risk";
import type { I18n } from "../i18n.js";
import type { Today } from "./headroom.js";
import { SEARCH_LIMIT } from "./headroom.js";

/** The slider's range and steps, in basis points of move. */
export const WHAT_IF_MIN = -SEARCH_LIMIT;
export const WHAT_IF_MAX = SEARCH_LIMIT;
export const WHAT_IF_STEP = 100;
export const WHAT_IF_PAGE = 1_000;

/** The point of the grid for `move`, which is on the grid's 1% steps. */
export function whatIfAt(points: readonly WhatIf[], move: number): WhatIf {
  const point = points.find((candidate) => candidate.move === move);
  if (point === undefined) {
    throw new RangeError(`no "what if" point for a move of ${move} bps`);
  }
  return point;
}

/**
 * A move typed in the field: "30", "+30", "−30" or "-30", with or without "%", in whole
 * percent. `null` for an empty field; `"invalid"` for anything else or anything past ±90%.
 */
export function parseMove(text: string): number | null | "invalid" {
  const trimmed = text.trim().replace(/\s*%$/u, "").replace(/^[−–]/u, "-");
  // Nothing, or only a sign so far: nothing to answer yet, and nothing wrong.
  if (trimmed === "" || trimmed === "+" || trimmed === "-") {
    return null;
  }
  if (!/^[+-]?\d{1,3}$/u.test(trimmed)) {
    return "invalid";
  }
  const move = Number(trimmed) * 100;
  return move < WHAT_IF_MIN || move > WHAT_IF_MAX ? "invalid" : move + 0;
}

/** The slider's value for a screen reader, in words: "a fall of 30%". */
export function moveValueText(move: number, i18n: I18n): string {
  const direction = move > 0 ? "up" : move < 0 ? "down" : "none";
  return i18n.t("headroom.whatIf.valueText", { direction, move: i18n.bps(Math.abs(move)) });
}

/** The answer under the slider. */
export interface WhatIfAnswer {
  /** "Net value would be $19,973". */
  readonly netValue: string;
  /** What the autopilot does on the way: a lead-in and one line per kind of action. */
  readonly actions: { readonly lead: string; readonly items: readonly string[] };
  /**
   * The reader's own position at this move (the wallet check): the first thing they ask,
   * so said first.
   */
  readonly held: string | null;
  /** Which venue would have liquidated, with Ballast or without. */
  readonly venues: readonly string[];
  /**
   * Past the headroom. `serious` where the portfolio is at risk (shown with the "at risk"
   * sign); otherwise the autopilot only reduces positions, and nothing is liquidated.
   */
  readonly beyond: { readonly text: string; readonly serious: boolean } | null;
}

/**
 * The answer for `point` when the autopilot is in `mode`. `held`, the reader's own position
 * where it isn't this portfolio (the wallet check), is what the answer compares with, in
 * place of each venue on its own.
 */
export function whatIfAnswer(
  point: WhatIf,
  mode: Mode,
  i18n: I18n,
  today?: bigint,
  held: Today | null = null,
): WhatIfAnswer {
  const protecting = mode === "protect";
  const venue = (id: Venue) => i18n.t(id === "kamino" ? "venue.kamino" : "venue.phoenix");
  let actions: WhatIfAnswer["actions"];
  if (!protecting) {
    actions = { lead: i18n.t("headroom.whatIf.notProtecting", { mode }), items: [] };
  } else if (point.actions.length === 0) {
    actions = { lead: i18n.t("headroom.whatIf.noAction"), items: [] };
  } else {
    const count = point.actions.reduce((sum, total) => sum + total.count, 0);
    actions = {
      lead: i18n.t("headroom.whatIf.actions", { count }),
      items: point.actions.map((total) => actionLine(total, i18n)),
    };
  }
  const venues =
    held !== null
      ? point.liquidated.map((id) => i18n.t("headroom.whatIf.liquidated", { venue: venue(id) }))
      : protecting
        ? [
            ...point.alone
              .filter((id) => !point.liquidated.includes(id))
              .map((id) => i18n.t("headroom.whatIf.aloneLiquidated", { venue: venue(id) })),
            ...point.liquidated.map((id) =>
              i18n.t("headroom.whatIf.liquidated", { venue: venue(id) }),
            ),
          ]
        : point.alone.map((id) => i18n.t("headroom.whatIf.venueLiquidated", { venue: venue(id) }));
  return {
    // Where the sum reads the same as today's, by no move or a hedged one, it stays.
    // Beside the reader's own position, whose net value it is: the portfolio with Crossfeed.
    netValue: i18n.t(
      point.move === 0 || (today !== undefined && i18n.usd(today) === i18n.usd(point.netValue))
        ? held === null
          ? "headroom.whatIf.netValue.same"
          : "headroom.whatIf.withBallast.netValue.same"
        : held === null
          ? "headroom.whatIf.netValue"
          : "headroom.whatIf.withBallast.netValue",
      { value: i18n.usd(point.netValue) },
    ),
    actions,
    held: held === null ? null : heldLine(point.move, held, i18n),
    venues,
    beyond: point.beyond ? beyondOf(point, protecting, i18n) : null,
  };
}

/**
 * Past the headroom: at risk where a venue liquidates or the autopilot asks for help, or
 * where it doesn't act at all; where it only reduces positions, said calmly, with what it
 * costs (a hedge cut leaves the portfolio moving partly with crypto).
 */
function beyondOf(point: WhatIf, protecting: boolean, i18n: I18n): WhatIfAnswer["beyond"] {
  if (!protecting) {
    return { text: i18n.t("headroom.whatIf.beyondUnprotected"), serious: true };
  }
  const kinds = new Set(point.actions.map((total) => total.kind));
  if (point.liquidated.length > 0 || kinds.has("noRemedy")) {
    return { text: i18n.t("headroom.whatIf.beyond"), serious: true };
  }
  return {
    text: i18n.t(
      kinds.has("reduceTrading") ? "headroom.whatIf.beyond.cut" : "headroom.whatIf.beyond.reduce",
    ),
    serious: false,
  };
}

/** The reader's position today at `move`: liquidated by a venue past its bound, or not. */
function heldLine(move: number, held: Today, i18n: I18n): string {
  const fallen = held.down?.range === "within" && move <= held.down.move;
  const risen = held.up?.range === "within" && move >= held.up.move;
  return fallen || risen
    ? i18n.t("headroom.whatIf.held.liquidated", {
        venue: i18n.t(fallen ? "venue.kamino" : "venue.phoenix"),
      })
    : i18n.t("headroom.whatIf.held.kept");
}

/** One kind of action on the way, in the future tense. */
export function actionLine(total: ActionTotal, i18n: I18n): string {
  switch (total.kind) {
    case "topUpTrading":
    case "repayLending":
    case "returnExcess":
      return i18n.t(`headroom.whatIf.action.${total.kind}`, {
        count: total.count,
        amount: i18n.usd(total.amount),
      });
    case "reduceTrading":
      return i18n.t("headroom.whatIf.action.reduceTrading", {
        count: total.count,
        fraction: i18n.bps(total.fraction),
      });
    case "reduceLending":
      return i18n.t("headroom.whatIf.action.reduceLending", {
        count: total.count,
        amount: i18n.usd(total.collateral),
      });
    case "noRemedy":
      return i18n.t("headroom.whatIf.action.noRemedy");
  }
}
