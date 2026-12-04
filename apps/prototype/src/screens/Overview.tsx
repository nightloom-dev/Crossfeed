/**
 * The account overview (docs/ux/information-architecture.md, "Обзор счёта"): is everything
 * all right, and how much am I earning? Headroom, net value and yield, the autopilot and the
 * actions at once; where the money is and the venues' health on request, unless a venue
 * needs attention. What needs the owner comes first: the line on a sharp move, and what the
 * autopilot suggests. On a phone it reads top to bottom in that order.
 */
import { useCurrent } from "../app/account.js";
import { useI18n, usePrototype } from "../app/context.js";
import { MoneyBar } from "../charts/MoneyBar.js";
import { VenueMeter } from "../charts/VenueMeter.js";
import { ButtonLink } from "../components/Button.js";
import { Card, CollapsibleCard } from "../components/Card.js";
import { Disclosure } from "../components/Disclosure.js";
import { StatusLine } from "../components/Status.js";
import type { State } from "../model/data.js";
import { screenTitle, useHref } from "../shell/nav.js";
import { moneyOf, venueMeters, yieldRows } from "../view/account.js";
import { crashLine, suggestionLine } from "../view/autopilot.js";
import { EmptyAccount } from "./EmptyAccount.js";
import { AutopilotCard } from "./overview/AutopilotCard.js";
import { HeadroomCard } from "./overview/HeadroomCard.js";
import { SuggestionCard } from "./overview/SuggestionCard.js";
import { ScreenTitle } from "./ScreenTitle.js";

export function Overview() {
  const { scenario, route } = usePrototype();
  const i18n = useI18n();
  const { state, view, mode, suggestion } = useCurrent();
  if (state === null || view === null) {
    return <EmptyOverview />;
  }
  const crash = crashLine(
    scenario.headline,
    scenario.history,
    view.acting,
    suggestion === null ? null : suggestionLine(suggestion.action.action, i18n),
    i18n,
  );
  return (
    <div className="screen overview">
      <ScreenTitle>{screenTitle("overview", i18n)}</ScreenTitle>
      {crash === null ? null : <p className="crash-line">{crash}</p>}
      <SuggestionCard state={state} suggestion={suggestion} />
      <div className="overview-grid">
        <HeadroomCard view={view} mode={mode} stale={route.stale} />
        <Figures state={state} />
        <AutopilotCard state={state} mode={mode} />
        <Actions />
        <Money state={state} />
        <Venues state={state} />
      </div>
    </div>
  );
}

/** Net value and yield: the two numbers after headroom. */
function Figures({ state }: { readonly state: State }) {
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

/** What the owner can do: open a strategy, trade, add funds, withdraw. */
function Actions() {
  const i18n = useI18n();
  const href = useHref();
  return (
    <div className="actions overview-actions">
      <ButtonLink href={href({ screen: "strategies" })}>
        {i18n.t("account.openStrategy.button")}
      </ButtonLink>
      <ButtonLink href={href({ screen: "trade" })}>{i18n.t("account.trade.button")}</ButtonLink>
      <ButtonLink href={href({ screen: "deposit" })}>{i18n.t("account.deposit.button")}</ButtonLink>
      <ButtonLink href={href({ screen: "withdraw" })}>
        {i18n.t("account.withdraw.button")}
      </ButtonLink>
    </div>
  );
}

function Money({ state }: { readonly state: State }) {
  const i18n = useI18n();
  return (
    <CollapsibleCard title={i18n.t("money.title")} className="card-money">
      <MoneyBar money={moneyOf(state.account, state.yield, i18n)} />
    </CollapsibleCard>
  );
}

/**
 * The venues' health: open from the start when a venue needs attention (principle 5), or
 * when the address leads to it (`#/overview/venues`).
 */
function Venues({ state }: { readonly state: State }) {
  const { scenario, route } = usePrototype();
  const i18n = useI18n();
  const meters = venueMeters(state.account, scenario.settings, state.decision, i18n);
  const addressed = route.section === "venues";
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

function EmptyOverview() {
  const i18n = useI18n();
  return (
    <div className="screen overview">
      <ScreenTitle>{screenTitle("overview", i18n)}</ScreenTitle>
      <EmptyAccount />
    </div>
  );
}
