import { describe, expect, it } from "vitest";
import { answer, MENU } from "../src/bot.js";
import { MAX_ACCOUNTS, Store } from "../src/store.js";
import { i18n, literal } from "../src/words.js";

/** What the bot adds while the program is not on the chain its RPC reads. */
const NOT_LIVE = literal(i18n.t("notify.bot.notLive.note"));
const ACCOUNT = "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG";
const OTHER = "So11111111111111111111111111111111111111112";
const CHAT = 7;
const said = (text: string, store = new Store(null), live = true) =>
  answer(text, CHAT, store, live).texts.join("\n");

describe("the bot's commands", () => {
  it("says at the start what it does, what it keeps, and that there is nothing to report yet", () => {
    const text = said("/start", new Store(null), false);
    expect(text).toContain("what Crossfeed’s autopilot does on an account");
    expect(text).toContain("/stop deletes them");
    expect(text).toContain(NOT_LIVE);
    expect(said("/start")).not.toContain(NOT_LIVE);
  });

  it("follows an account by the command, by the site's link and by the address alone", () => {
    for (const text of [
      `/watch ${ACCOUNT}`,
      `/start ${ACCOUNT}`,
      ACCOUNT,
      `/watch@bot ${ACCOUNT}`,
    ]) {
      const store = new Store(null);
      expect(said(text, store)).toContain("You follow account JEKN…WxFG.");
      expect(store.followers(ACCOUNT)).toEqual([CHAT]);
    }
  });

  it("follows an account once, and a few accounts at most", () => {
    const store = new Store(null);
    said(`/watch ${ACCOUNT}`, store);
    expect(said(`/watch ${ACCOUNT}`, store)).toBe("You already follow account JEKN…WxFG.");
    for (let chat = 0; chat < MAX_ACCOUNTS; chat += 1) {
      store.follow(99, `${chat}`);
    }
    expect(answer(`/watch ${ACCOUNT}`, 99, store, true).texts[0]).toContain(
      `up to ${MAX_ACCOUNTS} accounts`,
    );
    expect(store.followers(ACCOUNT)).toEqual([CHAT]);
  });

  it("asks for an address that is one, showing the command as text", () => {
    const store = new Store(null);
    expect(said("/watch", store)).toContain("/watch &lt;address&gt;");
    expect(said("/watch <b>me</b>", store)).toContain("This is not a Solana address.");
    expect(said("hello", store)).toBe("There is no such command. /help lists them all.");
    expect(store.accounts()).toEqual([]);
  });

  it("lists, stops following, and deletes everything about the chat", () => {
    const store = new Store(null);
    expect(said("/list", store)).toContain("You follow no accounts yet.");
    said(`/watch ${ACCOUNT}`, store);
    said(`/watch ${OTHER}`, store);
    expect(said("/list", store)).toBe(
      `Accounts you follow\n<code>${ACCOUNT}</code>\n<code>${OTHER}</code>`,
    );
    expect(said(`/unwatch ${OTHER}`, store)).toBe("You no longer follow account So11…1112.");
    expect(said(`/unwatch ${OTHER}`, store)).toContain("You do not follow this account.");
    expect(said("/stop", store)).toContain("Deleted");
    expect(store.accounts()).toEqual([]);
  });

  it("plays the example on its command and on the site's link", () => {
    for (const text of ["/example", "/start example"]) {
      expect(answer(text, CHAT, new Store(null), false)).toEqual({ texts: [], example: true });
    }
  });

  it("names every command in the menu and in the help", () => {
    const help = said("/help");
    for (const { command, description } of MENU) {
      expect(help).toContain(`/${command}`);
      expect(help).toContain(description);
    }
    expect(said("/test")).toBe("Crossfeed test notification. This channel works.");
  });
});

describe("/status", () => {
  it("asks for the chat's accounts to be read, or the one named", () => {
    const store = new Store(null);
    store.follow(CHAT, ACCOUNT);
    expect(answer("/status", CHAT, store, true)).toEqual({ texts: [], status: [ACCOUNT] });
    expect(answer(`/status ${OTHER}`, CHAT, store, true)).toEqual({ texts: [], status: [OTHER] });
  });

  it("reads nothing for a chat that follows nothing, for no address, or before the program is live", () => {
    expect(said("/status")).toContain("You follow no accounts yet");
    expect(said("/status not-an-address")).toContain("address");
    expect(answer("/status not-an-address", CHAT, new Store(null), true).status).toBeUndefined();
    const store = new Store(null);
    store.follow(CHAT, ACCOUNT);
    expect(answer("/status", CHAT, store, false).status).toBeUndefined();
    expect(said("/status", store, false)).toContain(NOT_LIVE);
  });
});
