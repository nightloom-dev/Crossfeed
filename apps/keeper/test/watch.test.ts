/**
 * The watch (README.md, "Watch"): what it reads of the programs' deployments, of the upgrade
 * multisig and of Phoenix's arenas, what it tells, and what it does when the chain does not answer.
 */
import { readFileSync } from "node:fs";
import {
  BALLAST_PROGRAM_ADDRESS,
  KAMINO_FARMS_PROGRAM_ADDRESS,
  KLEND_PROGRAM_ADDRESS,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_EMBER_ADDRESS,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_HAWKEYE_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@ballast/sdk";
import { type Address, getAddressEncoder, type Signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { Chain } from "../src/chain.js";
import { parseConfig } from "../src/config.js";
import { jsonLog } from "../src/log.js";
import { keeperMetrics } from "../src/metrics.js";
import { RpcPool } from "../src/rpc.js";
import {
  ARENAS_OFFSET,
  CALLED_PROGRAMS,
  decodeDeployment,
  LIGHTHOUSE_PROGRAM_ADDRESS,
  PHOENIX_GROUPS,
  PROGRAM_DATA_HEAD,
  programDataAddress,
  UPGRADEABLE_LOADER_ADDRESS,
  WALLET_PROGRAMS,
  WATCHED_PROGRAMS,
  Watch,
} from "../src/watch.js";
import { FakeChain, KEY } from "./fake.js";
import type { LogLine } from "./harness.js";

const MULTISIG = KEY(200);
const MEMBER = KEY(201);
const UPGRADER = KEY(202);
/** A program the configuration adds. */
const ORACLE = KEY(203);
/** The repository's root. */
const ROOT = new URL("../../../", import.meta.url);

/** A watch over `chain`, with a clock the test moves. */
function watching(chain: FakeChain, watch: Record<string, unknown> = {}) {
  const config = parseConfig({ watch });
  const metrics = keeperMetrics();
  const logs: LogLine[] = [];
  const log = jsonLog([], (line) => logs.push(JSON.parse(line) as LogLine));
  const clock = { now: 1_800_000_000_000 };
  const pool = new RpcPool([{ name: "rpc1", rpc: chain.rpc() }], { now: () => clock.now });
  const subject = new Watch({
    chain: new Chain(pool, config.programAddress),
    config,
    metrics,
    log,
    now: () => clock.now,
  });
  return {
    watch: subject,
    config,
    metrics,
    logs,
    clock,
    /** Moves the clock on, then lets the watch read what is due. */
    async after(ms: number) {
      clock.now += ms;
      await subject.tick();
    },
    alerts: () => logs.filter((line) => line.level === "alert"),
    said: (message: RegExp) => logs.filter((line) => message.test(line.message)),
  };
}

/** Every program the watch reads by default, deployed, each with its own data account. */
function deployAll(chain: FakeChain, slot = 500n): void {
  [BALLAST_PROGRAM_ADDRESS, ...Object.values(WATCHED_PROGRAMS)].forEach((program, i) => {
    chain.deploy(program, KEY(100 + i), slot, UPGRADER);
  });
}

const signature = (n: number) => `sig${n}` as Signature;

/** Who `/metrics` says may upgrade `program`: the label of each of its series. */
const authorities = (metrics: string, program: string) =>
  [...metrics.matchAll(/^keeper_program_authority\{(.*)\} 1$/gm)]
    .map(([, labels]) => labels ?? "")
    .filter((labels) => labels.includes(`program="${program}"`))
    .map((labels) => /authority="([^"]*)"/.exec(labels)?.[1]);

describe("a program's accounts", () => {
  it("name its data, and its data the last deployment and who may make the next", () => {
    const chain = new FakeChain();
    chain.deploy(ORACLE, KEY(9), 1_234n, UPGRADER);
    const program = chain.stored.get(ORACLE);
    const data = chain.stored.get(KEY(9));
    expect(program?.owner).toBe(UPGRADEABLE_LOADER_ADDRESS);
    expect(programDataAddress(program?.data ?? new Uint8Array())).toBe(KEY(9));
    expect(decodeDeployment(data?.data ?? new Uint8Array())).toEqual({
      slot: 1_234n,
      authority: UPGRADER,
    });
    // Only the head is read, whatever the program's length.
    expect(decodeDeployment(data?.data.subarray(0, PROGRAM_DATA_HEAD) ?? new Uint8Array())).toEqual(
      { slot: 1_234n, authority: UPGRADER },
    );
  });

  it("say when nobody may upgrade it", () => {
    const chain = new FakeChain();
    chain.deploy(ORACLE, KEY(9), 7n, null);
    expect(decodeDeployment(chain.stored.get(KEY(9))?.data ?? new Uint8Array())).toEqual({
      slot: 7n,
      authority: null,
    });
  });

  it("are not taken for what they are not", () => {
    const head = new Uint8Array(PROGRAM_DATA_HEAD);
    const view = new DataView(head.buffer);
    // Too short, the wrong tag, a buffer (tag 1), an option that is neither 0 nor 1.
    expect(programDataAddress(new Uint8Array(35))).toBeNull();
    expect(decodeDeployment(head.subarray(0, PROGRAM_DATA_HEAD - 1))).toBeNull();
    view.setUint32(0, 1, true);
    expect(decodeDeployment(head)).toBeNull();
    expect(programDataAddress(head)).toBeNull();
    view.setUint32(0, 3, true);
    head[12] = 2;
    expect(decodeDeployment(head)).toBeNull();
    const program = new Uint8Array(36);
    new DataView(program.buffer).setUint32(0, 3, true);
    program.set(getAddressEncoder().encode(KEY(9)), 4);
    expect(programDataAddress(program)).toBeNull();
  });
});

describe("the watch, on the programs", () => {
  it("reads Ballast's program, the programs it calls, Lighthouse, and those the configuration adds", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    chain.deploy(ORACLE, KEY(99), 400n, null);
    const w = watching(chain, { programs: { oracle: ORACLE } });
    await w.watch.tick();
    const read = w.said(/the watch reads a program/).map(({ program }) => program);
    expect(read).toEqual([
      "ballast",
      "klend",
      "kaminoFarms",
      "phoenixEternal",
      "phoenixHawkeye",
      "phoenixEmber",
      "splToken",
      "lighthouse",
      "oracle",
    ]);
    expect(w.metrics.deployedSlot.get({ program: "klend" })).toBe(500);
    expect(w.metrics.deployedSlot.get({ program: "oracle" })).toBe(400);
    expect(w.said(/the watch reads a program/).at(-1)).toMatchObject({
      address: ORACLE,
      deployedSlot: "400",
      authority: "none",
    });
    // Reading is not news.
    expect(w.alerts()).toEqual([]);
    expect(Object.values(CALLED_PROGRAMS)).toEqual([
      KLEND_PROGRAM_ADDRESS,
      KAMINO_FARMS_PROGRAM_ADDRESS,
      PHOENIX_ETERNAL_ADDRESS,
      PHOENIX_HAWKEYE_ADDRESS,
      PHOENIX_EMBER_ADDRESS,
      TOKEN_PROGRAM_ADDRESS,
    ]);
    expect(WALLET_PROGRAMS).toEqual({ lighthouse: LIGHTHOUSE_PROGRAM_ADDRESS });
  });

  it("reads Lighthouse at the address Ballast's program lets run beside finish_withdrawal", () => {
    const guard = readFileSync(new URL("programs/ballast/src/guard.rs", ROOT), "utf8");
    const declared = /pub const LIGHTHOUSE_ID: Pubkey = pubkey!\("(\w+)"\);/.exec(guard);
    expect(declared?.[1]).toBe(LIGHTHOUSE_PROGRAM_ADDRESS);
  });

  it("tells of a change to Lighthouse, which nobody may upgrade, as of a venue's program", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    // As on mainnet: deployed at slot 294,179,293, and nobody may upgrade it. The loader left
    // the last authority's address after the empty option, which is not read.
    const data = KEY(150);
    chain.deploy(LIGHTHOUSE_PROGRAM_ADDRESS, data, 294_179_293n, null);
    chain.stored.get(data)?.data.set(getAddressEncoder().encode(MEMBER), 13);
    const w = watching(chain);
    await w.watch.tick();
    expect(w.metrics.deployedSlot.get({ program: "lighthouse" })).toBe(294_179_293);
    expect(authorities(w.metrics.registry.render(), "lighthouse")).toEqual(["none"]);
    expect(w.alerts()).toEqual([]);
    // Were it deployed again, the watch would tell it as any program's deployment.
    chain.deploy(LIGHTHOUSE_PROGRAM_ADDRESS, data, 480_000_000n, UPGRADER);
    await w.after(60_000);
    expect(w.alerts()).toEqual([
      expect.objectContaining({
        kind: "programChanged",
        program: "lighthouse",
        address: LIGHTHOUSE_PROGRAM_ADDRESS,
        deployedSlot: "480000000",
        deployedSlotBefore: "294179293",
        authority: UPGRADER,
        authorityBefore: "none",
      }),
    ]);
    expect(authorities(w.metrics.registry.render(), "lighthouse")).toEqual([UPGRADER]);
  });

  it("tells of a deployment, once, with what was there before", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    const w = watching(chain);
    await w.watch.tick();
    chain.deploy(KLEND_PROGRAM_ADDRESS, KEY(101), 900n, UPGRADER);
    // Not read before the watch is due again.
    await w.after(59_000);
    expect(w.alerts()).toEqual([]);
    await w.after(1_000);
    expect(w.alerts()).toEqual([
      expect.objectContaining({
        message: "a watched program was deployed again or changed hands",
        kind: "programChanged",
        program: "klend",
        address: KLEND_PROGRAM_ADDRESS,
        deployedSlot: "900",
        deployedSlotBefore: "500",
        authority: UPGRADER,
        authorityBefore: UPGRADER,
      }),
    ]);
    expect(w.metrics.alerts.get({ kind: "programChanged" })).toBe(1);
    expect(w.metrics.deployedSlot.get({ program: "klend" })).toBe(900);
    // The same deployment is not news twice.
    await w.after(60_000);
    expect(w.alerts()).toHaveLength(1);
  });

  it("tells when a program changes hands or nobody may upgrade it any more", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    const w = watching(chain);
    await w.watch.tick();
    const holders = () => authorities(w.metrics.registry.render(), "ballast");
    expect(holders()).toEqual([UPGRADER]);
    chain.deploy(BALLAST_PROGRAM_ADDRESS, KEY(100), 500n, MEMBER);
    await w.after(60_000);
    // One series: the one who may upgrade it now.
    expect(holders()).toEqual([MEMBER]);
    chain.deploy(BALLAST_PROGRAM_ADDRESS, KEY(100), 500n, null);
    await w.after(60_000);
    expect(holders()).toEqual(["none"]);
    expect(
      w
        .alerts()
        .map(({ program, authority, authorityBefore }) => [program, authority, authorityBefore]),
    ).toEqual([
      ["ballast", MEMBER, UPGRADER],
      ["ballast", "none", MEMBER],
    ]);
  });

  it("tells when a program's data is closed", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    const w = watching(chain);
    await w.watch.tick();
    chain.stored.delete(KEY(101));
    await w.after(60_000);
    expect(w.alerts()).toEqual([
      expect.objectContaining({
        program: "klend",
        deployedSlot: "none",
        authority: "none",
        deployedSlotBefore: "500",
      }),
    ]);
    // Prometheus sees it too: no slot, and nobody named as able to upgrade it.
    expect(w.metrics.deployedSlot.get({ program: "klend" })).toBe(0);
    expect(authorities(w.metrics.registry.render(), "klend")).toEqual([]);
  });

  it("looks again for a program that does not exist yet, and reads it once it does", async () => {
    const chain = new FakeChain();
    const w = watching(chain);
    await w.watch.tick();
    // An address with no program yet, as before a deployment: said once, not every read.
    expect(w.said(/does not exist yet/).map(({ program }) => program)).toEqual([
      "ballast",
      ...Object.keys(WATCHED_PROGRAMS),
    ]);
    await w.after(60_000);
    expect(w.said(/does not exist yet/)).toHaveLength(8);
    deployAll(chain, 700n);
    await w.after(60_000);
    expect(w.said(/the watch reads a program/)).toHaveLength(8);
    expect(w.metrics.deployedSlot.get({ program: "ballast" })).toBe(700);
    // Its first deployment is read, not told: the operator deployed it.
    expect(w.alerts()).toEqual([]);
  });

  it("leaves a program it cannot read the deployments of, and says so once", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    // A program on another loader: its account holds the code, and no slot.
    chain.stored.set(ORACLE, {
      owner: KEY(77),
      data: new Uint8Array(36),
      lamports: 1n,
    });
    const w = watching(chain, { programs: { oracle: ORACLE } });
    await w.watch.tick();
    await w.after(60_000);
    expect(w.said(/not on the upgradeable loader/)).toEqual([
      expect.objectContaining({ level: "warn", program: "oracle", owner: KEY(77) }),
    ]);
    expect(w.metrics.deployedSlot.get({ program: "oracle" })).toBeUndefined();
  });

  it("says when a program's data is not what the loader writes", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    const w = watching(chain);
    await w.watch.tick();
    const data = chain.stored.get(KEY(101));
    chain.stored.set(KEY(101), {
      owner: UPGRADEABLE_LOADER_ADDRESS,
      data: (data?.data ?? new Uint8Array()).slice().fill(9, 0, 4),
      lamports: 1n,
    });
    await w.after(60_000);
    expect(w.said(/was not decoded/)).toEqual([
      expect.objectContaining({ level: "warn", program: "klend" }),
    ]);
    // What it read before stands, and is compared with the next read.
    chain.stored.set(KEY(101), data ?? { owner: KEY(0), data: new Uint8Array(), lamports: 0n });
    await w.after(60_000);
    expect(w.alerts()).toEqual([]);
  });

  it("reads every program in one request, and only the head of its data", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    const w = watching(chain);
    await w.watch.tick();
    // The programs' accounts, their data, then Phoenix's groups.
    expect(chain.calls.get("getMultipleAccounts")).toBe(3);
    await w.after(60_000);
    // The programs' accounts are not read again: only their data, and the groups.
    expect(chain.calls.get("getMultipleAccounts")).toBe(5);
  });
});

