/**
 * "Before → after" (docs/ux/risk-visualization.md, "Было → станет"): whether risk goes up,
 * down or stays, what changes, the operation's fees and, when headroom moves, the
 * portfolio's headroom before and after as two bars on one axis.
 *
 * What changes is a real table where there is room, and pairs of "name: value" on a phone
 * (docs/ux/accessibility.md, "320 px"). The style sheet shows one of the two; the hidden
 * one is out of the accessibility tree too.
 */

import type { Tone } from "@ballast/tokens";
import { Fragment, type ReactNode } from "react";
import { HeadroomCompare } from "../charts/HeadroomChart.js";
import { useI18n } from "../i18n.js";
import type { Change, RiskChange } from "../view/preview.js";
import { Icon } from "./Icon.js";
import { StatusLine } from "./Status.js";

const RISK_TONES: Readonly<Record<RiskChange, Tone>> = {
  up: "warning",
  down: "good",
  same: "info",
  cut: "warning",
};

/**
 * A value of two halves, such as headroom's "fall over 90% · rise 62%", breaks only between
 * them, never inside one.
 */
function halves(value: string): ReactNode {
  const parts = value.split(" · ");
  return parts.length === 1
    ? value
    : parts.map((part, at) => (
        <Fragment key={part}>
          {at === 0 ? null : <span className="half-separator">{" · "}</span>}
          <span className="nowrap half">{part}</span>
        </Fragment>
      ));
}

export function Preview({ change, fees }: { readonly change: Change; readonly fees: string }) {
  const i18n = useI18n();
  const { risk, rows, headroom } = change;
  const slight = change.slight === true;
  const thin = change.thin ?? null;
  const watching = change.watching ?? null;
  // The verdict's tone, and the rows' with it: a calm verdict marks no row, a red one marks
  // them red.
  const verdict: Tone =
    watching !== null
      ? watching.thin
        ? "serious"
        : "warning"
      : thin !== null
        ? thin.cut
          ? "warning"
          : "serious"
        : // Beside a hedge that grows, the cut nearing on a rise is the cost, not the news.
          slight || (risk === "cut" && change.covers != null)
          ? "info"
          : change.sooner === true
            ? RISK_TONES.down
            : RISK_TONES[risk];
  const marked = (worse: boolean) => worse && verdict !== "info";
  const markTone = verdict === "serious" ? "serious" : "warning";
  const before = i18n.t("preview.before");
  const after = i18n.t("preview.after");
  return (
    <section className="preview">
      <h2 className="preview-title">{i18n.t("preview.title")}</h2>
      {change.covers == null ? null : (
        <StatusLine tone="good">{i18n.t("preview.hedge.better.body", change.covers)}</StatusLine>
      )}
      {watching !== null ? (
        // A mode that moves no money: the liquidation it leaves, and how near it is.
        <StatusLine tone={verdict} className="preview-risk">
          {i18n.t(`preview.risk.${watching.mode}.${watching.side}`, { move: watching.move })}
          {watching.thin ? ` ${i18n.t("preview.risk.day.note")}` : null}
        </StatusLine>
      ) : thin === null ? (
        <StatusLine tone={verdict} className="preview-risk">
          {risk === "cut"
            ? i18n.t("preview.risk.cut", { move: change.cutAt ?? "" })
            : i18n.t(
                slight
                  ? "preview.risk.slight"
                  : change.sooner === true
                    ? "preview.risk.sooner"
                    : `preview.risk.${risk}`,
              )}
        </StatusLine>
      ) : (
        // Past a cut edge nothing is liquidated: said as a warning, not in the color of danger.
        <StatusLine tone={verdict} className="preview-risk">
          {i18n.t(
            thin.cut ? `preview.risk.thin.${thin.side}.cut` : `preview.risk.thin.${thin.side}`,
            { move: thin.move },
          )}
        </StatusLine>
      )}
      {change.hedge === "under" ? (
        <StatusLine tone="warning">{i18n.t("preview.hedge.under.body")}</StatusLine>
      ) : change.hedge === "over" ? (
        <StatusLine tone="warning">
          {i18n.t("preview.hedge.over.body", { extra: change.extra ?? "" })}
        </StatusLine>
      ) : null}
      {rows.length === 0 ? null : (
        <ChangeTable
          rows={rows}
          before={before}
          after={after}
          marked={marked}
          markTone={markTone}
        />
      )}
      <p className="preview-fees">
        <span>{i18n.t("preview.row.fees")}</span>
        <span className="number">{fees}</span>
      </p>
      {headroom === null ? null : (
        <>
          <HeadroomCompare
            before={headroom.before}
            after={headroom.after}
            {...(headroom.cut === undefined ? {} : { cut: headroom.cut })}
          />
          {/* A ring ends a row where the hedge's cut starts: said as on the overview. */}
          {headroom.cut !== undefined &&
          headroom.cut.before.length + headroom.cut.after.length > 0 ? (
            <p className="note headroom-legend">{i18n.t("preview.legend.cut")}</p>
          ) : (
            <p className="note headroom-legend">{i18n.t("preview.legend.liquidation")}</p>
          )}
        </>
      )}
    </section>
  );
}

