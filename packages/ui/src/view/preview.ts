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
 * The warn-only suggestion done by the owner: the venues' levels, headroom and net value.
 * It is the rule's remedy for a venue out of its band, so risk goes down; a row in which
 * the other venue gives up some room, such as Kamino's debt load after a top-up, says so.
 */
export function suggestionChange(before: State, after: State, i18n: I18n): Change {
  return { ...stateChange(before, after, "warnOnly", i18n), risk: "down" };
}

/**
 * An account before and after an operation, under the autopilot's `mode`: the venues'
 * levels, headroom and net value. Risk goes up when headroom narrows on either side, down
 * when it only widens, and stays when it doesn't move.
 */
export function stateChange(before: State, after: State, mode: Mode, i18n: I18n): Change {
  const level = (state: State) => {
    const value = state.account.phoenix.marginLevel;
    return value === null ? "—" : i18n.bps(value);
  };
  const levelBefore = before.account.phoenix.marginLevel;
  const levelAfter = after.account.phoenix.marginLevel;
  const headroomBefore = viewOf(before, mode).risk.headroom;
  const headroomAfter = viewOf(after, mode).risk.headroom;
  const headroomLine = headroomRow(headroomBefore, headroomAfter, i18n);
  return {
    risk: headroomLine.worse ? "up" : headroomLine.before === headroomLine.after ? "same" : "down",
    rows: [
      {
        id: "marginLevel",
        label: i18n.t("preview.row.marginLevel"),
        before: level(before),
        after: level(after),
        worse: levelBefore !== null && levelAfter !== null && levelAfter < levelBefore,
      },
      {
        id: "debtLoad",
        label: i18n.t("preview.row.debtLoad"),
        before: i18n.bps(before.account.kamino.debtLoad),
        after: i18n.bps(after.account.kamino.debtLoad),
        worse: after.account.kamino.debtLoad > before.account.kamino.debtLoad,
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
