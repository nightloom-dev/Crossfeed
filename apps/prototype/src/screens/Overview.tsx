/**
 * The account overview (docs/ux/information-architecture.md, "Обзор счёта"): is everything
 * all right, and how much am I earning? Headroom, net value and yield, the autopilot and the
 * actions at once; where the money is and the venues' health on request, unless a venue
 * needs attention. What needs the owner comes first: the line on a sharp move, and what the
 * autopilot suggests. On a phone it reads top to bottom in that order.
 */

import { ButtonLink, FigureCards, HeadroomCard, MoneyCard, VenuesCard } from "@ballast/ui";
import { useCurrent } from "../app/account.js";
import { useI18n, usePrototype } from "../app/context.js";
import { screenTitle, useHref } from "../shell/nav.js";
import { crashLine, suggestionLine } from "../view/autopilot.js";
import { EmptyAccount } from "./EmptyAccount.js";
import { AutopilotCard } from "./overview/AutopilotCard.js";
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
        <HeadroomCard
          risk={view.risk}
          mode={mode}
          stale={route.stale}
          acting={view.acting.length > 0}
        />
        <FigureCards state={state} />
        <AutopilotCard state={state} mode={mode} />
        <Actions />
        <MoneyCard state={state} />
        <VenuesCard
          state={state}
          settings={scenario.settings}
          addressed={route.section === "venues"}
        />
      </div>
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

function EmptyOverview() {
  const i18n = useI18n();
  return (
    <div className="screen overview">
      <ScreenTitle>{screenTitle("overview", i18n)}</ScreenTitle>
      <EmptyAccount />
    </div>
  );
}
