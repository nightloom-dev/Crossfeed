/**
 * The page: the skip link, the facilitator's bar, the header with the account's sections
 * and its health, the banners, the screen, and the bottom bar on a phone.
 *
 * Each navigation moves focus to the new screen's heading, or to the section the address
 * names, so a screen reader starts reading there (docs/ux/accessibility.md, "Фокус"). The
 * first load leaves focus where the browser puts it.
 */
import { type ReactNode, useEffect, useRef } from "react";
import { useCurrent } from "./app/account.js";
import { useI18n, usePrototype } from "./app/context.js";
import type { Route } from "./app/route.js";
import { AnnouncerProvider, LiveRegions } from "./components/Announcer.js";
import { Autopilot } from "./screens/Autopilot.js";
import { CloseAll } from "./screens/CloseAll.js";
import { Overview } from "./screens/Overview.js";
import { Placeholder } from "./screens/Placeholder.js";
import { SCREEN_TITLE_ID } from "./screens/ScreenTitle.js";
import { AccountHeader } from "./shell/AccountHeader.js";
import { Banners } from "./shell/Banners.js";
import { useBarHeight } from "./shell/barHeight.js";
import { BottomNav, SkipLink, TopBar } from "./shell/Navigation.js";
import { screenTitle } from "./shell/nav.js";
import { PrototypeBar } from "./shell/PrototypeBar.js";

export function App() {
  const { route, run } = usePrototype();
  const i18n = useI18n();
  const { state } = useCurrent();
  const header = useRef<HTMLElement>(null);

  // While a venue liquidates, the tab's title says so first (docs/ux/accessibility.md).
  const liquidating = state?.health === "liquidating";
  useEffect(() => {
    const title = `${screenTitle(route.screen, i18n)} — ${i18n.p("title.suffix")}`;
    document.title = liquidating ? `${i18n.t("health.liquidating")}. ${title}` : title;
  }, [route.screen, liquidating, i18n]);

  useFocusOnNavigation(route);
  useNoticeSeenOnLeaving(route);
  useBarHeight(header, "--header-height");

  return (
    <AnnouncerProvider>
      <SkipLink />
      {route.bar ? <PrototypeBar /> : null}
      <header className="site-header" ref={header}>
        <TopBar />
        <AccountHeader />
      </header>
      <main id="main" tabIndex={-1}>
        <Banners />
        <Screen key={`${route.screen}-${run}`} route={route} />
        <LiveRegions />
      </main>
      <BottomNav />
    </AnnouncerProvider>
  );
}

function Screen({ route }: { readonly route: Route }): ReactNode {
  switch (route.screen) {
    case "overview":
      return <Overview />;
    case "autopilot":
      return <Autopilot />;
    case "close":
      return <CloseAll />;
    default:
      return <Placeholder />;
  }
}

/** Where an address leads: the section it names, if the screen has it, or the screen's heading. */
function target(section: Route["section"]): HTMLElement | null {
  const element = section === null ? null : document.getElementById(`section-${section}`);
  return element ?? document.getElementById(SCREEN_TITLE_ID);
}

function useFocusOnNavigation({ screen, section }: Route) {
  // Only the screen and the section move focus; the rest of the address is the facilitator's.
  const place = section === null ? screen : `${screen}/${section}`;
  const focused = useRef<string | null>(null);
  useEffect(() => {
    // Effects may run twice for one render in development: the place is taken once.
    if (focused.current === place) {
      return;
    }
    const firstLoad = focused.current === null;
    focused.current = place;
    const element = target(section);
    if (!firstLoad) {
      element?.focus();
    } else if (section !== null) {
      // An address straight to a section opens there, without taking focus from the page.
      element?.scrollIntoView({ block: "start" });
    }
  }, [place, section]);
}

/**
 * What became of the last mode change is said on the autopilot screen until the
 * participant leaves it.
 */
function useNoticeSeenOnLeaving(route: Route) {
  const { dispatch } = usePrototype();
  const previous = useRef(route.screen);
  useEffect(() => {
    if (previous.current === "autopilot" && route.screen !== "autopilot") {
      dispatch({ type: "noticeSeen" });
    }
    previous.current = route.screen;
  }, [route.screen, dispatch]);
}
