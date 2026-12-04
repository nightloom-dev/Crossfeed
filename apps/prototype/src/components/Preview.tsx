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
import { useI18n } from "../app/context.js";
import { HeadroomCompare } from "../charts/HeadroomChart.js";
import type { Change, RiskChange } from "../view/preview.js";
import { Icon } from "./Icon.js";
import { StatusLine } from "./Status.js";

const RISK_TONES: Readonly<Record<RiskChange, Tone>> = {
  up: "warning",
  down: "good",
  same: "info",
};

export function Preview({ change, fees }: { readonly change: Change; readonly fees: string }) {
  const i18n = useI18n();
  const { risk, rows, headroom } = change;
  const before = i18n.t("preview.before");
  const after = i18n.t("preview.after");
  return (
    <section className="preview">
      <h3 className="preview-title">{i18n.t("preview.title")}</h3>
      <StatusLine tone={RISK_TONES[risk]} className="preview-risk">
        {i18n.t(`preview.risk.${risk}`)}
      </StatusLine>
      {rows.length === 0 ? null : (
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
                <tr key={row.id} className={row.worse ? "is-worse tone-warning" : undefined}>
                  <th scope="row">
                    {row.worse ? <Icon name="warning" /> : null}
                    <span>{row.label}</span>
                  </th>
                  <td>{row.before}</td>
                  <td>{row.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="change-list narrow-only">
            {rows.map((row) => (
              <div key={row.id} className={row.worse ? "change is-worse tone-warning" : "change"}>
                <dt>
                  {row.worse ? <Icon name="warning" /> : null}
                  <span>{row.label}</span>
                </dt>
                <dd>
                  <span className="change-key">{before}</span> <span>{row.before}</span>
                </dd>
                <dd>
                  <span className="change-key">{after}</span> <span>{row.after}</span>
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <p className="preview-fees">
        <span>{i18n.t("preview.row.fees")}</span>
        <span className="number">{fees}</span>
      </p>
      {headroom === null ? null : (
        <HeadroomCompare before={headroom.before} after={headroom.after} />
      )}
    </section>
  );
}
