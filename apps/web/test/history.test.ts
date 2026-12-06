/** The history in words: the example's, which holds every kind of event the screen tells. */
import { callerOf, createI18n, told } from "@ballast/ui";
import { describe, expect, it, vi } from "vitest";

// The app's RPC is on the page's own origin.
vi.stubGlobal("location", { origin: "http://localhost" });
const { exampleHistory } = await import("../src/history.js");

const i18n = createI18n("en");
const NOW = Date.UTC(2026, 11, 4, 12);

describe("the example's history", () => {
  const history = exampleHistory(NOW);
  const lines = history.flatMap((transaction) =>
    transaction.events.map((event) => {
      const { by, title, details } = told(event, i18n, () => 4);
      return [by, title, ...details].join(" | ");
    }),
  );

  it("is newest first, with the events numbered without gaps", () => {
    const times = history.map((transaction) => Number(transaction.time));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const numbers = history.flatMap((transaction) => transaction.events.map((e) => e.seq));
    expect([...numbers].sort((a, b) => Number(a - b))).toEqual(
      numbers.map((_, at) => BigInt(at + 1)),
    );
  });

  it("tells the opening as the overview's account holds it, then what the autopilot did", () => {
    expect(lines).toMatchInlineSnapshot(`
      [
        "autopilot | Returned $2,896 of excess from Phoenix and repaid debt | Why: Phoenix margin level was 1,515%, above the autopilot’s maximum. Excess margin earns nothing. | Phoenix margin level: 1,515% → 900% | Kamino debt load: 80% → 71%",
        "autopilot | Borrowed $1,436 on Kamino and added it to Phoenix | Why: Phoenix margin level had fallen to 595%, below the autopilot’s minimum. | Phoenix margin level: 595% → 900% | Kamino debt load: 76% → 80%",
        "autopilot | Borrowed $1,460 on Kamino and added it to Phoenix | Why: Phoenix margin level had fallen to 590%, below the autopilot’s minimum. | Phoenix margin level: 590% → 900% | Kamino debt load: 71% → 76%",
        "owner | Opened a short on Phoenix: 101.2889 SOL",
        "owner | Opened a short on Phoenix: 0.84 ETH",
        "owner | Opened a short on Phoenix: 0.0386 BTC",
        "owner | Added 5,760.37 JLP of collateral on Kamino",
        "owner | Borrowed $24,238 on Kamino",
        "owner | Added $4,238 of margin on Phoenix",
        "owner | Added 5,760.37 JLP of collateral on Kamino",
        "owner | Account created",
        "owner | Kamino position opened",
        "owner | Registered on Phoenix",
      ]
    `);
  });

  it("returns what the autopilot borrowed: the debt ends as the overview shows it", () => {
    const [returned, , first] = history.map((transaction) => transaction.events[0]);
    if (returned?.name !== "Protected" || first?.name !== "Protected") {
      throw new Error("the autopilot's actions are missing");
    }
    expect(returned.after.lending.debt).toBe(first.before.lending.debt);
    expect(callerOf(returned)).not.toBeNull();
  });
});

describe("told", () => {
  it("tells an order without its size when the market's unit is unknown", () => {
    const order = exampleHistory(NOW)
      .flatMap((transaction) => transaction.events)
      .find((event) => event.name === "OrderSent");
    if (order === undefined) {
      throw new Error("no order in the example");
    }
    expect(told(order, i18n).title).toBe("Opened a short on Phoenix: SOL");
  });
});
