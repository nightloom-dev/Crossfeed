import { describe, expect, it } from "vitest";
import { type KeeperStatus, noticeOf, parseStatus, readStatus } from "../src/keeper.js";
import { Store } from "../src/store.js";

const ACCOUNT = "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG";
const NOW = Date.parse("2026-12-05T12:10:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

/** The keeper's answer (ADR 0012, "What the owner hears"), out of band for five minutes. */
const answer = (outcome: string, detail: Record<string, string> = {}, over: object = {}) => ({
  account: ACCOUNT,
  outcome,
  detail,
  since: ago(10_000),
  outOfBandSince: ago(300_000),
  checkedAt: ago(5_000),
  ...over,
});
const status = (...given: Parameters<typeof answer>) =>
  parseStatus(ACCOUNT, answer(...given)) as KeeperStatus;

describe("the keeper's status", () => {
  it("is read with its episode, and without the operator's reason", () => {
    const read = status("broken", { what: "reduceTrading", reason: "RPC said: secret" });
    expect(read).toEqual({
      outcome: "broken",
      what: "reduceTrading",
      episode: ago(300_000),
      since: NOW - 300_000,
      checkedAt: NOW - 5_000,
    });
  });

  it.each([
    ["another account's", answer("inBand", {}, { account: "someone else" })],
    ["no outcome", { account: ACCOUNT }],
    ["not an object", "inBand"],
    ["nothing", null],
  ])("is not read from %s answer", (_, body) => {
    expect(parseStatus(ACCOUNT, body)).toBeNull();
  });

  it("is asked for at the keeper's address, and a keeper that does not follow the account says nothing", async () => {
    const asked: string[] = [];
    const keeper = (body: unknown, code = 200) =>
      (async (url: string) => {
        asked.push(url);
        return new Response(JSON.stringify(body), { status: code });
      }) as typeof fetch;
    expect(await readStatus("http://keeper:8080", ACCOUNT, keeper(answer("inBand")))).toMatchObject(
      { outcome: "inBand" },
    );
    expect(asked).toEqual([`http://keeper:8080/accounts/${ACCOUNT}`]);
    expect(await readStatus("http://keeper:8080", ACCOUNT, keeper({}, 404))).toBeNull();
    await expect(readStatus("http://keeper:8080", ACCOUNT, keeper({}, 503))).rejects.toThrow(
      "HTTP 503",
    );
  });
});

describe("what followers are told of it", () => {
  it.each([
    ["the rule names an action no instruction runs", status("noInstruction"), "noInstruction"],
    ["uncross cranks were sent", status("sent", { what: "uncross" }), "uncross"],
    ["uncross cranks landed", status("landed", { what: "uncross", signature: "s" }), "uncross"],
    [
      "a remedy has waited on a withdrawal",
      status("waiting", { remedy: "repayLending" }),
      "waiting",
    ],
    ["a venue refuses a remedy", status("broken", { what: "topUpTrading", reason: "r" }), "broken"],
  ])("%s: told", (_, read, notice) => {
    expect(noticeOf(read, NOW)).toBe(notice);
  });

  const fresh = { outOfBandSince: ago(30_000) };
  it.each([
    ["a remedy was sent: the chain's event tells it", status("sent", { what: "reduceTrading" })],
    ["a remedy landed", status("landed", { what: "repayLending", signature: "s" })],
    ["a wait that has just begun", status("waiting", { remedy: "repayLending" }, fresh)],
    ["a refusal that has just begun", status("broken", { what: "topUpTrading" }, fresh)],
    ["a withdrawal's step that fails", status("broken", { what: "finishWithdrawal" })],
    ["a payout in Phoenix's queue", status("queued")],
    ["an account in its band", status("inBand", {}, { outOfBandSince: null })],
    [
      "a notice in band: the status is not of an episode",
      status("noInstruction", {}, { outOfBandSince: null }),
    ],
    [
      "a status the keeper wrote long ago",
      status("noInstruction", {}, { checkedAt: ago(600_000) }),
    ],
    ["an account never checked", status("noInstruction", {}, { checkedAt: null })],
    ["an outcome added later", status("somethingNew")],
  ])("%s: not told", (_, read) => {
    expect(noticeOf(read, NOW)).toBeNull();
  });
});

describe("a notice is told once an episode", () => {
  it("rounds of cranks in one episode are one message, and the next episode tells again", () => {
    const store = new Store(null);
    store.follow(1, ACCOUNT);
    expect(store.tell(ACCOUNT, "e1", "uncross")).toBe(true);
    expect(store.tell(ACCOUNT, "e1", "uncross")).toBe(false);
    // Another thing in the same episode is news once too.
    expect(store.tell(ACCOUNT, "e1", "broken")).toBe(true);
    expect(store.tell(ACCOUNT, "e1", "uncross")).toBe(false);
    expect(store.tell(ACCOUNT, "e1", "broken")).toBe(false);
    expect(store.tell(ACCOUNT, "e2", "uncross")).toBe(true);
  });

  it("is forgotten with the account nobody follows", () => {
    const store = new Store(null);
    store.follow(1, ACCOUNT);
    store.tell(ACCOUNT, "e1", "uncross");
    store.unfollow(1, ACCOUNT);
    store.follow(1, ACCOUNT);
    expect(store.tell(ACCOUNT, "e1", "uncross")).toBe(true);
  });
});
