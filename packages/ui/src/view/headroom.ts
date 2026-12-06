/**
 * The headroom card as words and geometry (docs/ux/risk-visualization.md, "Запас хода"):
 * the hero number, the summary and the comparison, the bars on a shared axis and the
 * same values as a table. Components only draw what these functions return.
 */
import type { Mode } from "@ballast/math";
import type { Headroom, RiskMap, Venue, WhatIf } from "@ballast/sdk/risk";
import type { I18n } from "../i18n.js";

/** How far the model looks: a move of ±90%. Past it, headroom is "beyond". */
export const SEARCH_LIMIT = 9_000;

/** The axis never spans more than ±100% and never less than ±40%. */
const AXIS_LIMIT = 10_000;
const AXIS_MINIMUM = 4_000;
/** The axis reaches 10% past the farthest point. */
const AXIS_MARGIN = 1_000;

/** Ticks every 20% on a wide screen, every 50% on a phone. */
export const WIDE_TICK = 2_000;
export const NARROW_TICK = 5_000;

export type Range = "within" | "beyond";

/** A headroom bound as the words and the scale show it. */
export interface Bound {
  /** Where it is on the axis: the move, or ±90% when it lies beyond the search. */
  readonly move: number;
  readonly range: Range;
}

export function bound(move: number | null, direction: 1 | -1): Bound {
  return move === null
    ? { move: direction * SEARCH_LIMIT, range: "beyond" }
    : { move, range: "within" };
}

/**
 * A move on the scale, in the hero, the header and the table: signed, and rounded towards
 * zero so that headroom is never overstated. Beyond the search: "beyond −90%".
 */
export function signedBound(value: Bound, i18n: I18n): string {
  const text = i18n.bps(value.move, { sign: "always", rounding: "towardZero" });
  return value.range === "beyond" ? i18n.t("common.beyond", { value: text }) : text;
}

/**
 * A move where a label says its direction (the hero, the header, a preview's cell): its size
 * without a sign, rounded towards zero; beyond the search, "over 90%".
 */
export function shortBound(value: Bound, i18n: I18n): string {
  const text = i18n.bps(Math.abs(value.move), { rounding: "towardZero" });
  return value.range === "beyond" ? i18n.t("common.over", { value: text }) : text;
}

/** A move in a sentence: its size without a sign, the direction said in words. */
export function unsignedBound(value: Bound, i18n: I18n): string {
  return i18n.bps(Math.abs(value.move), { rounding: "towardZero" });
}

/** The portfolio's headroom both ways, and each venue's own. */
export interface Bounds {
  readonly up: Bound;
  readonly down: Bound;
  readonly kamino: Bound;
  readonly phoenix: Bound;
}

export function boundsOf(headroom: Headroom): Bounds {
  return {
    up: bound(headroom.up, 1),
    down: bound(headroom.down, -1),
    kamino: bound(headroom.kamino, -1),
    phoenix: bound(headroom.phoenix, 1),
  };
}

/** The card's words. */
export interface HeadroomWords {
  /** The rise, then the fall, signed: "+45%", "beyond −90%". */
  readonly hero: readonly [up: string, down: string];
  /** How far crypto can fall, without a sign: "58%", "over 90%". */
  readonly fall: string;
  /** How far crypto can rise, without a sign. */
  readonly rise: string;
  /** The header's line, "Headroom: fall 58% · rise 45%". */
  readonly header: string;
  /** The caption: the whole chart in one sentence. */
  readonly summary: string;
  /** What each venue would do without Ballast. */
  readonly compare: string;
}

