/**
 * The headroom card (docs/ux/risk-visualization.md, "Запас хода"): the hero number, the
 * sentence that says it all as the figure's caption, the chart or the table, what the
 * venues would do alone, the notes that mark it as an estimate, and "what if".
 */
import { useState } from "react";
import { useI18n } from "../../app/context.js";
import { HeadroomChart } from "../../charts/HeadroomChart.js";
import { HeadroomTable } from "../../charts/HeadroomTable.js";
import { WhatIf } from "../../charts/WhatIf.js";
import { Card } from "../../components/Card.js";
import { Choice } from "../../components/Choice.js";
import { Disclosure } from "../../components/Disclosure.js";
import type { Mode, ModeView } from "../../model/data.js";
import { headroomWords } from "../../view/headroom.js";

type Display = "chart" | "table";

export function HeadroomCard({
  view,
  mode,
  stale,
}: {
  readonly view: ModeView;
  readonly mode: Mode;
  readonly stale: boolean;
}) {
  const i18n = useI18n();
  const [display, setDisplay] = useState<Display>("chart");
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [move, setMove] = useState(0);
  const { headroom, whatIf } = view.risk;
  const words = headroomWords(headroom, i18n);
  const modeNote =
    mode === "off"
      ? i18n.t("headroom.autopilotOff")
      : mode === "warnOnly"
        ? i18n.t("headroom.warnOnly")
        : null;
  return (
    <Card title={i18n.t("headroom.title")} className="card-headroom">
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
      {view.acting.length > 0 ? (
        <p className="note">{i18n.t("headroom.afterAction.note")}</p>
      ) : null}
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