describe("the watch, on the upgrade multisig", () => {
  it("is off without one", async () => {
    const chain = new FakeChain();
    const w = watching(chain);
    await w.watch.tick();
    expect(chain.calls.get("getSignaturesForAddress")).toBeUndefined();
  });

  it("tells of every transaction after it started, oldest first", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    chain.name(signature(1), [MULTISIG, MEMBER]);
    const w = watching(chain, { multisig: MULTISIG });
    await w.watch.tick();
    // What happened before it started is not news, but its slot is the state Prometheus keeps.
    expect(w.said(/reads the upgrade multisig/)).toEqual([
      expect.objectContaining({ multisig: MULTISIG, latest: "sig1" }),
    ]);
    expect(w.metrics.multisigLatestSlot.get()).toBe(1_000);
    chain.slot = 1_010n;
    chain.name(signature(2), [MULTISIG]);
    chain.slot = 1_011n;
    chain.name(signature(3), [MULTISIG], { InstructionError: [0, { Custom: 6001 }] });
    chain.name(signature(4), [MEMBER]);
    await w.after(60_000);
    expect(w.alerts()).toEqual([
      expect.objectContaining({
        message: "the upgrade multisig took part in a transaction",
        kind: "multisig",
        multisig: MULTISIG,
        signature: "sig2",
        slot: "1010",
        failed: false,
      }),
      expect.objectContaining({ kind: "multisig", signature: "sig3", slot: "1011", failed: true }),
    ]);
    expect(w.metrics.multisigTransactions.get()).toBe(2);
    expect(w.metrics.multisigLatestSlot.get()).toBe(1_011);
    expect(w.metrics.alerts.get({ kind: "multisig" })).toBe(2);
    await w.after(60_000);
    expect(w.alerts()).toHaveLength(2);
  });

  it("tells of the first transaction of a multisig that had none", async () => {
    const chain = new FakeChain();
    const w = watching(chain, { multisig: MULTISIG });
    await w.watch.tick();
    expect(w.said(/reads the upgrade multisig/)[0]).toMatchObject({ latest: "none" });
    expect(w.metrics.multisigLatestSlot.get()).toBe(0);
    chain.name(signature(1), [MULTISIG]);
    await w.after(60_000);
    expect(w.alerts().map(({ signature }) => signature)).toEqual(["sig1"]);
  });

  it("says when more happened than it reads at once", async () => {
    const chain = new FakeChain();
    const w = watching(chain, { multisig: MULTISIG });
    await w.watch.tick();
    for (let i = 1; i <= 105; i += 1) {
      chain.name(signature(i), [MULTISIG]);
    }
    await w.after(60_000);
    // The newest hundred, oldest first; the five before them are not told.
    expect(w.alerts().map(({ signature }) => signature)).toEqual(
      Array.from({ length: 100 }, (_, i) => `sig${i + 6}`),
    );
    expect(w.said(/some are not told/)).toEqual([
      expect.objectContaining({ level: "warn", multisig: MULTISIG, told: 100 }),
    ]);
    // It goes on from the newest.
    chain.name(signature(106), [MULTISIG]);
    await w.after(60_000);
    expect(
      w
        .alerts()
        .map(({ signature }) => signature)
        .at(-1),
    ).toBe("sig106");
    expect(w.alerts()).toHaveLength(101);
  });
});

