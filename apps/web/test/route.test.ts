import { describe, expect, it } from "vitest";
import { formatRoute, parseRoute } from "../src/route.js";

describe("routes", () => {
  it.each([
    ["/", { screen: "home" }],
    [
      "/check/4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
      { screen: "check", wallet: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi" },
    ],
    ["/check/abc/", { screen: "check", wallet: "abc" }],
    ["/check/", { screen: "home" }],
    ["/account/example", { screen: "account", account: "example" }],
    ["/account/example/history", { screen: "account", account: "example", page: "history" }],
    ["/account/abc/deposit/", { screen: "account", account: "abc", page: "deposit" }],
    ["/account/abc/autopilot", { screen: "account", account: "abc", page: "autopilot" }],
    ["/account/abc/withdraw", { screen: "account", account: "abc", page: "withdraw" }],
    ["/account/abc/loan", { screen: "account", account: "abc", page: "loan" }],
    ["/account/example/close", { screen: "account", account: "example", page: "close" }],
    ["/account/abc/else", { screen: "home" }],
    ["/check/abc/history", { screen: "home" }],
    ["/connect", { screen: "connect" }],
    ["/crash-test", { screen: "crash-test" }],
    ["/help", { screen: "help" }],
    ["/new/", { screen: "new" }],
    ["/new/else", { screen: "home" }],
    ["/elsewhere", { screen: "home" }],
  ] as const)("%s", (path, route) => {
    expect(parseRoute(path)).toEqual(route);
  });

  it("formats what it parses", () => {
    const route = {
      screen: "check",
      wallet: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
    } as const;
    expect(parseRoute(formatRoute(route))).toEqual(route);
    expect(formatRoute({ screen: "account", account: "abc" })).toBe("/account/abc");
    expect(formatRoute({ screen: "account", account: "abc", page: "history" })).toBe(
      "/account/abc/history",
    );
    expect(formatRoute({ screen: "home" })).toBe("/");
    expect(formatRoute({ screen: "new" })).toBe("/new");
  });
});
