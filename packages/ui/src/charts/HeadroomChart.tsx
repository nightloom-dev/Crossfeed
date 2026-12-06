/**
 * Headroom as bars on a shared axis (docs/ux/risk-visualization.md, "Запас хода"): the
 * portfolio with Ballast, then each venue alone, the "now" line and, while "what if" is
 * open, the chosen move. "Before → after" draws the portfolio before and after a change on
 * the same kind of axis. Drawn with HTML and CSS; hidden from screen readers, because the
 * words around it say the same and a table has every number.
 */

import type { Headroom } from "@ballast/sdk/risk";
import type { CSSProperties } from "react";
import { useI18n } from "../i18n.js";
import {
  type AloneLabel,
  type Axis,
  type Bar,
  barsFor,
  boundsOf,
  compareBars,
  compareMoves,
  type End,
  movesOf,
  positionOf,
  scaleFor,
  type Today,
  tickLabels,
} from "../view/headroom.js";
import { useLabelWidths } from "./useLabelWidths.js";
import { useWidth } from "./useWidth.js";

/** Until the plot is measured, it is laid out as on a wide screen. */
const UNMEASURED_WIDTH = 600;

export function HeadroomChart({
  headroom,
  marker,
  stale,
  alone = "alone",
  today = null,
  cut = [],
}: {
  readonly headroom: Headroom;
  /** The "what if" move to mark on the axis, or none. */
  readonly marker: number | null;
  readonly stale: boolean;
  /** What the venues' own rows are called. */
  readonly alone?: AloneLabel;
  /** The reader's own position today, as the first row. */
  readonly today?: Today | null;
  /**
   * The sides on which the portfolio's row ends where the autopilot starts closing part of
   * the hedge, not at a liquidation: drawn as a ring, not a dot.
   */
  readonly cut?: readonly Side[];
}) {
  const i18n = useI18n();
  const bounds = boundsOf(headroom);
  return (
    <Plot
      moves={
        today === null
          ? movesOf(bounds)
          : [
              ...movesOf(bounds),
              ...[today.down, today.up].flatMap((end) => (end === null ? [] : [end.move])),
            ]
      }
      barsOn={(axis, width) => barsFor(bounds, axis, width, i18n, alone, today)}
      marker={marker}
      stale={stale}
      cutOf={(id) => (id === "portfolio" ? cut : [])}
    />
  );
}

/** The portfolio's headroom before a change and after it, for "before → after". */
export function HeadroomCompare({
  before,
  after,
  cut = { before: [], after: [] },
}: {
  readonly before: Headroom;
  readonly after: Headroom;
  /** For each row, the sides where it ends at the hedge's cut, not a liquidation. */
  readonly cut?: { readonly before: readonly Side[]; readonly after: readonly Side[] };
}) {
  const i18n = useI18n();
  return (
    <Plot
      moves={compareMoves(before, after)}
      barsOn={(axis, width) => compareBars(before, after, axis, width, i18n)}
      marker={null}
      stale={false}
      cutOf={(id) => (id === "before" ? cut.before : id === "after" ? cut.after : [])}
    />
  );
}