export function headroomWords(headroom: Headroom, i18n: I18n): HeadroomWords {
  const { up, down, kamino, phoenix } = boundsOf(headroom);
  const hero = [signedBound(up, i18n), signedBound(down, i18n)] as const;
  const fall = shortBound(down, i18n);
  const rise = shortBound(up, i18n);
  return {
    hero,
    fall,
    rise,
    header: i18n.t("header.headroom", { down: fall, up: rise }),
    summary: i18n.t("headroom.summary", {
      up: unsignedBound(up, i18n),
      upRange: up.range,
      down: unsignedBound(down, i18n),
      downRange: down.range,
    }),
    compare: i18n.t("headroom.compare", {
      phoenix: unsignedBound(phoenix, i18n),
      phoenixRange: phoenix.range,
      kamino: unsignedBound(kamino, i18n),
      kaminoRange: kamino.range,
    }),
  };
}

/** The scale: from `min` to `max` (basis points of move), with ticks. */
export interface Axis {
  readonly min: number;
  readonly max: number;
  readonly ticks: readonly number[];
}

/** The points the headroom chart shows: the portfolio's bounds and each venue's own. */
export function movesOf(bounds: Bounds): readonly number[] {
  return [bounds.up.move, bounds.down.move, bounds.kamino.move, bounds.phoenix.move];
}

/**
 * The axis for points at `moves`: it reaches 10% past the farthest one, rounded out to a
 * tick, no narrower than ±40% (a small headroom must not look large) and no wider than ±100%.
 */
export function axisFor(moves: readonly number[], tick: number): Axis {
  const low = Math.min(...moves, 0) - AXIS_MARGIN;
  const high = Math.max(...moves, 0) + AXIS_MARGIN;
  const min = Math.max(-AXIS_LIMIT, Math.min(-AXIS_MINIMUM, Math.floor(low / tick) * tick));
  const max = Math.min(AXIS_LIMIT, Math.max(AXIS_MINIMUM, Math.ceil(high / tick) * tick));
  const ticks: number[] = [];
  for (let move = Math.ceil(min / tick) * tick; move <= max; move += tick) {
    ticks.push(move);
  }
  return { min, max, ticks };
}

/** Where `move` sits on `axis`, from 0 (left) to 100 (right), clamped. */
export function positionOf(move: number, axis: Axis): number {
  const share = (move - axis.min) / (axis.max - axis.min);
  return Math.min(100, Math.max(0, share * 100));
}

/** A tick on the scale, and whether its label shows. */
export interface Tick {
  readonly move: number;
  /** Position on the axis, 0–100. */
  readonly at: number;
  readonly label: string;
  readonly shown: boolean;
}

/** Pixels kept clear between two tick labels. */
export const TICK_GAP = 8;

/**
 * More room beside an end's label: aligned inward, it would otherwise sit closer to its
 * neighbour than the other labels sit to theirs, and the scale looks crowded at its ends.
 */
const END_GAP = 10;

/** How wide a label is drawn, in pixels. */
export type LabelWidth = (label: string) => number;

/**
 * The ticks of `axis` on a scale `width` pixels wide. Labels at the ends align inward, the
 * others centre on their tick. The ends and zero are labelled first, then the others from
 * zero outward; a label that would come within `TICK_GAP` of one already shown is left out,
 * while its tick and gridline stay.
 */
export function ticksFor(
  axis: Axis,
  width: number,
  widthOf: LabelWidth,
  i18n: I18n,
): readonly Tick[] {
  const ticks = axis.ticks.map((move) => ({
    move,
    at: positionOf(move, axis),
    label: i18n.move(move),
  }));
  const rank = ({ move, at }: { readonly move: number; readonly at: number }) =>
    at <= 0 || at >= 100 ? 0 : move === 0 ? 1 : 2;
  const order = [...ticks].sort((a, b) => rank(a) - rank(b) || Math.abs(a.move) - Math.abs(b.move));
  const taken: (readonly [left: number, right: number])[] = [];
  const shown = new Set<number>();
  for (const tick of order) {
    const extent = widthOf(tick.label);
    const x = (tick.at / 100) * width;
    const left = tick.at <= 0 ? x : tick.at >= 100 ? x - extent : x - extent / 2;
    const right = left + extent;
    if (taken.every(([from, to]) => right + TICK_GAP <= from || to + TICK_GAP <= left)) {
      const pad = tick.at <= 0 || tick.at >= 100 ? END_GAP : 0;
      taken.push([left - pad, right + pad]);
      shown.add(tick.move);
    }
  }
  return ticks.map((tick) => ({ ...tick, shown: shown.has(tick.move) }));
}

