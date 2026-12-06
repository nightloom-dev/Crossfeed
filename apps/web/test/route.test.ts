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
    ["/check/", { screen: "wallet-check" }],
    ["/check", { screen: "wallet-check" }],
    ["/account/example", { screen: "account", account: "example" }],
    ["/account/example/history", { screen: "account", account: "example", page: "history" }],
    [
      "/account/example/history?show=autopilot",
      { screen: "account", account: "example", page: "history", show: "autopilot" },
    ],
    [
      "/account/example/history?show=else",
      { screen: "account", account: "example", page: "history" },
    ],
    ["/account/example?show=autopilot", { screen: "account", account: "example" }],
    ["/account/abc/deposit/", { screen: "account", account: "abc", page: "deposit" }],
    [
      "/account/abc/deposit?amount=12.5&from=free",
      { screen: "account", account: "abc", page: "deposit", amount: "12.5", fromFree: true },
    ],
    [
      "/account/abc/deposit?amount=x&from=else",
      { screen: "account", account: "abc", page: "deposit" },
    ],
    ["/account/abc/autopilot", { screen: "account", account: "abc", page: "autopilot" }],
    ["/account/abc/withdraw", { screen: "account", account: "abc", page: "withdraw" }],
    ["/account/abc/loan", { screen: "account", account: "abc", page: "loan" }],
    ["/account/example/close", { screen: "account", account: "example", page: "close" }],
    ["/account/abc/else", { screen: "missing" }],
    ["/check/abc/history", { screen: "missing" }],
    ["/connect", { screen: "connect" }],
    ["/crash-test", { screen: "crash-test" }],
    ["/help", { screen: "help" }],
    ["/new/", { screen: "new" }],
    ["/new/else", { screen: "missing" }],
    ["/elsewhere", { screen: "missing" }],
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
