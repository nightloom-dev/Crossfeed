/**
 * "Before → after" for what the owner signs (docs/ux/risk-visualization.md, "Было →
 * станет"): a new mode of the autopilot, the warn-only suggestion done by hand, and funds
 * moved to or from a venue.
 */
import type { Mode } from "@ballast/math";
import type { Headroom, ModeView, State } from "@ballast/sdk/risk";
import type { I18n } from "../i18n.js";
import {
  type Bound,
  boundsOf,
  edgesOf,
  headroomWords,
  shortBound,
  unsignedBound,
} from "./headroom.js";
import { usdTogether } from "./i18n.js";

/**
 * `cut`: headroom narrows only on the rise, where the autopilot starts closing part of the hedge
 * and nothing is liquidated: said as that, not as a liquidation risk.
 */
export type RiskChange = "up" | "down" | "same" | "cut";

/** The sides of a headroom row: where it ends, left for a fall and right for a rise. */
export type CutSide = "left" | "right";

/** A hedge this close to its last share, half a percent, isn't called worse. */
const HEDGE_SLACK = 50;

/** How far crypto can move in a day, 15%: headroom narrowed to it is said loudly. */
export const DAY_MOVE_BPS = 1_500;

/** A move shown as a day's or less: "15%" counts, whatever its fraction past it. */
function withinDay(move: number): boolean {
  return Math.abs(move) < DAY_MOVE_BPS + 100;
}

/**
 * A mode that doesn't move money: what a venue liquidates first, and where, once the owner
 * doesn't act. `thin` when it is a day's move or less away.
 */
export interface Watching {
  readonly mode: "off" | "warnOnly";
  readonly side: "fall" | "rise";
  readonly move: string;
  readonly thin: boolean;
}

/** The side where headroom gets thinner than a day's move, and how far it still reaches. */
export interface Thin {
  readonly side: "fall" | "rise";
  readonly move: string;
  /** Past it the autopilot starts closing the hedge; nothing is liquidated there. */
  readonly cut: boolean;
}

/** What signing changes: the risk, the rows, and the portfolio's headroom if it moves. */
export interface Change {
  readonly risk: RiskChange;
  /**
   * Risk goes up only a little: headroom doesn't move and the account stays healthy, inside
   * the autopilot's bands. Said calmly, so a real warning still stands out.
   */
  readonly slight?: boolean;
  /**
   * Settings got stricter and headroom stays where it is (far out, as a rule): nothing gets
   * riskier, and the autopilot acts sooner.
   */
  readonly sooner?: boolean;
  readonly rows: readonly ChangeRow[];
  /**
   * The hedge moves away from JLP's crypto: `under` leaves some of it unhedged, `over` shorts
   * more than the JLP holds. Said apart from the liquidation risk, which it doesn't change.
   */
  readonly hedge?: "under" | "over" | null;
  /**
   * The hedge covers more of JLP's crypto: price risk goes down, said first, apart from the
   * liquidation risk that the new shorts' margin may raise.
   */
  readonly covers?: { readonly before: string; readonly after: string } | null;
  /** What the shorts hold beyond the JLP's crypto after signing, in dollars: "$1,400". */
  readonly extra?: string;
  /**
   * Headroom narrows below a day's move on one side: the verdict says how far moving money
   * still reaches there, as a third, louder step after "goes up".
   */
  readonly thin?: Thin | null;
  /** A mode that moves no money: the liquidation it leaves to the owner. */
  readonly watching?: Watching | null;
  /** Where the hedge's cut starts on the rise after signing, for `cut`: "84%". */
  readonly cutAt?: string;
  /**
   * Drawn as two bars when the numbers in the headroom row differ; `cut` says on which sides
   * each ends at the hedge's cut rather than a liquidation.
   */
  readonly headroom: {
    readonly before: Headroom;
    readonly after: Headroom;
    readonly cut?: { readonly before: readonly CutSide[]; readonly after: readonly CutSide[] };
  } | null;
}

