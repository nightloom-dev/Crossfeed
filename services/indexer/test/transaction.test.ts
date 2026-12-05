/**
 * One transaction at the boundary: its shape checked, its events read by the SDK, the owner
 * of an account it created, and an unknown event's header.
 */
import { BALLAST_PROGRAM_ADDRESS as BALLAST, EVENT_AUTHORITY_ADDRESS } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import {
  checkTransaction,
  describe as explain,
  extract,
  unknownHeader,
} from "../src/transaction.js";
import { accountOf, KEY, rawTransaction, SIG } from "./fake.js";
import { event, vector } from "./vectors.js";

const OWNER = KEY(1);
const AUTHORITY = EVENT_AUTHORITY_ADDRESS;

async function created() {
  const account = await accountOf(OWNER, 0);
  return rawTransaction(SIG(1), {
    signer: OWNER,
    account,
    create: 0,
    events: [event("the account is created", { account, seq: 1n })],
  });
}

/** `raw` with the value at `path` replaced. */
function patched(raw: Record<string, unknown>, path: readonly string[], value: unknown): unknown {
  const copy = structuredClone(raw);
  let at: Record<string, unknown> = copy;
  for (const key of path.slice(0, -1)) {
    at = at[key] as Record<string, unknown>;
  }
  at[path[path.length - 1] ?? ""] = value;
  return copy;
}

describe("checkTransaction", () => {
  it("passes a getTransaction result, with indexes as numbers or bigints", async () => {
    const raw = await created();
    expect(typeof checkTransaction(raw)).toBe("object");
    const bigints = patched(
      raw,
      ["transaction", "message", "instructions"],
      [{ programIdIndex: 2n, accounts: [0n, 1n], data: "1", stackHeight: null }],
    );
    expect(typeof checkTransaction(bigints)).toBe("object");
  });

  it.each([
    ["not an object", () => "junk", "not an object"],
    ["no message", () => ({ transaction: {}, meta: null }), "no transaction.message"],
    [
      "keys that are not addresses",
      async () => patched(await created(), ["transaction", "message", "accountKeys"], ["nope"]),
      "transaction.message.accountKeys is not a list of addresses",
    ],
    [
      "instructions that are not a list",
      async () => patched(await created(), ["transaction", "message", "instructions"], {}),
      "transaction.message.instructions is not a list",
    ],
    [
      "an instruction with a negative index",
      async () =>
        patched(
          await created(),
          ["transaction", "message", "instructions"],
          [{ programIdIndex: -1, accounts: [], data: "" }],
        ),
      "transaction.message.instructions[0] is not an instruction",
    ],
    [
      "meta without err",
      async () => patched(await created(), ["meta"], { innerInstructions: [] }),
      "meta has no err",
    ],
    [
      "inner instructions that are not a list",
      async () => patched(await created(), ["meta", "innerInstructions"], 7),
      "meta.innerInstructions is not a list",
    ],
    [
      "an inner group without an index",
      async () => patched(await created(), ["meta", "innerInstructions"], [{ instructions: [] }]),
      "meta.innerInstructions[0].index is not an index",
    ],
    [
      "an inner instruction whose data is a number",
      async () =>
        patched(
          await created(),
          ["meta", "innerInstructions"],
          [
            {
              index: 0,
              instructions: [{ programIdIndex: 2, accounts: [3], data: 5, stackHeight: 2 }],
            },
          ],
        ),
      "meta.innerInstructions[0][0] is not an instruction",
    ],
    [
      "loaded addresses that are not addresses",
      async () =>
        patched(await created(), ["meta", "loadedAddresses"], { writable: [1], readonly: [] }),
      "meta.loadedAddresses is not two lists of addresses",
    ],
  ])("refuses %s", async (_, raw, reason) => {
    expect(checkTransaction(await raw())).toBe(reason);
  });
});

describe("extract", () => {
  it("reads the events, in order, with the owner of the account created", async () => {
    const account = await accountOf(OWNER, 0);
    const raw = rawTransaction(SIG(1), {
      signer: OWNER,
      account,
      create: 0,
      events: [
        event("the account is created", { account, seq: 1n }),
        event("Kamino is opened", { account, seq: 2n }),
      ],
    });
    const extracted = await extract(raw, BALLAST, AUTHORITY);
    expect(extracted.status).toBe("events");
    if (extracted.status !== "events") {
      return;
    }
    expect(extracted.events.map((one) => [one.position, one.name, one.seq, one.owner])).toEqual([
      [0, "SettingsChanged", 1n, OWNER],
      [1, "VenueOpened", 2n, null],
    ]);
    expect(JSON.parse(extracted.events[0]?.body ?? "{}")).toMatchObject({
      account,
      seq: "1",
      change: "created",
    });
  });

  it("names no owner when the event's account is not the instruction's", async () => {
    const account = await accountOf(OWNER, 0);
    const other = await accountOf(OWNER, 1);
    const raw = rawTransaction(SIG(1), {
      signer: OWNER,
      account: other,
      create: 1,
      events: [event("the account is created", { account, seq: 1n })],
    });
    const extracted = await extract(raw, BALLAST, AUTHORITY);
    expect(extracted.status === "events" && extracted.events[0]?.owner).toBeNull();
  });

  it("reads nothing a program other than the one indexed emitted", async () => {
    const account = await accountOf(OWNER, 0);
    const raw = rawTransaction(SIG(1), {
      signer: OWNER,
      account,
      events: [event("Kamino is opened", { account, seq: 2n })],
    });
    expect(await extract(raw, KEY(9), AUTHORITY)).toEqual({ status: "quiet" });
    expect(await extract(raw, BALLAST, KEY(9))).toEqual({ status: "quiet" });
  });

  it("calls a transaction failed by its meta, whatever it lists", async () => {
    const account = await accountOf(OWNER, 0);
    const raw = rawTransaction(SIG(1), { signer: OWNER, account, failed: true });
    expect(await extract(raw, BALLAST, AUTHORITY)).toEqual({ status: "failed" });
  });

  it("quarantines a transaction without meta, or with an event the SDK refuses", async () => {
    const account = await accountOf(OWNER, 0);
    const raw = rawTransaction(SIG(1), { signer: OWNER, account });
    expect(await extract({ ...raw, meta: null }, BALLAST, AUTHORITY)).toEqual({
      status: "quarantined",
      reason: "malformed transaction: no meta",
    });
    for (const one of ["FundsMoved version 1 one byte short", "SettingsChanged version 0"]) {
      const broken = rawTransaction(SIG(1), { signer: OWNER, account, events: [vector(one)] });
      const extracted = await extract(broken, BALLAST, AUTHORITY);
      expect(extracted.status).toBe("quarantined");
    }
  });
});

describe("unknownHeader", () => {
  it("reads the account and seq where every type has them", async () => {
    const account = await accountOf(OWNER, 0);
    const data = event("Kamino is opened", { account, seq: 2n ** 64n - 1n });
    // The event without the 8-byte tag of the event CPI.
    expect(unknownHeader(data.subarray(8))).toEqual({ account, seq: 2n ** 64n - 1n });
  });

  it("reads nothing from an event shorter than the header", () => {
    expect(unknownHeader(vector("an event type defined later,").subarray(8))).toBeNull();
  });
});

describe("describe", () => {
  it("names the causes, a few deep", () => {
    const error = new Error("a", { cause: new Error("b", { cause: new Error("c") }) });
    expect(explain(error)).toBe("a: b: c");
    expect(explain("plain")).toBe("plain");
  });
});