/** A row of a two-column comparison: a name, and its value in each column. */
export interface CompareRow {
  readonly id: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
  /** Risk grows in this row: the "watch" icon marks it. */
  readonly worse: boolean;
}

/**
 * Two columns of values for the same names: a real table where there is room, and pairs of
 * "name: value" on a phone. Rows that read the same in both columns are dimmed.
 */
export function ChangeTable({
  rows,
  before,
  after,
  marked = (worse) => worse,
  markTone = "warning",
}: {
  readonly rows: readonly CompareRow[];
  /** The columns' headings. */
  readonly before: string;
  readonly after: string;
  readonly marked?: (worse: boolean) => boolean;
  /** The tone of a marked row: the verdict's above it. */
  readonly markTone?: "warning" | "serious";
}) {
  const i18n = useI18n();
  const same = (row: CompareRow) => row.before === row.after && !marked(row.worse);
  const moving = rows.filter((row) => !same(row));
  const still = rows.filter(same);
  return (
    <>
      <table className="change-table wide-only">
        <thead>
          <tr>
            <td />
            <th scope="col">{before}</th>
            <th scope="col">{after}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className={
                marked(row.worse)
                  ? `is-worse tone-${markTone}`
                  : row.before === row.after
                    ? "is-same"
                    : undefined
              }
            >
              <th scope="row">
                {marked(row.worse) ? <Icon name={markTone} /> : null}
                <span>{row.label}</span>
              </th>
              <td>{halves(row.before)}</td>
              <td>{halves(row.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {/*
        On a narrow screen a row a line, "before → after", and the rows that don't change at the
        end, quietly, each "label: value" on a line of its own.
      */}
      <dl className="change-list narrow-only">
        {moving.map((row) => (
          <div
            key={row.id}
            className={marked(row.worse) ? `change is-worse tone-${markTone}` : "change"}
          >
            <dt>
              {marked(row.worse) ? <Icon name={markTone} /> : null}
              <span>{row.label}</span>
            </dt>
            <dd>
              <span className="visually-hidden">{before}</span>
              <span>{halves(row.before)}</span>
              <span className="change-arrow" aria-hidden="true">
                {" → "}
              </span>
              <span className="visually-hidden">{after}</span>
              <span className="change-after">{halves(row.after)}</span>
            </dd>
          </div>
        ))}
        {still.length === 0 ? null : (
          <div className="change is-same">
            <dt className="change-same-label">{i18n.t("preview.unchanged")}</dt>
            <dd>
              {still.map((row) => (
                <span key={row.id} className="change-same-row">
                  {row.label}: {halves(row.before)}
                </span>
              ))}
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}
