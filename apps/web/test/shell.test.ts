import { describe, expect, it, vi } from "vitest";

// The shell reads the account through the app's RPC, made from the page's address.
vi.stubGlobal("location", { origin: "http://localhost" });
const { sections } = await import("../src/shell.js");
const { EXAMPLE } = await import("../src/rpc.js");

const ACCOUNT = "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG";
const current = (route: Parameters<typeof sections>[0]) =>
  sections(route)
    .filter((section) => section.current)
    .map((section) => section.label);

describe("the sections the bars show", () => {
  it("are the site's away from an account, with the wallet check for its result too", () => {
    expect(sections({ screen: "home" }).map((section) => section.label)).toEqual([
      "nav.check",
      "nav.crashTest",
      "nav.example",
      "nav.help",
    ]);
    expect(current({ screen: "check", wallet: ACCOUNT })).toEqual(["nav.check"]);
    expect(current({ screen: "crash-test" })).toEqual(["nav.crashTest"]);
    expect(current({ screen: "help" })).toEqual(["nav.help"]);
    expect(current({ screen: "connect" })).toEqual([]);
  });

  it("are the account's on its screens, five at most for the phone's bar", () => {
    const shown = sections({ screen: "account", account: ACCOUNT }, { owned: true });
    expect(shown.map((section) => section.label)).toEqual([
      "nav.overview",
      "nav.funds",
      "nav.loan",
      "nav.autopilot",
      "nav.history",
    ]);
    expect(current({ screen: "account", account: ACCOUNT })).toEqual(["nav.overview"]);
  });

  it("show what signs only once the wallet is read to be the owner", () => {
    for (const whose of [{}, { viewOnly: true }]) {
      expect(
        sections({ screen: "account", account: ACCOUNT }, whose).map((section) => section.label),
      ).toEqual(["nav.overview", "nav.autopilot", "nav.history"]);
    }
  });

  it("mark the overview on the strategy, the hedge and closing: each is reached from it", () => {
    for (const page of ["strategy", "hedge", "close"] as const) {
      expect(current({ screen: "account", account: ACCOUNT, page })).toEqual(["nav.overview"]);
    }
  });

  it("keep adding and withdrawing in one section", () => {
    for (const page of ["deposit", "withdraw"] as const) {
      expect(
        sections({ screen: "account", account: ACCOUNT, page }, { owned: true })
          .filter((section) => section.current)
          .map((section) => section.label),
      ).toEqual(["nav.funds"]);
    }
  });

  it("leave the example what there is to look at: nothing in it is signed", () => {
    const shown = sections({ screen: "account", account: EXAMPLE, page: "history" });
    expect(shown.map((section) => section.label)).toEqual([
      "nav.overview",
      "nav.autopilot",
      "nav.history",
    ]);
    expect(shown.every((section) => section.to.screen === "account")).toBe(true);
  });
});
