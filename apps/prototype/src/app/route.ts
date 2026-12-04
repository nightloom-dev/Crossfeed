/**
 * Where the prototype is, as a hash address: the screen, and the facilitator's choices
 * (scenario, language, theme, overlays), so that any state of a test session is a link.
 *
 * `#/autopilot/history?scenario=acting&lang=en&theme=dark&stale=1&degraded=phoenix&wallet=reject&bar=0`
 *
 * Values left at their defaults are not written.
 */
import { isLocale, type Locale } from "@ballast/copy";
import type { ScenarioId, Venue } from "../model/data.js";

/**
 * The prototype's screens: the account's sections, adding and withdrawing funds, and
 * "close everything". Only the overview, the autopilot and "close everything" are built;
 * the others say so.
 */
export const SCREENS = [
  "overview",
  "strategies",
  "trade",
  "autopilot",
  "history",
  "more",
  "deposit",
  "withdraw",
  "close",
] as const;
export type Screen = (typeof SCREENS)[number];

/**
 * A part of a screen that an address can open directly: the autopilot's history and its
 * pending change, and the venues' health on the overview, opened.
 */
export const SECTIONS = ["history", "pending", "venues"] as const;
export type Section = (typeof SECTIONS)[number];

export const SCENARIO_IDS = [
  "calm",
  "rally",
  "crash",
  "acting",
  "warnOnly",
  "off",
  "empty",
] as const satisfies readonly ScenarioId[];

export type ThemeChoice = "light" | "dark";

export interface Route {
  readonly screen: Screen;
  readonly section: Section | null;
  readonly scenario: ScenarioId;
  /** `null`: the reader's own language. */
  readonly lang: Locale | null;
  /** `null`: the system's theme. */
  readonly theme: ThemeChoice | null;
  /** The data is shown as out of date. */
  readonly stale: boolean;
  /** A venue whose daily compatibility check failed. */
  readonly degraded: Venue | null;
  /** The wallet rejects every signature. */
  readonly walletRejects: boolean;
  /** The facilitator's bar is shown. */
  readonly bar: boolean;
}

export const DEFAULT_ROUTE: Route = {
  screen: "overview",
  section: null,
  scenario: "calm",
  lang: null,
  theme: null,
  stale: false,
  degraded: null,
  walletRejects: false,
  bar: true,
};

const oneOf = <T extends string>(values: readonly T[], value: string | null | undefined) =>
  values.find((candidate) => candidate === value) ?? null;

/** The route a hash such as `#/autopilot?scenario=acting` addresses. Unknown parts fall back to defaults. */
export function parseRoute(hash: string): Route {
  const text = hash.startsWith("#") ? hash.slice(1) : hash;
  const [path = "", query = ""] = text.split("?", 2);
  const [screenPart, sectionPart] = path.replace(/^\/+/u, "").split("/");
  const params = new URLSearchParams(query);
  const lang = params.get("lang");
  return {
    screen: oneOf(SCREENS, screenPart) ?? DEFAULT_ROUTE.screen,
    section: oneOf(SECTIONS, sectionPart),
    scenario: oneOf(SCENARIO_IDS, params.get("scenario")) ?? DEFAULT_ROUTE.scenario,
    lang: lang !== null && isLocale(lang) ? lang : null,
    theme: oneOf(["light", "dark"] as const, params.get("theme")),
    stale: params.get("stale") === "1",
    degraded: oneOf(["kamino", "phoenix"] as const, params.get("degraded")),
    walletRejects: params.get("wallet") === "reject",
    bar: params.get("bar") !== "0",
  };
}

/** The hash for `route`, without the values left at their defaults. */
export function formatRoute(route: Route): string {
  const params = new URLSearchParams();
  if (route.scenario !== DEFAULT_ROUTE.scenario) {
    params.set("scenario", route.scenario);
  }
  if (route.lang !== null) {
    params.set("lang", route.lang);
  }
  if (route.theme !== null) {
    params.set("theme", route.theme);
  }
  if (route.stale) {
    params.set("stale", "1");
  }
  if (route.degraded !== null) {
    params.set("degraded", route.degraded);
  }
  if (route.walletRejects) {
    params.set("wallet", "reject");
  }
  if (!route.bar) {
    params.set("bar", "0");
  }
  const path = route.section === null ? route.screen : `${route.screen}/${route.section}`;
  const query = params.toString();
  return `#/${path}${query === "" ? "" : `?${query}`}`;
}
