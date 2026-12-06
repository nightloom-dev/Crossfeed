/**
 * The skip link, the top bar with the account's sections on a wide screen and the bottom
 * bar on a phone (docs/ux/information-architecture.md, "Навигация"). The style sheet shows
 * one of the two bars; the hidden one is out of the accessibility tree too.
 */

import { Icon, LogoMark, useBarHeight } from "@ballast/ui";
import { useRef } from "react";
import { useI18n, usePrototype } from "../app/context.js";
import { BOTTOM_NAV, NAV_ICONS, screenTitle, TOP_NAV, useHref } from "./nav.js";

/**
 * "Skip to content": the page's first link, visible when focused. The address belongs to
 * the router, so the link moves focus itself.
 */
export function SkipLink() {
  const i18n = useI18n();
  return (
    // biome-ignore lint/a11y/useValidAnchor: a skip link is a link; the hash belongs to the router
    <a
      className="skip-link"
      href="#main"
      onClick={(event) => {
        event.preventDefault();
        document.getElementById("main")?.focus();
      }}
    >
      {i18n.t("nav.skipToContent")}
    </a>
  );
}

export function TopBar() {
  const { route } = usePrototype();
  const i18n = useI18n();
  const href = useHref();
  return (
    <div className="topbar">
      <div className="topbar-inner">
        <a className="logo" href={href({ screen: "overview" })}>
          <LogoMark />
          <span>{i18n.t("app.name")}</span>
        </a>
        <nav className="nav-top" aria-label={i18n.t("nav.main.label")}>
          <ul>
            {TOP_NAV.map((screen) => (
              <li key={screen}>
                <a
                  href={href({ screen })}
                  aria-current={route.screen === screen ? "page" : undefined}
                >
                  {screenTitle(screen, i18n)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}

export function BottomNav() {
  const { route } = usePrototype();
  const i18n = useI18n();
  const href = useHref();
  const bar = useRef<HTMLElement>(null);
  useBarHeight(bar, "--bottom-bar-height");
  return (
    <nav className="nav-bottom" aria-label={i18n.t("nav.main.label")} ref={bar}>
      <ul>
        {BOTTOM_NAV.map((screen) => (
          <li key={screen}>
            <a href={href({ screen })} aria-current={route.screen === screen ? "page" : undefined}>
              <Icon name={NAV_ICONS[screen]} size={24} />
              <span>{screenTitle(screen, i18n)}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