describe("the watch, on Phoenix's arenas", () => {
  it("tells once when a group spans more arenas than Ballast's program passes", async () => {
    const chain = new FakeChain();
    for (const at of Object.values(PHOENIX_GROUPS)) {
      chain.arenas(at, 1);
    }
    const w = watching(chain);
    await w.watch.tick();
    expect(w.metrics.phoenixArenas.get({ group: "globalTraderIndex" })).toBe(1);
    expect(w.metrics.phoenixArenas.get({ group: "activeTraderBuffer" })).toBe(1);
    expect(w.alerts()).toEqual([]);
    chain.arenas(PHOENIX_GLOBAL_TRADER_INDEX, 2);
    await w.after(60_000);
    await w.after(60_000);
    expect(w.alerts()).toEqual([
      expect.objectContaining({
        kind: "phoenixArenas",
        group: "globalTraderIndex",
        address: PHOENIX_GLOBAL_TRADER_INDEX,
        arenas: 2,
        arenasBefore: 1,
      }),
    ]);
    expect(w.metrics.phoenixArenas.get({ group: "globalTraderIndex" })).toBe(2);
  });

  it("tells of more than one arena at its first read too", async () => {
    const chain = new FakeChain();
    chain.arenas(PHOENIX_GLOBAL_TRADER_INDEX, 1);
    chain.arenas(PHOENIX_ACTIVE_TRADER_BUFFER, 3);
    const w = watching(chain);
    await w.watch.tick();
    expect(w.alerts()).toEqual([
      expect.objectContaining({ group: "activeTraderBuffer", arenas: 3, arenasBefore: "unread" }),
    ]);
  });

  it("says once when a header is missing or not Phoenix's, and tells nothing", async () => {
    const chain = new FakeChain();
    chain.stored.set(PHOENIX_GLOBAL_TRADER_INDEX, {
      owner: KEY(9),
      data: new Uint8Array(ARENAS_OFFSET + 2).fill(2),
      lamports: 1n,
    });
    const w = watching(chain);
    await w.watch.tick();
    await w.after(60_000);
    expect(w.said(/Phoenix group's header/).map(({ group }) => group)).toEqual([
      "globalTraderIndex",
      "activeTraderBuffer",
    ]);
    expect(w.alerts()).toEqual([]);
    expect(w.metrics.phoenixArenas.get({ group: "globalTraderIndex" })).toBeUndefined();
  });
});