/** Every label the scale may draw, for both tick spacings: the chart measures them first. */
export function tickLabels(moves: readonly number[], i18n: I18n): readonly string[] {
  const ticks = [...axisFor(moves, WIDE_TICK).ticks, ...axisFor(moves, NARROW_TICK).ticks];
  return [...new Set(ticks.map((tick) => i18n.move(tick)))];
}

/**
 * The scale for a plot `width` pixels wide: ticks every 20% where all their labels fit,
 * every 50% where they don't, as on a phone.
 */
export function scaleFor(
  moves: readonly number[],
  width: number,
  widthOf: LabelWidth,
  i18n: I18n,
): { readonly axis: Axis; readonly ticks: readonly Tick[] } {
  const wide = axisFor(moves, WIDE_TICK);
  const wideTicks = ticksFor(wide, width, widthOf, i18n);
  if (wideTicks.every((tick) => tick.shown)) {
    return { axis: wide, ticks: wideTicks };
  }
  const narrow = axisFor(moves, NARROW_TICK);
  return { axis: narrow, ticks: ticksFor(narrow, width, widthOf, i18n) };
}

/** One end of a bar. */
export interface End {
  /** Position on the axis, 0–100. */
  readonly at: number;
  /**
   * `point`: where a venue liquidates, or where the portfolio comes at risk.
   * `beyond`: past the search; the bar stops at ±90% with an arrow.
   * `open`: the venue never liquidates this way; the bar runs off the axis with an arrow.
   */
  readonly mark: "point" | "beyond" | "open";
  /** The number at the end; none for an open end. */
  readonly label: string | null;
  /** Whether the label fits outside the end, or goes under the bar, inside. */
  readonly placement: "outside" | "inside";
}

export type BarId = "today" | "portfolio" | "kamino" | "phoenix";

/** The reader's own position today, without Ballast: where it liquidates each way. */
/** Where the reader's own position liquidates on each side; `null` where it never does. */
export interface Today {
  readonly down: Bound | null;
  readonly up: Bound | null;
}

export interface Bar {
  readonly id: BarId | "before" | "after";
  readonly label: string;
  /**
   * `subject`: the portfolio with Ballast, or after the change; `context`: a venue on its
   * own, or the portfolio before the change.
   */
  readonly tone: "subject" | "context";
  readonly from: End;
  readonly to: End;
}

/** How wide a label is likely to be, in pixels, at the label's size (14 px). */
export function labelWidth(text: string): number {
  return text.length * 8.5 + 8;
}

/** A bar's end at `value` on `axis`, for a scale `width` pixels wide; none: it runs off the axis. */
function endOf(
  value: Bound | null,
  side: "left" | "right",
  axis: Axis,
  width: number,
  i18n: I18n,
): End {
  if (value === null) {
    return { at: side === "left" ? 0 : 100, mark: "open", label: null, placement: "inside" };
  }
  const at = positionOf(value.move, axis);
  const label = signedBound(value, i18n);
  const room = ((side === "left" ? at : 100 - at) / 100) * width;
  return {
    at,
    mark: value.range === "beyond" ? "beyond" : "point",
    label,
    placement: room >= labelWidth(label) + 8 ? "outside" : "inside",
  };
}

/**
 * What the venues' own rows are called: each venue "alone" on an account's screens; where the
 * reader's own position is beside them (the wallet check), the same portfolio's venue "with
 * no autopilot", so the two are not taken for one.
 */
