/**
 * What the indexer keeps (ADR 0017, "Storage"): one SQLite file through Node's own
 * `node:sqlite`, no dependency.
 *
 * - `transactions`: every transaction of the program the indexer listed, with its commitment
 *   and what it gave. It is the ledger that makes ingestion idempotent.
 * - `events`: the events in them, as the SDK decoded them, by transaction and position.
 * - `accounts`, `records` and `globals`: derived from the events, per view (`confirmed` or
 *   `finalized`), and rebuilt from them whenever an account's events change (`dirty`).
 *
 * Every write that belongs together is one SQL transaction: a crash leaves the file as it
 * was before the write or after it, and an account whose events changed stays `dirty` until
 * its derived rows are written.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { sortable, unsortable } from "./json.js";
import type { ExtractedEvent } from "./transaction.js";

export type Commitment = "confirmed" | "finalized";
/** What derived data is computed from: every event landed, or only the finalized ones. */
export type View = Commitment;
export const VIEWS: readonly View[] = ["confirmed", "finalized"];

/** What a transaction gave: see `Extracted` in `transaction.ts`. */
export type TransactionStatus = "failed" | "quiet" | "events" | "quarantined";

/** The version of the tables below. Another version is refused: `rebuild` makes this one. */
export const SCHEMA_VERSION = "1";

export interface TransactionRow {
  readonly signature: string;
  readonly slot: bigint;
  /** Unix seconds; `null` if the node did not say. */
  readonly blockTime: bigint | null;
  readonly commitment: Commitment;
  readonly status: TransactionStatus;
  readonly reason: string | null;
}

/** An event with the transaction it landed in. */
export interface EventRow {
  readonly signature: string;
  readonly position: number;
  readonly slot: bigint;
  readonly blockTime: bigint | null;
  readonly commitment: Commitment;
  readonly seq: bigint;
  readonly name: string;
  readonly body: string;
  readonly owner: string | null;
}

/** The kinds of derived records, each listed per account. */
export type RecordKind = "event" | "protection" | "withdrawal" | "settings";

/** An account's derived data in one view. */
export interface DerivedRows {
  readonly owner: string | null;
  readonly summary: string;
  readonly records: readonly {
    readonly kind: RecordKind;
    readonly seq: bigint;
    readonly body: string;
  }[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS transactions (
  signature TEXT PRIMARY KEY,
  slot INTEGER NOT NULL,
  block_time INTEGER,
  commitment TEXT NOT NULL CHECK (commitment IN ('confirmed', 'finalized')),
  status TEXT NOT NULL CHECK (status IN ('failed', 'quiet', 'events', 'quarantined')),
  reason TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS transactions_by_commitment ON transactions (commitment, slot);
CREATE TABLE IF NOT EXISTS events (
  signature TEXT NOT NULL REFERENCES transactions (signature) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  account TEXT,
  seq TEXT,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  owner TEXT,
  PRIMARY KEY (signature, position)
) STRICT;
CREATE INDEX IF NOT EXISTS events_by_account ON events (account, seq);
CREATE TABLE IF NOT EXISTS dirty (account TEXT PRIMARY KEY) STRICT;
CREATE TABLE IF NOT EXISTS accounts (
  view TEXT NOT NULL,
  address TEXT NOT NULL,
  owner TEXT,
  summary TEXT NOT NULL,
  PRIMARY KEY (view, address)
) STRICT;
CREATE INDEX IF NOT EXISTS accounts_by_owner ON accounts (view, owner, address);
CREATE TABLE IF NOT EXISTS records (
  view TEXT NOT NULL,
  account TEXT NOT NULL,
  kind TEXT NOT NULL,
  seq TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (view, account, kind, seq)
) STRICT;
CREATE TABLE IF NOT EXISTS globals (view TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
`;

const TABLES = ["globals", "records", "accounts", "dirty", "events", "transactions", "meta"];

/** The store was written by another version of the indexer's tables. */
export class SchemaMismatch extends Error {
  override readonly name = "SchemaMismatch";
}

export class Store {
  readonly #db: DatabaseSync;

  /**
   * `path`: the SQLite file, made with its directory if missing; `":memory:"` for tests.
   * `fresh` drops whatever the file holds first, whatever version wrote it: a rebuild.
   */
  constructor(path: string, options: { readonly fresh?: boolean } = {}) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true });
    }
    this.#db = new DatabaseSync(path);
    if (path !== ":memory:") {
      // Readers (the API) and the writer (ingestion) share the file without blocking. A
      // power cut may lose the last commits, never corrupt the file: they are fetched again.
      this.#db.exec("PRAGMA journal_mode = WAL");
      this.#db.exec("PRAGMA synchronous = NORMAL");
    }
    this.#db.exec("PRAGMA foreign_keys = ON");
    if (options.fresh === true) {
      this.#drop();
    }
    this.#create();
  }

  #create(): void {
    this.#db.exec(SCHEMA);
    const version = this.meta("schema");
    if (version === null) {
      this.setMeta("schema", SCHEMA_VERSION);
    } else if (version !== SCHEMA_VERSION) {
      throw new SchemaMismatch(
        `the store holds tables of version ${version}, this indexer writes ${SCHEMA_VERSION}: run \`rebuild\``,
      );
    }
  }

