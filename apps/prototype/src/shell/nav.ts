/** The account's sections in the navigation, their names and icons, and links that keep the facilitator's choices. */
import { useCallback } from "react";
import { usePrototype } from "../app/context.js";
import type { I18n } from "../app/i18n.js";
import { formatRoute, type Route, type Screen } from "../app/route.js";
import type { IconName } from "../components/Icon.js";

/** The top bar on a wide screen (docs/ux/information-architecture.md, "Навигация"). */
export const TOP_NAV = ["overview", "strategies", "trade", "autopilot", "history"] as const;

/** The bottom bar on a phone: five items, the history under "More". */
export const BOTTOM_NAV = ["overview", "strategies", "trade", "autopilot", "more"] as const;

type NavScreen = (typeof TOP_NAV)[number] | (typeof BOTTOM_NAV)[number];

export const NAV_ICONS: Readonly<Record<NavScreen, IconName>> = {
  overview: "overview",
  strategies: "strategies",
  trade: "trade",
  autopilot: "autopilot",
  history: "history",
  more: "more",
};

/** The screen's name: its heading and the start of the page's title. */
export function screenTitle(screen: Screen, i18n: I18n): string {
  switch (screen) {
    case "overview":
      return i18n.t("nav.overview");
    case "strategies":
      return i18n.t("nav.strategies");
    case "trade":
      return i18n.t("nav.trade");
    case "autopilot":
      return i18n.t("nav.autopilot");
    case "history":
      return i18n.t("nav.history");
    case "more":
      return i18n.t("nav.more");
    case "deposit":
      return i18n.t("funds.deposit.title");
    case "withdraw":
      return i18n.t("funds.withdraw.title");
    case "close":
      return i18n.t("closeAll.title");
  }
}

/** Links within the prototype: another screen, with the scenario, language and overlays kept. */
export function useHref(): (change: Partial<Route>) => string {
  const { route } = usePrototype();
  return useCallback(
    (change: Partial<Route>) => formatRoute({ ...route, section: null, ...change }),
    [route],
  );
}
