/**
 * A section the prototype does not build: it says so and leads back. "More" keeps its one
 * link that matters on a phone, the history.
 */
import { useI18n, usePrototype } from "../app/context.js";
import { ButtonLink } from "../components/Button.js";
import { Icon } from "../components/Icon.js";
import { screenTitle, useHref } from "../shell/nav.js";
import { ScreenTitle } from "./ScreenTitle.js";

export function Placeholder() {
  const { route } = usePrototype();
  const i18n = useI18n();
  const href = useHref();
  return (
    <div className="screen placeholder">
      <ScreenTitle>{screenTitle(route.screen, i18n)}</ScreenTitle>
      {route.screen === "more" ? (
        <nav className="more-links" aria-label={screenTitle("more", i18n)}>
          <ul>
            <li>
              <a href={href({ screen: "history" })}>
                <Icon name="history" size={20} />
                <span>{i18n.t("nav.history")}</span>
              </a>
            </li>
          </ul>
        </nav>
      ) : null}
      <p>{i18n.p("placeholder.body")}</p>
      <div className="actions">
        <ButtonLink href={href({ screen: "overview" })}>
          {i18n.p("placeholder.back.button")}
        </ButtonLink>
      </div>
    </div>
  );
}
