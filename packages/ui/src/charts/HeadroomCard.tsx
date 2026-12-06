/**
 * The headroom card (docs/ux/risk-visualization.md, "Запас хода"): the hero number, the
 * sentence that says it all as the figure's caption, the chart or the table, what the
 * venues would do alone, the notes that mark it as an estimate, and "what if".
 */

import type { Mode } from "@ballast/math";
import type { RiskMap } from "@ballast/sdk/risk";
import { type ReactNode, useState } from "react";
import { Card } from "../components/Card.js";
import { Choice } from "../components/Choice.js";
import { Disclosure } from "../components/Disclosure.js";
import { useI18n } from "../i18n.js";
import {
  type AloneLabel,
  edgeLine,
  edgesOf,
  headroomWords,
  SEARCH_LIMIT,
  type Today,
} from "../view/headroom.js";
import { HeadroomChart } from "./HeadroomChart.js";
import { HeadroomTable } from "./HeadroomTable.js";
import { WhatIf } from "./WhatIf.js";

type Display = "chart" | "table";

export function HeadroomCard({
  risk,
  mode,
  stale,
  acting,
  title,
  lead,
  compare,
  alone = "alone",
  today = null,
  estimate,
  actions,
  actionsNote,
  children,
}: {
  /** Headroom and "what if", from the account as it will be once actions in flight land. */
  readonly risk: RiskMap;
  readonly mode: Mode;
  readonly stale: boolean;
  /** The autopilot's actions are on their way to the chain. */
  readonly acting: boolean;
  /** The card's title, if not "Headroom". */
  readonly title?: string;
  /** What the figure is about, before it: whose portfolio, when it is not the reader's account. */
  readonly lead?: ReactNode;
  /** The comparison with the venues, if not with each venue alone: a sentence, or a table. */
  readonly compare?: ReactNode;
  /** What the venues' own rows are called. */
  readonly alone?: AloneLabel;
  /** The reader's own position today, as the chart's first row (the wallet check). */
  readonly today?: Today | null;
  /** More about the portfolio, after the comparison with the venues alone. */
  readonly children?: ReactNode;
  /**
   * What the estimate assumes, in one line, in place of the two usual notes: where the
   * figure is a model of a portfolio that doesn't exist yet (the wallet check).
   */
  readonly estimate?: string;
  /** What to do next, at the card's end, after the notes. */
  readonly actions?: ReactNode;
  /** A line under the actions: what they don't do. */
  readonly actionsNote?: string;
}) {
  const i18n = useI18n();
  const [display, setDisplay] = useState<Display>("chart");
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [move, setMove] = useState(0);
  const { headroom, whatIf } = risk;
  const words = headroomWords(headroom, i18n);
  const edges = edgesOf(risk, mode, i18n);
  const modeNote =
    mode === "off"
      ? i18n.t("headroom.autopilotOff")
      : mode === "warnOnly"
        ? i18n.t("headroom.warnOnly")
        : null;
  return (
    <Card title={title ?? i18n.t("headroom.title")} className="card-headroom">
      {lead}
      <figure className="headroom">
        <p className="hero" aria-hidden="true">
          <span className="hero-part">
            <span className="hero-label">{i18n.t("headroom.fall.label")}</span>
            <span className="nowrap">{words.fall}</span>
          </span>
          <span className="hero-part">
            <span className="hero-label">{i18n.t("headroom.rise.label")}</span>
            <span className="nowrap">{words.rise}</span>
          </span>
        </p>
        <figcaption className="headroom-summary">
          <span aria-hidden="true">{i18n.t("headroom.caption.note")}</span>
          <span className="visually-hidden">
            {i18n.t("headroom.card.summary", { fall: words.fall, rise: words.rise })}
          </span>
        </figcaption>
        {/* What each number bounds: what happens past it, and where a venue liquidates. */}
        {edges.length === 0 ? null : edges.length === 1 && edges[0] !== undefined ? (
          <p className="headroom-edges">{edgeLine(edges[0], i18n)}</p>
        ) : (
          <ul className="headroom-edges">
            {edges.map((edge) => (
              <li key={edge.side}>{edgeLine(edge, i18n)}</li>
            ))}
          </ul>
        )}
        <Choice<Display>
          legend={i18n.t("common.view.label")}
          options={[
            { value: "chart", label: i18n.t("common.view.chart.label") },
            { value: "table", label: i18n.t("common.view.table.label") },
          ]}
          value={display}
          onChange={setDisplay}
          className="view-toggle"
        />
        {display === "chart" ? (
          <>
            <HeadroomChart
              headroom={headroom}
              marker={whatIfOpen ? move : null}
              stale={stale}
              alone={alone}
              today={today}
              cut={edges
                .filter((edge) => edge.past === "reduceTrading")
                .map((edge) => (edge.side === "fall" ? "left" : "right"))}
            />
            {/* A dot ends a row where a venue liquidates, but Crossfeed's may end sooner. */}
            <p className="note headroom-legend">
              {i18n.t(
                edges.some((edge) => edge.past === "reduceTrading")
                  ? "headroom.legend.cut"
                  : "headroom.legend",
              )}
            </p>
          </>
        ) : (
          <HeadroomTable
            headroom={headroom}
            alone={alone}
            today={today}
            cut={Object.fromEntries(
              edges
                .filter((edge) => edge.past === "reduceTrading")
                .map((edge) => {
                  const sign = edge.side === "fall" ? "−" : "+";
                  return [
                    edge.side,
                    [
                      i18n.t("headroom.table.cut", { move: `${sign}${edge.move}` }),
                      edge.later === null
                        ? i18n.t("headroom.table.cut.none", {
                            limit: i18n.bps(edge.side === "fall" ? -SEARCH_LIMIT : SEARCH_LIMIT, {
                              sign: "always",
                            }),
                          })
                        : i18n.t("headroom.table.cut.later", {
                            move: `${sign}${edge.later.move}`,
                          }),
                    ].join("; "),
                  ];
                }),
            )}
          />
        )}
      </figure>
      {modeNote === null ? null : <p className="headroom-mode">{modeNote}</p>}
      {compare === undefined || typeof compare === "string" ? (
        <p>{compare ?? words.compare}</p>
      ) : (
        compare
      )}
      {children}
      {acting ? <p className="note">{i18n.t("headroom.afterAction.note")}</p> : null}
      {estimate === undefined ? (
        <>
          <p className="note">{i18n.t("headroom.assumption.note")}</p>
          <p className="note">{i18n.t("headroom.estimate.note")}</p>
        </>
      ) : (
        <p className="note">{estimate}</p>
      )}
      <Disclosure
        label={i18n.t("headroom.whatIf.title")}
        onToggle={setWhatIfOpen}
        className="whatif-disclosure"
      >
        <WhatIf points={whatIf} mode={mode} move={move} onMove={setMove} today={today} />
      </Disclosure>
      {actions === undefined ? null : <div className="actions headroom-actions">{actions}</div>}
      {actionsNote === undefined ? null : <p className="note">{actionsNote}</p>}
    </Card>
  );
}
