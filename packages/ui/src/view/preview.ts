/**
 * "Before → after" for what the owner signs (docs/ux/risk-visualization.md, "Было →
 * станет"): a new mode of the autopilot, the warn-only suggestion done by hand, and funds
 * moved to or from a venue.
 */
import type { Mode } from "@ballast/math";
import type { Headroom, ModeView, State } from "@ballast/sdk/risk";
import type { I18n } from "../i18n.js";
import { boundsOf, headroomWords } from "./headroom.js";

export type RiskChange = "up" | "down" | "same";

/** What signing changes: the risk, the rows, and the portfolio's headroom if it moves. */
export interface Change {
  readonly risk: RiskChange;
  readonly rows: readonly ChangeRow[];
  /** Drawn as two bars when the numbers in the headroom row differ. */
  readonly headroom: { readonly before: Headroom; readonly after: Headroom } | null;
}

export interface ChangeRow {
  readonly id: "headroom" | "marginLevel" | "debtLoad" | "netValue";
  readonly label: string;
  readonly before: string;
  readonly after: string;
  /** Risk grows in this row: the "watch" icon marks it. */
  readonly worse: boolean;
}

/** What a mode makes of the account: acting in the protect mode, watching in the others. */
export function viewOf(state: State, mode: Mode): ModeView {
  return mode === "protect" ? state.protect : state.notActing;
}

/** Headroom in one cell: "+45% / −58%". */
export function headroomText(headroom: Headroom, i18n: I18n): string {
  return headroomWords(headroom, i18n).hero.join(" / ");
}

/** Whether headroom narrows on either side. Beyond the search counts as the search's edge. */
export function narrows(before: Headroom, after: Headroom): boolean {
  const a = boundsOf(before);
  const b = boundsOf(after);
  return b.up.move < a.up.move || b.down.move > a.down.move;
}

function headroomRow(before: Headroom, after: Headroom, i18n: I18n): ChangeRow {
  return {
    id: "headroom",
    label: i18n.t("preview.row.headroom"),
    before: headroomText(before, i18n),
    after: headroomText(after, i18n),
    worse: narrows(before, after),
  };
}

/** The headroom pair to draw, when its row shows a change. */
function moved(row: ChangeRow, before: Headroom, after: Headroom): Change["headroom"] {
  return row.before === row.after ? null : { before, after };
}

/**
 * A new mode: risk goes up exactly when the rule says the change weakens protection
 * (`increase`), otherwise down if headroom changes and the same if it doesn't.
 */
export function modeChange(
  state: State | null,
  from: Mode,
  to: Mode,
  increase: boolean,
  i18n: I18n,
): Change {
  if (state === null) {
    return { risk: increase ? "up" : "same", rows: [], headroom: null };
  }
  const before = viewOf(state, from).risk.headroom;
  const after = viewOf(state, to).risk.headroom;
  const row = headroomRow(before, after, i18n);
  const risk = increase ? "up" : row.before === row.after ? "same" : "down";
  return { risk, rows: [row], headroom: moved(row, before, after) };
}

/**
 * New thresholds for the autopilot, in the mode `mode`: `before` and `after` are the account
 * under the settings in force and under the new ones. Risk goes up exactly when the rule says
 * the change weakens protection (`increase`), as for a new mode.
 */
export function settingsChange(
  before: State | null,
  after: State | null,
  mode: Mode,
  increase: boolean,
  i18n: I18n,
): Change {
  if (before === null || after === null) {
    return { risk: increase ? "up" : "same", rows: [], headroom: null };
  }
  const from = viewOf(before, mode).risk.headroom;
  const to = viewOf(after, mode).risk.headroom;
  const row = headroomRow(from, to, i18n);
  const risk = increase ? "up" : row.before === row.after ? "same" : "down";
  return { risk, rows: [row], headroom: moved(row, from, to) };
}

/**
 * The warn-only suggestion done by the owner: the venues' levels, headroom and net value.
 * It is the rule's remedy for a venue out of its band, so risk goes down; a row in which
 * the other venue gives up some room, such as Kamino's debt load after a top-up, says so.
 */
export function suggestionChange(before: State, after: State, i18n: I18n): Change {
  return { ...stateChange(before, after, "warnOnly", i18n), risk: "down" };
}

/**
 * A venue's level before and after: in whole percents, or in tenths when whole percents
 * would show a change as none.
 */
function levels(
  before: number | null,
  after: number | null,
  i18n: I18n,
): readonly [string, string] {
  const text = (value: number | null, options: { fractionDigits?: number }) =>
    value === null ? "—" : i18n.bps(value, options);
  const whole = [text(before, {}), text(after, {})] as const;
  return before !== after && whole[0] === whole[1]
    ? [text(before, { fractionDigits: 1 }), text(after, { fractionDigits: 1 })]
    : whole;
}

/**
 * An account before and after an operation, under the autopilot's `mode`: the venues'
 * levels, headroom and net value. Risk goes up when headroom narrows on either side and
 * down when it only widens. Headroom that doesn't move, as when it is beyond the search on
 * both sides, leaves the verdict to the venues' levels: up if one gets worse and none
 * better, down if one gets better and none worse, the same otherwise. So a row marked
 * worse never stands under "risk stays the same" alone.
 */
export function stateChange(before: State, after: State, mode: Mode, i18n: I18n): Change {
  const levelBefore = before.account.phoenix.marginLevel;
  const levelAfter = after.account.phoenix.marginLevel;
  const loadBefore = before.account.kamino.debtLoad;
  const loadAfter = after.account.kamino.debtLoad;
  const [marginWas, marginIs] = levels(levelBefore, levelAfter, i18n);
  const [loadWas, loadIs] = levels(loadBefore, loadAfter, i18n);
  const both = levelBefore !== null && levelAfter !== null;
  const worse = { margin: both && levelAfter < levelBefore, load: loadAfter > loadBefore };
  const better = (both && levelAfter > levelBefore) || loadAfter < loadBefore;
  const headroomBefore = viewOf(before, mode).risk.headroom;
  const headroomAfter = viewOf(after, mode).risk.headroom;
  const headroomLine = headroomRow(headroomBefore, headroomAfter, i18n);
  const venues = worse.margin || worse.load;
  return {
    risk: headroomLine.worse
      ? "up"
      : headroomLine.before !== headroomLine.after
        ? "down"
        : venues === better
          ? "same"
          : venues
            ? "up"
            : "down",
    rows: [
      {
        id: "marginLevel",
        label: i18n.t("preview.row.marginLevel"),
        before: marginWas,
        after: marginIs,
        worse: worse.margin,
      },
      {
        id: "debtLoad",
        label: i18n.t("preview.row.debtLoad"),
        before: loadWas,
        after: loadIs,
        worse: worse.load,
      },
      headroomLine,
      {
        id: "netValue",
        label: i18n.t("preview.row.netValue"),
        before: i18n.usd(before.account.netValue),
        after: i18n.usd(after.account.netValue),
        worse: false,
      },
    ],
    headroom: moved(headroomLine, headroomBefore, headroomAfter),
  };
}