export type AloneLabel = "alone" | "noAutopilot";

const ALONE_KEYS = { alone: "headroom.alone", noAutopilot: "headroom.noAutopilot" } as const;

/** The bars for `bounds` on `axis`, for a scale `width` pixels wide; `today`'s first. */
export function barsFor(
  bounds: Bounds,
  axis: Axis,
  width: number,
  i18n: I18n,
  alone: AloneLabel = "alone",
  today: Today | null = null,
): readonly Bar[] {
  const end = (value: Bound | null, side: "left" | "right") =>
    endOf(value, side, axis, width, i18n);
  return [
    ...(today === null
      ? []
      : [
          {
            id: "today" as const,
            label: i18n.t("headroom.today.label"),
            tone: "context" as const,
            from: end(today.down, "left"),
            to: end(today.up, "right"),
          },
        ]),
    {
      id: "portfolio",
      label: i18n.t("headroom.withBallast"),
      tone: "subject",
      from: end(bounds.down, "left"),
      to: end(bounds.up, "right"),
    },
    {
      id: "kamino",
      label: i18n.t(ALONE_KEYS[alone], { venue: i18n.t("venue.kamino") }),
      tone: "context",
      from: end(bounds.kamino, "left"),
      to: end(null, "right"),
    },
    {
      id: "phoenix",
      label: i18n.t(ALONE_KEYS[alone], { venue: i18n.t("venue.phoenix") }),
      tone: "context",
      from: end(null, "left"),
      to: end(bounds.phoenix, "right"),
    },
  ];
}

/** The points of "before → after": the portfolio's bounds before the change and after it. */
export function compareMoves(before: Headroom, after: Headroom): readonly number[] {
  const a = boundsOf(before);
  const b = boundsOf(after);
  return [a.up.move, a.down.move, b.up.move, b.down.move];
}

/**
 * "Before → after" as two bars on one axis (docs/ux/risk-visualization.md, "Было →
 * станет"): the portfolio before the change, as context, and after it, as the subject.
 */
export function compareBars(
  before: Headroom,
  after: Headroom,
  axis: Axis,
  width: number,
  i18n: I18n,
): readonly Bar[] {
  const bar = (id: "before" | "after", headroom: Headroom, tone: Bar["tone"]): Bar => {
    const bounds = boundsOf(headroom);
    return {
      id,
      label: i18n.t(`preview.${id}`),
      tone,
      from: endOf(bounds.down, "left", axis, width, i18n),
      to: endOf(bounds.up, "right", axis, width, i18n),
    };
  };
  return [bar("before", before, "context"), bar("after", after, "subject")];
}

/** One row of the table view. */
export interface HeadroomRow {
  readonly id: BarId;
  readonly label: string;
  readonly fall: string;
  readonly rise: string;
}

/** The same values as a table: rows for the portfolio and each venue, columns for each direction. */
export function headroomRows(
  bounds: Bounds,
  i18n: I18n,
  alone: AloneLabel = "alone",
  today: Today | null = null,
): readonly HeadroomRow[] {
  const never = i18n.t("headroom.table.noLiquidation");
  return [
    ...(today === null
      ? []
      : [
          {
            id: "today" as const,
            label: i18n.t("headroom.today.label"),
            fall: today.down === null ? never : signedBound(today.down, i18n),
            rise: today.up === null ? never : signedBound(today.up, i18n),
          },
        ]),
    {
      id: "portfolio",
      label: i18n.t("headroom.withBallast"),
      fall: signedBound(bounds.down, i18n),
      rise: signedBound(bounds.up, i18n),
    },
    {
      id: "kamino",
      label: i18n.t(ALONE_KEYS[alone], { venue: i18n.t("venue.kamino") }),
      fall: signedBound(bounds.kamino, i18n),
      rise: never,
    },
    {
      id: "phoenix",
      label: i18n.t(ALONE_KEYS[alone], { venue: i18n.t("venue.phoenix") }),
      fall: never,
      rise: signedBound(bounds.phoenix, i18n),
    },
  ];
}

