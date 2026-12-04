/**
 * "What if": the account after a move of crypto prices, in words
 * (docs/ux/risk-visualization.md, "Что если").
 */
import type { Mode } from "@ballast/math";
import type { ActionTotal, Venue, WhatIf } from "@ballast/sdk/risk";
import type { I18n } from "../i18n.js";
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
  if (trimmed === "") {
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
  /** Which venue would have liquidated, with Ballast or without. */
  readonly venues: readonly string[];
  /** Past the headroom: the portfolio is at risk. Shown with the "at risk" sign. */
  readonly beyond: string | null;
}

/** The answer for `point` when the autopilot is in `mode`. */
export function whatIfAnswer(point: WhatIf, mode: Mode, i18n: I18n): WhatIfAnswer {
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
  const venues = protecting
    ? [
        ...point.alone
          .filter((id) => !point.liquidated.includes(id))
          .map((id) => i18n.t("headroom.whatIf.aloneLiquidated", { venue: venue(id) })),
        ...point.liquidated.map((id) => i18n.t("headroom.whatIf.liquidated", { venue: venue(id) })),
      ]
    : point.alone.map((id) => i18n.t("headroom.whatIf.venueLiquidated", { venue: venue(id) }));
  return {
    netValue: i18n.t("headroom.whatIf.netValue", { value: i18n.usd(point.netValue) }),
    actions,
    venues,
    beyond: point.beyond
      ? i18n.t(protecting ? "headroom.whatIf.beyond" : "headroom.whatIf.beyondUnprotected")
      : null,
  };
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
