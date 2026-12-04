/**
 * The autopilot on the overview (docs/ux/information-architecture.md, "Обзор счёта"): its
 * mode, what it is doing now, when it last checked, and its last action with a link to the
 * history. What it suggests in the warn-only mode heads the overview (SuggestionCard.tsx).
 */
import { lastCheck, timeOf } from "../../app/account.js";
import { useI18n, useNow, usePrototype } from "../../app/context.js";
import { Card } from "../../components/Card.js";
import { AutopilotActing } from "../../components/Status.js";
import type { Mode, State } from "../../model/data.js";
import { useHref } from "../../shell/nav.js";
import { actingLine, doneTitle } from "../../view/autopilot.js";

export function AutopilotCard({ state, mode }: { readonly state: State; readonly mode: Mode }) {
  const { scenario, session } = usePrototype();
  const i18n = useI18n();
  const now = useNow();
  const href = useHref();
  const view = mode === "protect" ? state.protect : state.notActing;
  const last = scenario.history[0];
  return (
    <Card
      title={i18n.t("autopilot.title")}
      className="card-autopilot"
      action={
        <a className="button button-quiet" href={href({ screen: "autopilot" })}>
          <span>{i18n.t("autopilot.manage.button")}</span>
        </a>
      }
    >
      <p className="pair">
        <span className="pair-label">{i18n.t("autopilot.mode.label")}</span>
        <span className="pair-value">{i18n.t(`autopilot.mode.${mode}`)}</span>
      </p>
      {view.acting.length > 0 ? (
        <div className="acting-box">
          <AutopilotActing />
          <ul>
            {view.acting.map((record) => (
              <li key={record.action.kind}>{actingLine(record.action, i18n)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="secondary">
        {i18n.t("autopilot.lastCheck", { ago: i18n.ago(lastCheck(session, now), now) })}
      </p>
      {last === undefined ? (
        <p className="secondary">{i18n.t("autopilot.noActions")}</p>
      ) : (
        <div className="last-action">
          <p className="secondary">
            {i18n.t("autopilot.lastAction", {
              ago: i18n.ago(timeOf(session, last.minutesAgo), now),
            })}
          </p>
          <p>{doneTitle(last.action, i18n)}</p>
          <a href={href({ screen: "autopilot", section: "history" })}>
            {i18n.t("autopilot.history.title")}
          </a>
        </div>
      )}
    </Card>
  );
}
