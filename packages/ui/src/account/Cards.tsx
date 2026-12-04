/**
 * The account overview's cards after headroom (docs/ux/information-architecture.md, "Обзор
 * счёта"): net value and yield at once; where the money is and the venues' health on
 * request, unless a venue needs attention.
 */
import type { Settings } from "@ballast/math";
import type { State } from "@ballast/sdk/risk";
import { MoneyBar } from "../charts/MoneyBar.js";
import { VenueMeter } from "../charts/VenueMeter.js";
import { Card, CollapsibleCard } from "../components/Card.js";
import { Disclosure } from "../components/Disclosure.js";
import { StatusLine } from "../components/Status.js";
import { useI18n } from "../i18n.js";
import { moneyOf, venueMeters, yieldRows } from "../view/account.js";

/** Net value and yield: the two numbers after headroom. */
export function FigureCards({ state }: { readonly state: State }) {
  const i18n = useI18n();
  const { yield: yieldView, account } = state;
  return (
    <div className="figures">
      <Card title={i18n.t("account.netValue.title")} className="card-figure">
        <p className="display">{i18n.usd(account.netValue)}</p>
        <p className="secondary">{i18n.t("account.netValue.hint")}</p>
      </Card>
      <Card title={i18n.t("account.yield.title")} className="card-figure">
        <p className="display">
          {i18n.t("account.yield.perYear", { rate: i18n.rate(yieldView.rate) })}
        </p>
        <p className="secondary">
          {i18n.t("account.yield.last30", {
            amount: i18n.usd(yieldView.last30, { sign: "always" }),
          })}
        </p>
        {yieldView.rate < 0 ? (
          <StatusLine tone="warning">
            {i18n.t("account.yield.negative", { rate: i18n.rate(yieldView.rate) })}
          </StatusLine>
        ) : null}
        <Disclosure label={i18n.t("yield.breakdown.title")}>
          <dl className="rows">
            {yieldRows(yieldView, i18n).map((row) => (
              <div key={row.label} className={row.total === true ? "row is-total" : "row"}>
                <dt>{row.label}</dt>
                <dd className="number">{row.amount}</dd>
              </div>
            ))}
          </dl>
          <p className="note">{i18n.t("yield.estimate.note")}</p>
        </Disclosure>
      </Card>
    </div>
  );
}

export function MoneyCard({ state }: { readonly state: State }) {
  const i18n = useI18n();
  return (
    <CollapsibleCard title={i18n.t("money.title")} className="card-money">
      <MoneyBar money={moneyOf(state.account, state.yield, i18n)} />
    </CollapsibleCard>
  );
}

/**
 * The venues' health: open from the start when a venue needs attention (principle 5), or
 * when the address leads to it (`addressed`).
 */
export function VenuesCard({
  state,
  settings,
  addressed = false,
}: {
  readonly state: State;
  /** The autopilot's settings in force: its thresholds are on the scales. */
  readonly settings: Settings;
  readonly addressed?: boolean;
}) {
  const i18n = useI18n();
  const meters = venueMeters(state.account, settings, state.decision, i18n);
  return (
    <CollapsibleCard
      // An address that leads here opens the card, even if it was closed.
      key={addressed ? "addressed" : "card"}
      title={i18n.t("venue.health.title")}
      defaultOpen={addressed || meters.some((meter) => meter.health !== "ok")}
      className="card-venues"
      headingId="section-venues"
    >
      <p className="venues-summary">{i18n.t(`health.${state.health}.description`)}</p>
      <div className="venues">
        {meters.map((meter) => (
          <VenueMeter key={meter.venue} meter={meter} />
        ))}
      </div>
    </CollapsibleCard>
  );
}