  close(): void {
    this.#db.close();
  }

  /** Deletes everything, for a rebuild from the chain. */
  wipe(): void {
    this.#drop();
    this.#create();
  }

  #drop(): void {
    for (const table of TABLES) {
      this.#db.exec(`DROP TABLE IF EXISTS ${table}`);
    }
  }

  /** Runs `work` as one SQL transaction: all of it is written, or none. */
  atomically<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #all(sql: string, ...params: SQLInputValue[]): Record<string, SQLOutputValue>[] {
    const statement = this.#db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all(...params);
  }

  #run(sql: string, ...params: SQLInputValue[]): void {
    this.#db.prepare(sql).run(...params);
  }

  meta(key: string): string | null {
    const row = this.#all("SELECT value FROM meta WHERE key = ?", key)[0];
    return row === undefined ? null : text(row, "value");
  }

  setMeta(key: string, value: string | null): void {
    if (value === null) {
      this.#run("DELETE FROM meta WHERE key = ?", key);
    } else {
      this.#run(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        key,
        value,
      );
    }
  }

  transaction(signature: string): TransactionRow | undefined {
    const row = this.#all("SELECT * FROM transactions WHERE signature = ?", signature)[0];
    return row === undefined ? undefined : transactionOf(row);
  }

  /** The transactions not yet finalized, oldest first. */
  unsettled(): TransactionRow[] {
    return this.#all(
      "SELECT * FROM transactions WHERE commitment = 'confirmed' ORDER BY slot, signature",
    ).map(transactionOf);
  }

  /**
   * Keeps `transaction` and its events, in place of what was kept under its signature: a
   * transaction a rollback dropped can land again in another slot. Marks their accounts dirty.
   */
  record(transaction: TransactionRow, events: readonly ExtractedEvent[]): void {
    this.atomically(() => {
      this.#forget(transaction.signature);
      this.#run(
        "INSERT INTO transactions (signature, slot, block_time, commitment, status, reason) VALUES (?, ?, ?, ?, ?, ?)",
        transaction.signature,
        transaction.slot,
        transaction.blockTime,
        transaction.commitment,
        transaction.status,
        transaction.reason,
      );
      for (const event of events) {
        this.#run(
          "INSERT INTO events (signature, position, account, seq, name, version, body, owner) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          transaction.signature,
          event.position,
          event.account,
          event.seq === null ? null : sortable(event.seq),
          event.name,
          event.version,
          event.body,
          event.owner,
        );
      }
      this.#markDirty(transaction.signature);
    });
  }

  /** Marks a kept transaction finalized: what it gave enters the finalized view. */
  finalize(signature: string): void {
    this.atomically(() => {
      this.#run(
        "UPDATE transactions SET commitment = 'finalized' WHERE signature = ? AND commitment = 'confirmed'",
        signature,
      );
      this.#markDirty(signature);
    });
  }

  /** Forgets a transaction a rollback dropped, and its events. */
  drop(signature: string): void {
    this.atomically(() => this.#forget(signature));
  }

  #forget(signature: string): void {
    this.#markDirty(signature);
    this.#run("DELETE FROM transactions WHERE signature = ?", signature);
  }

  #markDirty(signature: string): void {
    this.#run(
      "INSERT OR IGNORE INTO dirty (account) SELECT DISTINCT account FROM events WHERE signature = ? AND account IS NOT NULL",
      signature,
    );
  }

  /** Marks every account with an event dirty, for derived data written afresh. */
  markAllDirty(): void {
    this.#run(
      "INSERT OR IGNORE INTO dirty (account) SELECT DISTINCT account FROM events WHERE account IS NOT NULL",
    );
  }

  dirty(): string[] {
    return this.#all("SELECT account FROM dirty ORDER BY account").map((row) =>
      text(row, "account"),
    );
  }

  /** `account`'s events in every transaction kept, by `seq`. */
  eventsOf(account: string): EventRow[] {
    return this.#all(
      `SELECT e.signature, e.position, e.seq, e.name, e.body, e.owner, t.slot, t.block_time, t.commitment
       FROM events e JOIN transactions t ON t.signature = e.signature
       WHERE e.account = ? ORDER BY e.seq, t.slot, e.signature, e.position`,
      account,
    ).map((row) => ({
      signature: text(row, "signature"),
      position: Number(integer(row, "position")),
      seq: BigInt(text(row, "seq")),
      name: text(row, "name"),
      body: text(row, "body"),
      owner: nullableText(row, "owner"),
      slot: integer(row, "slot"),
      blockTime: nullableInteger(row, "block_time"),
      commitment: text(row, "commitment") as Commitment,
    }));
  }

  /** Writes `account`'s derived rows in each view (`null`: none in it) and clears its mark. */
  saveDerived(account: string, derived: Readonly<Record<View, DerivedRows | null>>): void {
    this.atomically(() => {
      this.#run("DELETE FROM accounts WHERE address = ?", account);
      this.#run("DELETE FROM records WHERE account = ?", account);
      for (const view of VIEWS) {
        const rows = derived[view];
        if (rows === null) {
          continue;
        }
        this.#run(
          "INSERT INTO accounts (view, address, owner, summary) VALUES (?, ?, ?, ?)",
          view,
          account,
          rows.owner,
          rows.summary,
        );
        for (const record of rows.records) {
          this.#run(
            "INSERT INTO records (view, account, kind, seq, body) VALUES (?, ?, ?, ?, ?)",
            view,
            account,
            record.kind,
            sortable(record.seq),
            record.body,
          );
        }
      }
      this.#run("DELETE FROM dirty WHERE account = ?", account);
    });
  }

  saveGlobals(view: View, body: string): void {
    this.#run(
      "INSERT INTO globals (view, body) VALUES (?, ?) ON CONFLICT (view) DO UPDATE SET body = excluded.body",
      view,
      body,
    );
  }

  globals(view: View): string | undefined {
    const row = this.#all("SELECT body FROM globals WHERE view = ?", view)[0];
    return row === undefined ? undefined : text(row, "body");
  }

  /** Every account's summary in `view`, by address. */
  summaries(view: View): string[] {
    return this.#all("SELECT summary FROM accounts WHERE view = ? ORDER BY address", view).map(
      (row) => text(row, "summary"),
    );
  }

  /** Accounts in `view`, by address after `after`, of `owner` if given. */
  accountPage(
    view: View,
    page: { readonly owner?: string; readonly after?: string; readonly limit: number },
  ): string[] {
    return this.#all(
      `SELECT summary FROM accounts WHERE view = ? AND (? IS NULL OR owner = ?) AND (? IS NULL OR address > ?)
       ORDER BY address LIMIT ?`,
      view,
      page.owner ?? null,
      page.owner ?? null,
      page.after ?? null,
      page.after ?? null,
      page.limit,
    ).map((row) => text(row, "summary"));
  }

  summary(view: View, address: string): string | undefined {
    const row = this.#all(
      "SELECT summary FROM accounts WHERE view = ? AND address = ?",
      view,
      address,
    )[0];
    return row === undefined ? undefined : text(row, "summary");
  }

  /** `account`'s records of `kind` in `view`, newest first, before `before` if given. */
  recordPage(
    view: View,
    account: string,
    kind: RecordKind,
    page: { readonly before?: bigint; readonly limit: number },
  ): { seq: string; body: string }[] {
    return this.#all(
      `SELECT seq, body FROM records WHERE view = ? AND account = ? AND kind = ? AND (? IS NULL OR seq < ?)
       ORDER BY seq DESC LIMIT ?`,
      view,
      account,
      kind,
      page.before === undefined ? null : sortable(page.before),
      page.before === undefined ? null : sortable(page.before),
      page.limit,
    ).map((row) => ({ seq: unsortable(text(row, "seq")), body: text(row, "body") }));
  }

  /** What the store holds, for the health check and the metrics. */
  counts(): {
    readonly transactions: Readonly<Record<TransactionStatus, number>>;
    readonly unsettled: number;
    readonly events: number;
    readonly dirty: number;
  } {
    const transactions: Record<TransactionStatus, number> = {
      failed: 0,
      quiet: 0,
      events: 0,
      quarantined: 0,
    };
    for (const row of this.#all("SELECT status, count(*) AS n FROM transactions GROUP BY status")) {
      transactions[text(row, "status") as TransactionStatus] = Number(integer(row, "n"));
    }
    const count = (sql: string) => Number(integer(this.#all(sql)[0] ?? {}, "n"));
    return {
      transactions,
      unsettled: count("SELECT count(*) AS n FROM transactions WHERE commitment = 'confirmed'"),
      events: count("SELECT count(*) AS n FROM events"),
      dirty: count("SELECT count(*) AS n FROM dirty"),
    };
  }

  /** The newest slot of a transaction in `view`, and how many it holds and their events. */
  extent(view: View): { slot: bigint | null; transactions: number; events: number } {
    const row = this.#all(
      `SELECT max(slot) AS slot, count(*) AS n,
         (SELECT count(*) FROM events e JOIN transactions t ON t.signature = e.signature
          WHERE ? = 'confirmed' OR t.commitment = 'finalized') AS e
       FROM transactions WHERE ? = 'confirmed' OR commitment = 'finalized'`,
      view,
      view,
    )[0];
    return {
      slot: row === undefined ? null : nullableInteger(row, "slot"),
      transactions: row === undefined ? 0 : Number(integer(row, "n")),
      events: row === undefined ? 0 : Number(integer(row, "e")),
    };
  }

  /**
   * Everything but `meta`, every table in its key's order: two stores that hold the same
   * state dump the same.
   */
  dump(): Record<string, unknown[]> {
    return {
      transactions: this.#all("SELECT * FROM transactions ORDER BY signature"),
      events: this.#all("SELECT * FROM events ORDER BY signature, position"),
      dirty: this.#all("SELECT * FROM dirty ORDER BY account"),
      accounts: this.#all("SELECT * FROM accounts ORDER BY view, address"),
      records: this.#all("SELECT * FROM records ORDER BY view, account, kind, seq"),
      globals: this.#all("SELECT * FROM globals ORDER BY view"),
    };
  }
}

function transactionOf(row: Record<string, SQLOutputValue>): TransactionRow {
  return {
    signature: text(row, "signature"),
    slot: integer(row, "slot"),
    blockTime: nullableInteger(row, "block_time"),
    commitment: text(row, "commitment") as Commitment,
    status: text(row, "status") as TransactionStatus,
    reason: nullableText(row, "reason"),
  };
}

function text(row: Record<string, SQLOutputValue>, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new TypeError(`column ${column} is not text`);
  }
  return value;
}

function nullableText(row: Record<string, SQLOutputValue>, column: string): string | null {
  return row[column] === null ? null : text(row, column);
}

function integer(row: Record<string, SQLOutputValue>, column: string): bigint {
  const value = row[column];
  if (typeof value !== "bigint") {
    throw new TypeError(`column ${column} is not an integer`);
  }
  return value;
}

function nullableInteger(row: Record<string, SQLOutputValue>, column: string): bigint | null {
  return row[column] === null ? null : integer(row, column);
}