describe("the watch, when the chain does not answer", () => {
  it("says so, tries again soon, and loses nothing", async () => {
    const chain = new FakeChain();
    deployAll(chain);
    const w = watching(chain, { multisig: MULTISIG });
    await w.watch.tick();
    chain.failing.add("getMultipleAccounts");
    chain.deploy(KLEND_PROGRAM_ADDRESS, KEY(101), 900n, UPGRADER);
    chain.name(signature(1), [MULTISIG]);
    await w.after(60_000);
    expect(w.said(/did not read the chain/)).toEqual([
      expect.objectContaining({ level: "warn", error: "no RPC provider answered" }),
    ]);
    expect(w.alerts()).toEqual([]);
    chain.failing.clear();
    // Not every tick: after the interval a due account is retried at.
    await w.after(w.config.intervals.due - 1);
    expect(w.alerts()).toEqual([]);
    await w.after(1);
    expect(w.alerts().map((line) => line.kind)).toEqual(["programChanged", "multisig"]);
  });

  it("takes its baseline of the multisig only once it is read", async () => {
    const chain = new FakeChain();
    chain.failing.add("getSignaturesForAddress");
    const w = watching(chain, { multisig: MULTISIG });
    await w.watch.tick();
    chain.name(signature(1), [MULTISIG]);
    chain.failing.clear();
    await w.after(w.config.intervals.due);
    // Read now for the first time: what is there is the baseline, not news.
    expect(w.said(/reads the upgrade multisig/)[0]).toMatchObject({ latest: "sig1" });
    expect(w.alerts()).toEqual([]);
  });
});

