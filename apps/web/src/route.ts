/**
 * Addresses (`docs/ux/information-architecture.md`, «Адреса»): `/` is the home page with
 * the wallet check, `/check/{wallet}` its result, `/connect` the wallet's connection, `/new`
 * the creation of an account, `/crash-test` the crash test, `/account/{id}` an account's
 * overview, `/account/{id}/history` its history, `/account/{id}/deposit` and
 * `/account/{id}/withdraw` adding funds to it and withdrawing them, `/account/{id}/loan` its
 * Kamino loan, `/account/{id}/autopilot` its autopilot, and `/account/{id}/close` closing
 * everything, and `/help` the help. Anything else is the home page.
 */
import { useCallback, useEffect, useState } from "react";

/** An account's screens besides its overview. */
export type AccountPage =
  | "history"
  | "deposit"
  | "withdraw"
  | "loan"
  | "autopilot"
  | "strategy"
  | "close";

export type Route =
  | { readonly screen: "home" }
  | { readonly screen: "connect" }
  | { readonly screen: "new" }
  | { readonly screen: "crash-test" }
  | { readonly screen: "help" }
  | { readonly screen: "check"; readonly wallet: string }
  | { readonly screen: "account"; readonly account: string; readonly page?: AccountPage };

export function parseRoute(path: string): Route {
  const plain = /^\/(connect|new|crash-test|help)\/?$/u.exec(path);
  if (plain !== null) {
    return { screen: plain[1] as "connect" | "new" | "crash-test" | "help" };
  }
  const match =
    /^\/(check|account)\/([^/]+)(?:\/(history|deposit|withdraw|loan|autopilot|strategy|close))?\/?$/u.exec(
      path,
    );
  if (match?.[2] === undefined || (match[1] === "check" && match[3] !== undefined)) {
    return { screen: "home" };
  }
  const name = decodeURIComponent(match[2]);
  return match[1] === "check"
    ? { screen: "check", wallet: name }
    : match[3] === undefined
      ? { screen: "account", account: name }
      : { screen: "account", account: name, page: match[3] as AccountPage };
}

export function formatRoute(route: Route): string {
  switch (route.screen) {
    case "check":
      return `/check/${encodeURIComponent(route.wallet)}`;
    case "account":
      return `/account/${encodeURIComponent(route.account)}${route.page === undefined ? "" : `/${route.page}`}`;
    case "connect":
    case "new":
    case "crash-test":
    case "help":
      return `/${route.screen}`;
    case "home":
      return "/";
  }
}

/**
 * The current route, and a way to go to another. The back button undoes it, unless the
 * route was replaced: a screen that only sends the visitor on must not catch them going back.
 */
export function useRoute(): [Route, (route: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((next: Route, replace = false) => {
    window.history[replace ? "replaceState" : "pushState"](null, "", formatRoute(next));
    setRoute(next);
  }, []);
  return [route, go];
}
