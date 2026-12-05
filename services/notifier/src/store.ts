/**
 * What the notifier keeps (`ballast-plan.md`, 6.6): a chat's number and the accounts it
 * follows, and how far each account's history has been told. Nothing says who owns an
 * account: anyone may follow any, as anyone may read it on the chain.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** How many accounts one chat follows: each is a request to the RPC at every check. */
export const MAX_ACCOUNTS = 5;

interface Stored {
  /** The accounts each chat follows, by the chat's number. */
  chats: Record<string, string[]>;
  /**
   * Per followed account, the newest transaction its followers have been told of; `null`
   * if the node listed none. Absent until the account is first read.
   */
  cursors: Record<string, string | null>;
  /**
   * Per followed account, the health its followers were last told of; `null` while it holds
   * nothing or is not there. Absent until the account is first read.
   */
  health: Record<string, string | null>;
  /**
   * Per followed account, the episode its followers were last told about from the keeper's
   * status, and what they were told in it (`keeper.ts`). Absent until something was told.
   */
  told: Record<string, { episode: string; notices: string[] }>;
}

export class Store {
  private readonly state: Stored = { chats: {}, cursors: {}, health: {}, told: {} };

  /** `path`: the JSON file to keep it in; `null` keeps it in memory, as the tests do. */
  constructor(private readonly path: string | null) {
    if (path === null) {
      return;
    }
    try {
      const read = JSON.parse(readFileSync(path, "utf8")) as Partial<Stored>;
      this.state = {
        chats: read.chats ?? {},
        cursors: read.cursors ?? {},
        health: read.health ?? {},
        told: read.told ?? {},
      };
    } catch (error) {
      // No file yet is a first start; a file that can't be read is not to be overwritten.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  // ponytail: one JSON file rewritten whole on every change; a database when the indexer brings one (6.1).
  private save(): void {
    if (this.path === null) {
      return;
    }
    mkdirSync(dirname(this.path), { recursive: true });
    const draft = `${this.path}.tmp`;
    // Only the service's user reads it: chat numbers are personal data.
    writeFileSync(draft, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    renameSync(draft, this.path);
  }

  /** The accounts `chat` follows. */
  of(chat: number): readonly string[] {
    return this.state.chats[chat] ?? [];
  }

  /** Every account some chat follows. */
  accounts(): readonly string[] {
    return [...new Set(Object.values(this.state.chats).flat())];
  }

  /** The chats that follow `account`. */
  followers(account: string): readonly number[] {
    return Object.entries(this.state.chats)
      .filter(([, accounts]) => accounts.includes(account))
      .map(([chat]) => Number(chat));
  }

  follow(chat: number, account: string): "done" | "already" | "limit" {
    const followed = this.of(chat);
    if (followed.includes(account)) {
      return "already";
    }
    if (followed.length >= MAX_ACCOUNTS) {
      return "limit";
    }
    this.state.chats[chat] = [...followed, account];
    this.save();
    return "done";
  }

  /** False if `chat` did not follow `account`. */
  unfollow(chat: number, account: string): boolean {
    const followed = this.of(chat);
    if (!followed.includes(account)) {
      return false;
    }
    this.keep(
      chat,
      followed.filter((one) => one !== account),
    );
    return true;
  }

  /** Deletes everything about `chat`. */
  forget(chat: number): void {
    if (chat in this.state.chats) {
      this.keep(chat, []);
    }
  }

  private keep(chat: number, accounts: string[]): void {
    if (accounts.length === 0) {
      delete this.state.chats[chat];
    } else {
      this.state.chats[chat] = accounts;
    }
    // An account nobody follows is not read, so where its history stopped means nothing.
    const followed = new Set(this.accounts());
    for (const kept of [this.state.cursors, this.state.health, this.state.told]) {
      for (const account of Object.keys(kept)) {
        if (!followed.has(account)) {
          delete kept[account];
        }
      }
    }
    this.save();
  }

  /** See {@link Stored.cursors}; `undefined` until the account is first read. */
  cursor(account: string): string | null | undefined {
    return this.state.cursors[account];
  }

  setCursor(account: string, cursor: string | null): void {
    if (this.state.cursors[account] !== cursor || !(account in this.state.cursors)) {
      this.state.cursors[account] = cursor;
      this.save();
    }
  }

  /** See {@link Stored.health}; `undefined` until the account is first read. */
  health(account: string): string | null | undefined {
    return this.state.health[account];
  }

  setHealth(account: string, health: string | null): void {
    if (this.state.health[account] !== health || !(account in this.state.health)) {
      this.state.health[account] = health;
      this.save();
    }
  }

  /**
   * Whether `notice` is news for `account`'s followers in `episode`, and from now on it is
   * not: a notice is told once an episode. See {@link Stored.told}.
   */
  tell(account: string, episode: string, notice: string): boolean {
    const told = this.state.told[account];
    if (told?.episode === episode && told.notices.includes(notice)) {
      return false;
    }
    this.state.told[account] = {
      episode,
      notices: told?.episode === episode ? [...told.notices, notice] : [notice],
    };
    this.save();
    return true;
  }
}
