/**
 * The account header (docs/ux/information-architecture.md, "Шапка счёта"), on every screen
 * of the account: its name and short address, health, headroom in one line, how fresh
 * the data is, and "Close everything" (principle 6). The headroom line is read as the
 * summary sentence, so that the slash is not read as "slash".
 */
import { lastUpdate, useCurrent } from "../app/account.js";
import { useI18n, useNow, usePrototype } from "../app/context.js";
import { Address } from "../components/Address.js";
import { ButtonLink } from "../components/Button.js";
import { Freshness } from "../components/Freshness.js";
import { AutopilotActing, HealthBadge } from "../components/Status.js";
import { headroomWords } from "../view/headroom.js";
import { useHref } from "./nav.js";

export function AccountHeader() {
  const { scenario, session, route } = usePrototype();
  const i18n = useI18n();
  const now = useNow();
  const href = useHref();
  const { state, view, acting } = useCurrent();
  const address = scenario.now?.account.address ?? null;
  const words = view === null ? null : headroomWords(view.risk.headroom, i18n);
  return (
    <div className="account-header">
      <div className="account-header-inner">
        <p className="account-id">
          <span className="account-name">{i18n.p("account.name")}</span>
          {address === null ? null : (
            <Address address={address} label={i18n.t("header.address.label")} />
          )}
        </p>
        {state === null || words === null ? null : (
          <div className="account-state">
            <div className="account-health">
              <HealthBadge level={state.health} />
              {acting.length > 0 ? <AutopilotActing /> : null}
            </div>
            <p className="account-headroom">
              <span aria-hidden="true">{words.header}</span>
              <span className="visually-hidden">{words.summary}</span>
            </p>
          </div>
        )}
        <Freshness updated={lastUpdate(session, now, route.stale)} now={now} stale={route.stale} />
        {state === null || route.screen === "close" ? null : (
          <ButtonLink className="account-close" href={href({ screen: "close" })}>
            {i18n.t("header.closeAll.button")}
          </ButtonLink>
        )}
      </div>
    </div>
  );
}
