import { loadBallastMath } from "@ballast/math";
import { INSTRUCTION_TAG, type KnownEvent } from "@ballast/sdk";
import {
  DEFAULT_SETTINGS,
  jlpBasket,
  OPENING,
  OPENING_PRICES,
  open,
  stateOf,
} from "@ballast/sdk/risk";
import { describe, expect, it } from "vitest";
import {
  eventMessage,
  exampleMessages,
  keeperMessage,
  notable,
  standingMessage,
  uncrossMessage,
} from "../src/words.js";

const ACCOUNT = "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG";
const health = (equity: bigint, debt: bigint) => ({
  lending: { collateral: 40_000_000_000n, debt, liquidationDebt: 25_000_000_000n },
  trading: { equity, maintenance: 1_000_000_000n },
});
const event = (fields: object) => ({ account: ACCOUNT, ...fields }) as unknown as KnownEvent;
const topUp = event({
  name: "Protected",
  remedy: INSTRUCTION_TAG.topUpTrading,
  amount: 3_100_000_000n,
  fractionBps: 0,
  queued: false,
  before: health(5_900_000_000n, 17_750_000_000n),
  after: health(9_000_000_000n, 20_850_000_000n),
});

describe("a notification", () => {
  it("tells an action of the autopilot as the history does, and whose account it is", () => {
    expect(eventMessage(topUp, null)).toBe(
      [
        "<b>Borrowed $3,100 on Kamino and added it to Phoenix</b>",
        "Why: Phoenix margin level had fallen to 590%, below the autopilot’s minimum.",
        "Phoenix margin level: 590% → 900%",
        "Kamino debt load: 71% → 83%",
        "",
        "Account JEKN…WxFG",
      ].join("\n"),
    );
  });

  it("links the account's history on the configured site, and nothing else", () => {
    const text = eventMessage(topUp, "https://crossfeed.example");
    expect(text.match(/href="[^"]*"/gu)).toEqual([
      `href="https://crossfeed.example/account/${ACCOUNT}/history"`,
    ]);
  });

  it("is sent for what the autopilot did and for settings that wait or took effect on their own", () => {
    const settings = (change: string) => event({ name: "SettingsChanged", change });
    expect(
      [
        topUp,
        event({ name: "WithdrawalFinished" }),
        event({ name: "WithdrawalUnpaid" }),
        settings("scheduled"),
        settings("appliedAfterDelay"),
      ].every(notable),
    ).toBe(true);
    expect(
      [
        settings("created"),
        settings("applied"),
        event({ name: "FundsMoved" }),
        event({ name: "OrderSent" }),
        event({ name: "VenueOpened" }),
      ].some(notable),
    ).toBe(false);
  });

  it("gives a scheduled change's time in UTC", () => {
    const text = eventMessage(
      event({ name: "SettingsChanged", change: "scheduled", effectiveAt: 1_780_000_000n }),
      null,
    );
    expect(text).toContain("<b>New autopilot settings take effect May 28, 2026, 8:26 PM UTC</b>");
  });
});

describe("the example", () => {
  it("is the crash test's guarded account on 5 and 6 February 2026, each message marked", async () => {
    const messages = exampleMessages(await loadBallastMath());
    const [intro, ...rest] = messages;
    const outro = rest.pop();
    expect(intro).toContain(
      "An example on the prices of February 5–6, 2026: an account with $20,000",
    );
    expect(rest).toHaveLength(5);
    for (const message of rest) {
      expect(message).toMatch(/^Example · Feb [56], 2026, \d+:\d\d [AP]M UTC\n\n<b>/u);
    }
    expect(outro).toContain("the autopilot acted 5 times in 2 days");
    expect(outro).toContain("neither venue liquidated the account");
    expect(messages.join("\n")).not.toContain("href");
  });
});

describe("how an account stands", () => {
  const state = async () => {
    const jlp = jlpBasket(OPENING_PRICES);
    return stateOf(
      open(OPENING, jlp, OPENING_PRICES),
      jlp,
      OPENING_PRICES,
      await loadBallastMath(),
      DEFAULT_SETTINGS,
      { address: ACCOUNT, spent: 0n, minutes: 1 },
    );
  };

  it("is its health and its headroom in the site's words, with a link to its overview", async () => {
    const lines = standingMessage(ACCOUNT, await state(), true, "https://crossfeed.example").split(
      "\n",
    );
    expect(lines[0]).toBe("<b>Health: Healthy</b>");
    expect(lines[1]).toBe("Both venues are within the autopilot’s settings.");
    expect(lines[2]).toMatch(/^Crypto can rise .+ or fall .+ before your portfolio is at risk\.$/u);
    expect(lines.slice(3)).toEqual([
      "",
      "Account JEKN…WxFG",
      `<a href="https://crossfeed.example/account/${ACCOUNT}">The account’s overview</a>`,
    ]);
  });

  it("says what the health was when the message is about its change, and links nowhere without a site", async () => {
    const text = standingMessage(ACCOUNT, await state(), true, null, "danger");
    expect(text).toContain("The account’s health changed from “At risk” to “Healthy”.");
    expect(text).not.toContain("<a ");
  });

  it("has the headroom of the mode in force", async () => {
    const one = await state();
    expect(standingMessage(ACCOUNT, one, true, null)).not.toBe(
      standingMessage(ACCOUNT, one, false, null),
    );
  });
});

describe("the keeper clearing a crossed book", () => {
  it("is told as a delay of the reduction, with what still works", () => {
    expect(uncrossMessage(ACCOUNT, "https://crossfeed.example").split("\n")).toEqual([
      "<b>Reducing positions on Phoenix is delayed</b>",
      "After a fast price move, Phoenix’s order book holds orders at old prices. While they are there, the autopilot’s reduction doesn’t fit in one transaction. Crossfeed’s bot is clearing these orders, and the autopilot reduces positions after that.",
      "Until then positions on Phoenix stay as they are. “Close everything” still works: it clears these orders itself.",
      "",
      "Account JEKN…WxFG",
      `<a href="https://crossfeed.example/account/${ACCOUNT}">The account’s overview</a>`,
    ]);
  });
});

describe("what only the keeper knows", () => {
  it("is told in the site's words, with what the owner can do", () => {
    expect(keeperMessage("noInstruction", ACCOUNT, null).split("\n")).toEqual([
      "<b>The autopilot needs your help</b>",
      "A venue is at risk, and the autopilot can’t fix it alone: neither a transfer nor a reduction within your settings helps. Add funds or reduce positions.",
      "",
      "Account JEKN…WxFG",
    ]);
    expect(keeperMessage("waiting", ACCOUNT, null)).toContain(
      "<b>The autopilot is waiting for a Phoenix withdrawal</b>",
    );
    expect(keeperMessage("broken", ACCOUNT, null)).toContain(
      "<b>The autopilot can’t complete an action</b>",
    );
  });

  it("tells a crossed book as the delay it is", () => {
    expect(keeperMessage("uncross", ACCOUNT, null)).toBe(uncrossMessage(ACCOUNT, null));
  });
});