describe("the watch's configuration", () => {
  const parsed = (watch: unknown) => parseConfig({ watch }).watch;

  it("has defaults: every minute, the programs Ballast calls, no multisig", () => {
    expect(parseConfig({}).watch).toEqual({ every: 60_000, programs: {}, multisig: null });
  });

  it("takes the interval in seconds, between ten seconds and an hour", () => {
    expect(parsed({ every: 15 }).every).toBe(15_000);
    expect(() => parsed({ every: 5 })).toThrow(/watch.every/);
    expect(() => parsed({ every: 3_601 })).toThrow(/watch.every/);
  });

  it("takes programs by name", () => {
    expect(parsed({ programs: { oracle: ORACLE, scope2: KEY(9) } }).programs).toEqual({
      oracle: ORACLE,
      scope2: KEY(9),
    });
  });

  it("refuses a name it cannot label a metric with, or one it reads already", () => {
    for (const name of ["", "2fast", "with-dash", "with space", "x".repeat(33)]) {
      expect(() => parsed({ programs: { [name]: ORACLE } })).toThrow(/watch.programs/);
    }
    for (const name of ["ballast", "klend", "splToken", "lighthouse"]) {
      expect(() => parsed({ programs: { [name]: ORACLE } })).toThrow(/reads it already/);
    }
  });

  it("refuses a program it reads already, under another name", () => {
    expect(() => parsed({ programs: { kamino: KLEND_PROGRAM_ADDRESS } })).toThrow(
      /watch.programs.kamino: the watch reads KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD already/,
    );
    expect(() => parsed({ programs: { ours: BALLAST_PROGRAM_ADDRESS } })).toThrow(/already/);
    expect(() => parsed({ programs: { asserts: LIGHTHOUSE_PROGRAM_ADDRESS } })).toThrow(/already/);
    expect(() => parsed({ programs: { a: ORACLE, b: ORACLE } })).toThrow(/watch.programs.b/);
    // Another program address of Ballast's, as a test cluster's, is read under "ballast".
    expect(() =>
      parseConfig({ programAddress: ORACLE, watch: { programs: { oracle: ORACLE } } }),
    ).toThrow(/already/);
  });

  it("refuses what is not an address, too many programs, or a multisig that is not one", () => {
    expect(() => parsed({ programs: { oracle: "nope" } })).toThrow(/watch.programs.oracle/);
    expect(() => parsed({ programs: [ORACLE] })).toThrow(/watch.programs/);
    const many = Object.fromEntries(
      Array.from({ length: 17 }, (_, i): [string, Address] => [`p${i}`, KEY(i + 1)]),
    );
    expect(() => parsed({ programs: many })).toThrow(/at most 16/);
    expect(parsed({ multisig: MULTISIG }).multisig).toBe(MULTISIG);
    expect(() => parsed({ multisig: "nope" })).toThrow(/watch.multisig/);
    expect(() => parsed({ unknown: 1 })).toThrow(/watch/);
  });
});
