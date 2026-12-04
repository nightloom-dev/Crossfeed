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
import { headroomWords } from "../view/headroom.js";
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
  /** More about the portfolio, after the comparison with the venues alone. */
  readonly children?: ReactNode;
}) {
  const i18n = useI18n();
  const [display, setDisplay] = useState<Display>("chart");
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [move, setMove] = useState(0);
  const { headroom, whatIf } = risk;
  const words = headroomWords(headroom, i18n);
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
          <span className="nowrap">{words.hero[0]}</span> /{" "}
          <span className="nowrap">{words.hero[1]}</span>
        </p>
        <figcaption className="headroom-summary">{words.summary}</figcaption>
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
          <HeadroomChart headroom={headroom} marker={whatIfOpen ? move : null} stale={stale} />
        ) : (
          <HeadroomTable headroom={headroom} />
        )}
      </figure>
      {modeNote === null ? null : <p className="headroom-mode">{modeNote}</p>}
      <p>{words.compare}</p>
      {children}
      {acting ? <p className="note">{i18n.t("headroom.afterAction.note")}</p> : null}
      <p className="note">{i18n.t("headroom.assumption.note")}</p>
      <p className="note">{i18n.t("headroom.estimate.note")}</p>
      <Disclosure
        label={i18n.t("headroom.whatIf.title")}
        onToggle={setWhatIfOpen}
        className="whatif-disclosure"
      >
        <WhatIf points={whatIf} mode={mode} move={move} onMove={setMove} />
      </Disclosure>
    </Card>
  );
}
