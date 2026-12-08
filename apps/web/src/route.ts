/**
 * Addresses: `/` is the home page with the wallet check, `/check` the wallet check alone and
 * `/check/{wallet}` its result, `/connect` the wallet's connection, `/new` the creation of an
 * account, `/crash-test` the crash test, `/help` the help. `/account/{id}` is an account's
 * overview, `/account/{id}/history` its history, `/account/{id}/deposit` and
 * `/account/{id}/withdraw` adding funds to it and withdrawing them, `/account/{id}/loan` its
 * Kamino loan, `/account/{id}/autopilot` its autopilot, `/account/{id}/strategy` the strategy's
 * opening, `/account/{id}/hedge` its hedge brought back to JLP's mix, and `/account/{id}/close`
 * closing everything. Anything else is a page that isn't there.
 */
import { startTransition, useCallback, useEffect, useState } from "react";

/** An account's screens besides its overview. */
export type AccountPage =
  | "history"
  | "deposit"
  | "withdraw"
  | "loan"
  | "autopilot"
  | "strategy"
  | "hedge"
  | "close";

export type Route =
  | { readonly screen: "home" }
  | { readonly screen: "missing" }
  | { readonly screen: "connect" }
  | { readonly screen: "new" }
  | { readonly screen: "crash-test" }
  | { readonly screen: "help" }
  /** `/check`: the wallet check's own screen, an address to type. */
  | { readonly screen: "wallet-check" }
  | { readonly screen: "check"; readonly wallet: string }
  | {
      readonly screen: "account";
      readonly account: string;
      readonly page?: AccountPage;
      /** The history shown at first: only the autopilot's actions (`?show=autopilot`). */
      readonly show?: "autopilot";
      /** The amount a deposit starts with, as typed: where advice names one (`?amount=388`). */
      readonly amount?: string;
      /** A deposit of the account's own free USDC to Phoenix margin (`?from=free`). */
      readonly fromFree?: true;
    };

/** The route of a path, which may end with its query: `/account/x/history?show=autopilot`. */
export function parseRoute(location: string): Route {
  const [path = "", search = ""] = location.split("?", 2);
  if (path === "/" || path === "") {
    return { screen: "home" };
  }
  const plain = /^\/(connect|new|crash-test|help)\/?$/u.exec(path);
  if (plain !== null) {
    return { screen: plain[1] as "connect" | "new" | "crash-test" | "help" };
  }
  if (/^\/check\/?$/u.test(path)) {
    return { screen: "wallet-check" };
  }
  const match =
    /^\/(check|account)\/([^/]+)(?:\/(history|deposit|withdraw|loan|autopilot|strategy|hedge|close))?\/?$/u.exec(
      path,
    );
  if (match?.[2] === undefined || (match[1] === "check" && match[3] !== undefined)) {
    return { screen: "missing" };
  }
  const name = decodeURIComponent(match[2]);
  return match[1] === "check"
    ? { screen: "check", wallet: name }
    : match[3] === undefined
      ? { screen: "account", account: name }
      : match[3] === "history" && new URLSearchParams(search).get("show") === "autopilot"
        ? { screen: "account", account: name, page: "history", show: "autopilot" }
        : match[3] === "deposit"
          ? {
              screen: "account",
              account: name,
              page: "deposit",
              ...(/^\d+(?:\.\d+)?$/u.test(amountOf(search)) ? { amount: amountOf(search) } : {}),
              ...(new URLSearchParams(search).get("from") === "free" ? { fromFree: true } : {}),
            }
          : { screen: "account", account: name, page: match[3] as AccountPage };
}

/** The query of an account's route: what its page starts with, if anything. */
function queryOf(route: Extract<Route, { readonly screen: "account" }>): string {
  const query = new URLSearchParams();
  if (route.show !== undefined) {
    query.set("show", route.show);
  }
  if (route.amount !== undefined) {
    query.set("amount", route.amount);
  }
  if (route.fromFree === true) {
    query.set("from", "free");
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

/** The amount in a query, or nothing. */
function amountOf(search: string): string {
  return new URLSearchParams(search).get("amount") ?? "";
}

export function formatRoute(route: Route): string {
  switch (route.screen) {
    case "check":
      return `/check/${encodeURIComponent(route.wallet)}`;
    case "wallet-check":
      return "/check";
    case "account":
      return `/account/${encodeURIComponent(route.account)}${route.page === undefined ? "" : `/${route.page}`}${queryOf(route)}`;
    case "connect":
    case "new":
    case "crash-test":
    case "help":
      return `/${route.screen}`;
    case "home":
      return "/";
    case "missing":
      return location.pathname;
  }
}

/**
 * The current route, and a way to go to another. The back button undoes it, unless the
 * route was replaced: a screen that only sends the visitor on must not catch them going back.
 */
export function useRoute(): [Route, (route: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(() =>
    parseRoute(window.location.pathname + window.location.search),
  );
  useEffect(() => {
    const onPop = () =>
      startTransition(() =>
        setRoute(parseRoute(window.location.pathname + window.location.search)),
      );
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((next: Route, replace = false) => {
    window.history[replace ? "replaceState" : "pushState"](null, "", formatRoute(next));
    // A screen whose code is still on its way leaves the last one up, not a bare "Loading…".
    startTransition(() => setRoute(next));
  }, []);
  return [route, go];
}