export interface ChangeRow {
  readonly id:
    | "collateral"
    | "margin"
    | "free"
    | "debt"
    | "hedge"
    /** Shorts beyond the JLP's crypto, in dollars. */
    | "extra"
    | "headroom"
    | "marginLevel"
    | "debtLoad"
    | "netValue"
    /** A value of the autopilot's settings that changes: `setting.min`. */
    | `setting.${string}`
    /** A short that grows: `short.sol`. */
    | `short.${string}`;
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

/** Headroom in one cell: "fall 58% · rise 45%". */
export function headroomText(headroom: Headroom, i18n: I18n): string {
  const { fall, rise } = headroomWords(headroom, i18n);
  // A narrow cell breaks between the two halves, never inside "over 90%".
  const whole = (value: string) => value.replaceAll(" ", "\u00a0");
  return i18n.t("headroom.short", { down: whole(fall), up: whole(rise) });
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

/** The side where headroom narrows to less than a day's move, if any: the rise first. */
function thinSide(
  before: Headroom,
  after: Headroom,
  cuts: readonly CutSide[],
  i18n: I18n,
): Thin | null {
  const a = boundsOf(before);
  const b = boundsOf(after);
  if (b.up.range === "within" && b.up.move < a.up.move && withinDay(b.up.move)) {
    return { side: "rise", move: shortBound(b.up, i18n), cut: cuts.includes("right") };
  }
  if (b.down.range === "within" && b.down.move > a.down.move && withinDay(b.down.move)) {
    return { side: "fall", move: shortBound(b.down, i18n), cut: cuts.includes("left") };
  }
  return null;
}

/** The sides where `state`'s headroom ends at the hedge's cut, under `mode`. */
function cutSides(state: State, mode: Mode, i18n: I18n): readonly CutSide[] {
  return edgesOf(viewOf(state, mode).risk, mode, i18n)
    .filter((edge) => edge.past === "reduceTrading")
    .map((edge) => (edge.side === "fall" ? "left" : "right"));
}

/** The headroom pair to draw, when its row shows a change. */
function moved(row: ChangeRow, before: Headroom, after: Headroom): Change["headroom"] {
  return row.before === row.after ? null : { before, after };
}

/** The nearer liquidation of a mode that doesn't move money, if one is within the search. */
function watchingOf(headroom: Headroom, mode: "off" | "warnOnly", i18n: I18n): Watching | null {
  const b = boundsOf(headroom);
  const sides: readonly (readonly ["fall" | "rise", Bound])[] = [
    ["rise", b.up],
    ["fall", b.down],
  ];
  const nearest = sides
    .filter(([, bound]) => bound.range === "within")
    .sort(([, x], [, y]) => Math.abs(x.move) - Math.abs(y.move))[0];
  return nearest === undefined
    ? null
    : {
        mode,
        side: nearest[0],
        move: unsignedBound(nearest[1], i18n),
        thin: withinDay(nearest[1].move),
      };
}

/**
 * Whether signing leaves a liquidation a day's move away: the confirming button says so too.
 */
export function dangerous(change: Change | null): boolean {
  return (
    change !== null && ((change.thin != null && !change.thin.cut) || change.watching?.thin === true)
  );
}

/**
 * A new mode: risk goes up exactly when the rule says the change weakens protection
 * (`increase`), otherwise down if headroom changes and the same if it doesn't. A mode that
 * moves no money names the liquidation it leaves to the owner.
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
  const watching = increase && to !== "protect" ? watchingOf(after, to, i18n) : null;
  return { risk, watching, rows: [row], headroom: moved(row, before, after) };
}

/**
 * New thresholds for the autopilot, in the mode `mode`: `before` and `after` are the account
 * under the settings in force and under the new ones, `settings` the values that change. Risk goes up exactly when the rule says
 * the change weakens protection (`increase`), as for a new mode.
 */
export function settingsChange(
  before: State | null,
  after: State | null,
  mode: Mode,
  increase: boolean,
  i18n: I18n,
  settings: readonly ChangeRow[] = [],
): Change {
  if (before === null || after === null) {
    return { risk: increase ? "up" : "same", rows: settings, headroom: null };
  }
  const from = viewOf(before, mode).risk.headroom;
  const to = viewOf(after, mode).risk.headroom;
  const row = headroomRow(from, to, i18n);
  const risk = increase ? "up" : row.before === row.after ? "same" : "down";
  // The values that change come first: headroom far out may not move at all.
  return {
    risk,
    sooner: risk === "same" && settings.length > 0,
    rows: [...settings, row],
    headroom: moved(row, from, to),
  };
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
  // Where headroom narrows it is the warning; a venue's level is marked too only when the
  // account leaves "healthy", so a level still inside the autopilot's band isn't flagged.
  const flag = (row: boolean) => row && (!headroomLine.worse || after.health !== "ok");
  // The money that moves comes first: the venue that gains or loses it.
  const money = (
    [
      ["collateral", before.account.kamino.collateral, after.account.kamino.collateral],
      ["margin", before.account.phoenix.equity, after.account.phoenix.equity],
      ["free", before.account.idle, after.account.idle],
      ["debt", before.account.kamino.debt, after.account.kamino.debt],
    ] as const
  )
    .filter(([, was, is]) => was !== is)
    .map(([id, was, is]): ChangeRow => {
      const [shownWas = "", shownIs = ""] = usdTogether([was, is], i18n);
      return {
        id,
        label: i18n.t(`preview.row.${id}`),
        before: shownWas,
        after: shownIs,
        worse: false,
      };
    });
  const [netWas = "", netIs = ""] = usdTogether(
    [before.account.netValue, after.account.netValue],
    i18n,
  );
  // The hedge's share of JLP's crypto, where a change of collateral moves it.
  const hedgeWas = before.account.hedge ?? null;
  const hedgeIs = after.account.hedge ?? null;
  const shownHedge = (share: number) => i18n.bps(share, { fractionDigits: 0 });
  const hedgeMoved =
    hedgeWas !== null && hedgeIs !== null && shownHedge(hedgeWas) !== shownHedge(hedgeIs);
  // The share counts each asset up to what the JLP holds: it only falls short. Shorts beyond the
  // JLP's crypto are their own row, in dollars: a bet against it, not cover.
  const hedgeWorse = hedgeMoved && hedgeIs < hedgeWas - HEDGE_SLACK;
  const extraWas = before.account.hedgeExtra ?? 0n;
  const extraIs = after.account.hedgeExtra ?? 0n;
  const extraSlack = (after.account.kamino.collateral * BigInt(HEDGE_SLACK)) / 10_000n;
  const overGrows = extraIs > extraWas + extraSlack;
  const [extraBefore = "", extraAfter = ""] = usdTogether([extraWas, extraIs], i18n);
  const none = i18n.t("preview.none");
  const hedgeRows: ChangeRow[] = [
    ...(hedgeMoved
      ? [
          {
            id: "hedge",
            label: i18n.t("preview.row.hedge"),
            before: shownHedge(hedgeWas),
            after: shownHedge(hedgeIs),
            worse: hedgeWorse,
          } as const,
        ]
      : []),
    ...(overGrows || (extraWas > extraSlack && extraIs !== extraWas)
      ? [
          {
            id: "extra",
            label: i18n.t("preview.row.extra"),
            before: extraWas === 0n ? none : extraBefore,
            after: extraIs === 0n ? none : extraAfter,
            worse: overGrows,
          } as const,
        ]
      : []),
  ];
  const cutBefore = cutSides(before, mode, i18n);
  const cutAfter = cutSides(after, mode, i18n);
  const thin = thinSide(headroomBefore, headroomAfter, cutAfter, i18n);
  // Headroom narrows on the rise alone, to where the hedge is cut: no liquidation comes nearer.
  const was = boundsOf(headroomBefore);
  const is = boundsOf(headroomAfter);
  const onlyCut =
    headroomLine.worse &&
    is.up.move < was.up.move &&
    is.down.move <= was.down.move &&
    cutAfter.includes("right") &&
    after.health === "ok";
  const slight =
    !headroomLine.worse &&
    headroomLine.before === headroomLine.after &&
    venues &&
    !better &&
    before.health === "ok" &&
    after.health === "ok";
  return {
    slight,
    risk: onlyCut
      ? "cut"
      : headroomLine.worse
        ? "up"
        : headroomLine.before !== headroomLine.after
          ? "down"
          : venues === better
            ? "same"
            : venues
              ? "up"
              : "down",
    hedge: overGrows ? "over" : hedgeWorse ? "under" : null,
    covers:
      hedgeMoved && hedgeIs > hedgeWas + HEDGE_SLACK
        ? { before: shownHedge(hedgeWas), after: shownHedge(hedgeIs) }
        : null,
    extra: extraAfter,
    thin,
    ...(onlyCut ? { cutAt: shortBound(is.up, i18n) } : {}),
    rows: [
      ...money,
      ...hedgeRows,
      {
        id: "marginLevel",
        label: i18n.t("preview.row.marginLevel"),
        before: marginWas,
        after: marginIs,
        worse: flag(worse.margin),
      },
      {
        id: "debtLoad",
        label: i18n.t("preview.row.debtLoad"),
        before: loadWas,
        after: loadIs,
        worse: flag(worse.load),
      },
      headroomLine,
      {
        id: "netValue",
        label: i18n.t("preview.row.netValue"),
        before: netWas,
        after: netIs,
        worse: false,
      },
    ],
    headroom:
      headroomLine.before === headroomLine.after
        ? null
        : {
            before: headroomBefore,
            after: headroomAfter,
            cut: { before: cutBefore, after: cutAfter },
          },
  };
}
