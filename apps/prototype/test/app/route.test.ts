import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTE, formatRoute, parseRoute, type Route } from "../../src/app/route.js";

describe("route", () => {
  it("reads an empty or unknown address as the overview of the calm scenario", () => {
    expect(parseRoute("")).toEqual(DEFAULT_ROUTE);
    expect(parseRoute("#/")).toEqual(DEFAULT_ROUTE);
    expect(parseRoute("#/nowhere/else?scenario=moon&lang=de&theme=blue")).toEqual(DEFAULT_ROUTE);
  });

  it("reads the screen, the section and every overlay", () => {
    expect(
      parseRoute(
        "#/autopilot/history?scenario=acting&lang=en&theme=dark&stale=1&degraded=phoenix&wallet=reject&bar=0",
      ),
    ).toEqual({
      screen: "autopilot",
      section: "history",
      scenario: "acting",
      lang: "en",
      theme: "dark",
      stale: true,
      degraded: "phoenix",
      walletRejects: true,
      bar: false,
    } satisfies Route);
  });

  it("writes only what differs from the defaults", () => {
    expect(formatRoute(DEFAULT_ROUTE)).toBe("#/overview");
    expect(
      formatRoute({ ...DEFAULT_ROUTE, screen: "close", scenario: "warnOnly", lang: "ru" }),
    ).toBe("#/close?scenario=warnOnly&lang=ru");
  });

  it("reads back what it writes", () => {
    const routes: Route[] = [
      DEFAULT_ROUTE,
      { ...DEFAULT_ROUTE, screen: "autopilot", section: "pending", theme: "light" },
      { ...DEFAULT_ROUTE, section: "venues", scenario: "warnOnly", bar: false },
      {
        screen: "history",
        section: null,
        scenario: "empty",
        lang: "en",
        theme: "dark",
        stale: true,
        degraded: "kamino",
        walletRejects: true,
        bar: false,
      },
    ];
    for (const route of routes) {
      expect(parseRoute(formatRoute(route))).toEqual(route);
    }
  });
});
