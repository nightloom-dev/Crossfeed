import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "../src/store.js";

describe("what the notifier keeps", () => {
  it("is read again from its file, which only the service's user reads", () => {
    const path = join(mkdtempSync(join(tmpdir(), "notifier-")), "data", "subscriptions.json");
    const store = new Store(path);
    store.follow(1, "a");
    store.follow(2, "a");
    store.follow(2, "b");
    store.setCursor("a", "s1");
    const again = new Store(path);
    expect(again.followers("a")).toEqual([1, 2]);
    expect(again.accounts()).toEqual(["a", "b"]);
    expect(again.cursor("a")).toBe("s1");
    expect(again.cursor("b")).toBeUndefined();
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("keeps nothing about a chat that left, nor about an account nobody follows", () => {
    const path = join(mkdtempSync(join(tmpdir(), "notifier-")), "subscriptions.json");
    const store = new Store(path);
    store.follow(1, "a");
    store.follow(2, "a");
    store.follow(2, "b");
    store.setCursor("a", "s1");
    store.setCursor("b", null);
    store.tell("a", "e1", "uncross");
    store.forget(2);
    expect(store.cursor("a")).toBe("s1");
    expect(store.cursor("b")).toBeUndefined();
    store.unfollow(1, "a");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      chats: {},
      cursors: {},
      health: {},
      told: {},
    });
  });

  it("tells an account without transactions from one never read", () => {
    const store = new Store(null);
    store.follow(1, "a");
    expect(store.cursor("a")).toBeUndefined();
    store.setCursor("a", null);
    expect(store.cursor("a")).toBeNull();
  });
});

describe("the health followers were told of", () => {
  it("is kept per account, and dropped with the account's last follower", () => {
    const store = new Store(null);
    store.follow(1, "A");
    expect(store.health("A")).toBeUndefined();
    store.setHealth("A", null);
    expect(store.health("A")).toBeNull();
    store.setHealth("A", "watch");
    expect(store.health("A")).toBe("watch");
    store.unfollow(1, "A");
    expect(store.health("A")).toBeUndefined();
  });
});