function Plot({
  moves,
  barsOn,
  marker,
  stale,
  cutOf,
}: {
  /** The points the axis must show. */
  readonly moves: readonly number[];
  /** The bars on the chosen axis, for a plot this many pixels wide. */
  readonly barsOn: (axis: Axis, width: number) => readonly Bar[];
  readonly marker: number | null;
  readonly stale: boolean;
  /** The sides on which a row ends at the hedge's cut: a ring, not a dot. */
  readonly cutOf: (id: string) => readonly Side[];
}) {
  const i18n = useI18n();
  const [width, ref] = useWidth<HTMLDivElement>();
  const labels = tickLabels(moves, i18n);
  const [labelWidths, measureRow] = useLabelWidths(labels, width);
  const plotWidth = width === 0 ? UNMEASURED_WIDTH : width;
  const { axis, ticks } = scaleFor(moves, plotWidth, (label) => labelWidths?.get(label) ?? 0, i18n);
  const bars = barsOn(axis, plotWidth);
  const zero = positionOf(0, axis);
  return (
    <div className={`hc${stale ? " is-stale" : ""}`} aria-hidden="true">
      <div className="hc-plot" ref={ref}>
        <div className="hc-ticks">
          <div className="hc-measure" ref={measureRow}>
            {labels.map((label) => (
              <span key={label}>{label}</span>
            ))}
          </div>
          {ticks.map((tick) =>
            tick.shown ? (
              <span
                key={tick.move}
                className={`hc-tick${edgeClass(tick.at)}`}
                style={{ left: `${tick.at}%` }}
              >
                {tick.label}
              </span>
            ) : null,
          )}
        </div>
        {bars.map((bar) => (
          <BarRow
            key={bar.id}
            bar={bar}
            axis={axis}
            zero={zero}
            marker={marker}
            cut={cutOf(bar.id)}
          />
        ))}
        <div className="hc-now-label">
          <span className={edgeClass(zero)} style={{ left: `${zero}%` }}>
            {i18n.t("headroom.axis.now")}
          </span>
        </div>
      </div>
      <p className="hc-axis-label">{i18n.t("headroom.axis.label")}</p>
    </div>
  );
}

/** Labels at the axis's ends align inward, so that they never leave the plot. */
function edgeClass(at: number): string {
  return at <= 0 ? " at-start" : at >= 100 ? " at-end" : "";
}

function BarRow({
  bar,
  axis,
  zero,
  marker,
  cut,
}: {
  readonly bar: Bar;
  readonly axis: Axis;
  readonly zero: number;
  readonly marker: number | null;
  readonly cut: readonly Side[];
}) {
  const inside = bar.from.placement === "inside" || bar.to.placement === "inside";
  return (
    <div className={`hc-row hc-${bar.tone}${inside ? " has-inside" : ""}`}>
      <p className="hc-row-label">{bar.label}</p>
      <div className="hc-track">
        {axis.ticks.map((tick) => (
          <span key={tick} className="hc-gridline" style={{ left: `${positionOf(tick, axis)}%` }} />
        ))}
        <span className="hc-zero" style={{ left: `${zero}%` }} />
        <span
          className="hc-bar"
          style={{ left: `${bar.from.at}%`, right: `${100 - bar.to.at}%` }}
        />
        <EndMark end={bar.from} side="left" cut={cut.includes("left")} />
        <EndMark end={bar.to} side="right" cut={cut.includes("right")} />
        <EndLabel end={bar.from} side="left" />
        <EndLabel end={bar.to} side="right" />
        {marker === null ? null : (
          <span className="hc-marker" style={{ left: `${positionOf(marker, axis)}%` }} />
        )}
      </div>
    </div>
  );
}

export type Side = "left" | "right";

/** A point where the bar ends (a ring where the hedge starts being cut), or an arrow where it runs on. */
function EndMark({
  end,
  side,
  cut,
}: {
  readonly end: End;
  readonly side: Side;
  readonly cut: boolean;
}) {
  const kind =
    end.mark === "point" ? `hc-point${cut ? " is-cut" : ""}` : `hc-arrow hc-arrow-${side}`;
  return <span className={kind} style={{ left: `${end.at}%` }} />;
}

/** The number at an end: beside it, outside the bar, or under the bar's end when there's no room. */
function EndLabel({ end, side }: { readonly end: End; readonly side: Side }) {
  if (end.label === null) {
    return null;
  }
  let style: CSSProperties;
  if (end.placement === "outside") {
    style =
      side === "left"
        ? { right: `calc(${100 - end.at}% + var(--hc-label-gap))` }
        : { left: `calc(${end.at}% + var(--hc-label-gap))` };
  } else {
    style = side === "left" ? { left: `${end.at}%` } : { right: `${100 - end.at}%` };
  }
  return (
    <span className={`hc-end-label is-${end.placement}`} style={style}>
      {end.label}
    </span>
  );
}