/** What happens just past an edge of the headroom. */
export type PastEdge = "reduceTrading" | "reduceLending" | "noRemedy" | "liquidation";

/** One side of the headroom: what happens past its edge, and where a venue liquidates. */
export interface EdgeView {
  readonly side: "fall" | "rise";
  /** The edge, unsigned, as a sentence says it. */
  readonly move: string;
  readonly past: PastEdge;
  /** The venue that liquidates, for `liquidation`. */
  readonly venue: Venue | null;
  /**
   * With the autopilot acting and the edge not a liquidation: where a venue still liquidates
   * on this side, or `null` if none does within the model's ±90%.
   */
  readonly later: { readonly move: string; readonly venue: Venue } | null;
}

/**
 * Past each edge that lies within ±90%: what the autopilot does, or which venue liquidates,
 * so the hero's two numbers say what they bound.
 */
export function edgesOf(risk: RiskMap, mode: Mode, i18n: I18n): readonly EdgeView[] {
  const edges: EdgeView[] = [];
  for (const direction of [-1, 1] as const) {
    const edge = direction < 0 ? risk.headroom.down : risk.headroom.up;
    if (edge === null) {
      continue;
    }
    const side = direction < 0 ? "fall" : "rise";
    const ownVenue: Venue = direction < 0 ? "kamino" : "phoenix";
    const outward = risk.whatIf
      .filter((point) => point.move * direction > 0)
      .sort((a, b) => Math.abs(a.move) - Math.abs(b.move));
    const move = unsignedBound(bound(edge, direction), i18n);
    if (mode !== "protect") {
      edges.push({ side, move, past: "liquidation", venue: ownVenue, later: null });
      continue;
    }
    const first = outward.find((point) => point.beyond);
    const past = first === undefined ? "noRemedy" : pastOf(first);
    const venue =
      past === "liquidation" && first !== undefined ? (first.liquidated[0] ?? null) : null;
    const liquidating = outward.find((point) => point.liquidated.length > 0);
    const later =
      past === "liquidation" || liquidating === undefined
        ? null
        : {
            move: unsignedBound(bound(liquidating.move, direction), i18n),
            venue: liquidating.liquidated[0] ?? ownVenue,
          };
    edges.push({ side, move, past, venue, later });
  }
  return edges;
}

function pastOf(point: WhatIf): PastEdge {
  if (point.liquidated.length > 0) {
    return "liquidation";
  }
  const kinds = point.actions.map((action) => action.kind);
  return kinds.includes("noRemedy")
    ? "noRemedy"
    : kinds.includes("reduceTrading")
      ? "reduceTrading"
      : kinds.includes("reduceLending")
        ? "reduceLending"
        : "noRemedy";
}

/** An edge in words: one sentence, and one more for a liquidation further out. */
export function edgeLine(edge: EdgeView, i18n: I18n): string {
  const venue = (id: Venue) => i18n.t(id === "kamino" ? "venue.kamino" : "venue.phoenix");
  const first =
    edge.past === "liquidation"
      ? i18n.t("headroom.past.liquidation.note", {
          side: edge.side,
          move: edge.move,
          venue: venue(edge.venue ?? (edge.side === "fall" ? "kamino" : "phoenix")),
        })
      : i18n.t(`headroom.past.${edge.past}.note`, { side: edge.side, move: edge.move });
  if (edge.past === "liquidation") {
    return first;
  }
  const then =
    edge.later === null
      ? i18n.t("headroom.past.noLiquidation.note", {
          side: edge.side,
          move: i18n.bps(SEARCH_LIMIT),
        })
      : i18n.t("headroom.past.later.note", {
          side: edge.side,
          move: edge.later.move,
          venue: venue(edge.later.venue),
        });
  return `${first} ${then}`;
}
