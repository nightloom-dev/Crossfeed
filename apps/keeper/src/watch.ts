/**
 * The watch (README.md, "Watch"): the deployments of Ballast's program, of the programs it calls
 * and of Lighthouse, which it lets run beside `finish_withdrawal`, and every transaction of the
 * upgrade multisig (ADR 0014), and how many arenas Phoenix's groups of accounts span. It changes nothing and decides nothing: it tells. What each
 * alert asks of the operator is in README.md, "Alerts", and in docs/ops/incident-response.md.
 *
 * A deployment is read from the program's data account, which names the slot of the last one
 * and who may make the next: state, compared with what the keeper read before. The multisig is
 * read by the transactions that named it, which every proposal, approval, cancellation and
 * execution of Squads does: events, from the newest the keeper saw on. Neither is remembered
 * across a restart: what changed while no keeper ran is seen by Prometheus, which keeps the
 * series (README.md, "Watch").
 */
import {
  KAMINO_FARMS_PROGRAM_ADDRESS,
  KLEND_PROGRAM_ADDRESS,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_EMBER_ADDRESS,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_HAWKEYE_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@ballast/sdk";
import { type Address, address, getAddressDecoder, type Signature } from "@solana/kit";
import type { Chain } from "./chain.js";
import type { Config } from "./config.js";
import type { Fields, Log } from "./log.js";
import type { AlertKind, KeeperMetrics } from "./metrics.js";
import { describe } from "./probe.js";

/** The loader whose programs the watch reads: their data says who may upgrade them. */
export const UPGRADEABLE_LOADER_ADDRESS = address("BPFLoaderUpgradeab1e11111111111111111111111");

/**
 * The programs Ballast's program calls (ADR 0006), watched beside it by default. Their
 * upgrades are what break its CPIs (threat model T-39).
 */
export const CALLED_PROGRAMS: Readonly<Record<string, Address>> = {
  klend: KLEND_PROGRAM_ADDRESS,
  kaminoFarms: KAMINO_FARMS_PROGRAM_ADDRESS,
  phoenixEternal: PHOENIX_ETERNAL_ADDRESS,
  phoenixHawkeye: PHOENIX_HAWKEYE_ADDRESS,
  phoenixEmber: PHOENIX_EMBER_ADDRESS,
  splToken: TOKEN_PROGRAM_ADDRESS,
};

/**
 * Lighthouse, whose assertions Phantom and Solflare add to what they sign: the program's
 * `LIGHTHOUSE_ID` (`programs/ballast/src/guard.rs`).
 */
export const LIGHTHOUSE_PROGRAM_ADDRESS = address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");

/**
 * The programs wallets add to what they sign that Ballast's program lets run beside one of
 * its instructions, watched beside it by default: Lighthouse, beside `finish_withdrawal`
 * (ADR 0009, refinement of 2026-12-05). Nobody can upgrade it now: a change would mean that
 * what runs beside the finish is no longer the code that was let in (threat model T-86).
 */
export const WALLET_PROGRAMS: Readonly<Record<string, Address>> = {
  lighthouse: LIGHTHOUSE_PROGRAM_ADDRESS,
};

/** Every program the watch reads beside Ballast's, whatever the configuration adds. */
export const WATCHED_PROGRAMS: Readonly<Record<string, Address>> = {
  ...CALLED_PROGRAMS,
  ...WALLET_PROGRAMS,
};

/**
 * Phoenix's groups of accounts that can grow, by the header each starts with. Ballast's program
 * passes each group as its header alone (`programs/ballast/src/venues/phoenix/address.rs`):
 * once Phoenix adds an arena, every call that names the group fails until a version of the
 * program that passes the new arena is deployed.
 */
export const PHOENIX_GROUPS: Readonly<Record<string, Address>> = {
  globalTraderIndex: PHOENIX_GLOBAL_TRADER_INDEX,
  activeTraderBuffer: PHOENIX_ACTIVE_TRADER_BUFFER,
};

/** Where a group's header holds its count of arenas: after 48 bytes, the superblock's size. */
export const ARENAS_OFFSET = 52;
/** The head of a group's header the watch reads: up to its count of arenas. */
const GROUP_HEAD = ARENAS_OFFSET + 2;

/** A program's last deployment, as its data account says. */
export interface Deployment {
  readonly slot: bigint;
  /** Who may upgrade it: `null` once nobody may. */
  readonly authority: Address | null;
}

/** The loader's tags: a program's account, and its data's. */
const PROGRAM_TAG = 2;
const PROGRAM_DATA_TAG = 3;
/** A program's account: its tag, then the address of its data. */
const PROGRAM_SIZE = 36;
/** The head of a program's data: its tag, the slot, an optional authority; the program after. */
export const PROGRAM_DATA_HEAD = 45;
/** The multisig's transactions read at a time. */
const SIGNATURES = 100;

const addressDecoder = getAddressDecoder();

const tagOf = (data: Uint8Array) =>
  new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);

/** The address of a program's data, from the program's account; `null` if it is not one. */
export function programDataAddress(data: Uint8Array): Address | null {
  if (data.length < PROGRAM_SIZE || tagOf(data) !== PROGRAM_TAG) {
    return null;
  }
  return addressDecoder.decode(data.subarray(4, PROGRAM_SIZE));
}

/** A program's deployment, from the head of its data; `null` if that is not one. */
export function decodeDeployment(data: Uint8Array): Deployment | null {
  if (data.length < PROGRAM_DATA_HEAD || tagOf(data) !== PROGRAM_DATA_TAG) {
    return null;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const slot = view.getBigUint64(4, true);
  switch (data[12]) {
    case 0:
      return { slot, authority: null };
    case 1:
      return { slot, authority: addressDecoder.decode(data.subarray(13, PROGRAM_DATA_HEAD)) };
    default:
      return null;
  }
}

export interface WatchOptions {
  readonly chain: Chain;
  readonly config: Config;
  readonly metrics: KeeperMetrics;
  readonly log: Log;
  readonly now: () => number;
}

/** What the watch knows of a program. */
type Known =
  /** Its account was not found yet: looked for again at every read. */
  | { readonly kind: "missing" }
  /** On another loader, or not a program: nothing says when it changes. */
  | { readonly kind: "unwatchable" }
  /** Its data account, and the deployment read there last; `undefined` before the first. */
  | { readonly kind: "watched"; readonly data: Address; deployment: Deployment | null | undefined };

export class Watch {
  readonly #programs: ReadonlyArray<readonly [string, Address]>;
  readonly #known = new Map<string, Known>();
  /** The newest of the multisig's transactions seen: `undefined` until read, `null` for none. */
  #newest: Signature | null | undefined;
  /** Each Phoenix group's count of arenas read last: `null` while its header is unreadable. */
  readonly #arenas = new Map<string, number | null>();
  #at = 0;

  constructor(private readonly options: WatchOptions) {
    const { config } = options;
    this.#programs = Object.entries({
      ballast: config.programAddress,
      ...WATCHED_PROGRAMS,
      ...config.watch.programs,
    });
  }

  /** Reads what is due. Throws nothing: a failure is logged, and the read is tried again soon. */
  async tick(): Promise<void> {
    const { config, log } = this.options;
    const now = this.options.now();
    if (now < this.#at) {
      return;
    }
    try {
      await this.programs();
      await this.multisig();
      await this.arenas();
      this.#at = now + config.watch.every;
    } catch (error) {
      this.#at = now + config.intervals.due;
      log.warn("the watch did not read the chain", { error: describe(error) });
    }
  }

  private async programs(): Promise<void> {
    const { chain, log } = this.options;
    const unread = this.#programs.filter(
      ([name]) => (this.#known.get(name)?.kind ?? "missing") === "missing",
    );
    if (unread.length > 0) {
      const accounts = await chain.read(unread.map(([, at]) => at));
      unread.forEach(([name, at], i) => {
        const account = accounts[i] ?? null;
        if (account === null) {
          if (!this.#known.has(name)) {
            log.warn("a watched program does not exist yet: the watch looks again each time", {
              program: name,
              address: at,
            });
          }
          this.#known.set(name, { kind: "missing" });
          return;
        }
        const data =
          account.owner === UPGRADEABLE_LOADER_ADDRESS ? programDataAddress(account.data) : null;
        if (data === null) {
          log.warn("a watched program is not on the upgradeable loader: it is not watched", {
            program: name,
            address: at,
            owner: account.owner,
          });
          this.#known.set(name, { kind: "unwatchable" });
          return;
        }
        this.#known.set(name, { kind: "watched", data, deployment: undefined });
      });
    }
    const watched = this.#programs.flatMap(([name, at]) => {
      const known = this.#known.get(name);
      return known?.kind === "watched" ? [{ name, at, known }] : [];
    });
    if (watched.length === 0) {
      return;
    }
    const heads = await chain.heads(
      watched.map(({ known }) => known.data),
      PROGRAM_DATA_HEAD,
    );
    watched.forEach(({ name, at, known }, i) => {
      const head = heads[i] ?? null;
      const deployment = head === null ? null : decodeDeployment(head.data);
      if (head !== null && deployment === null) {
        log.warn("a watched program's data was not decoded", { program: name, address: at });
        return;
      }
      const before = known.deployment;
      known.deployment = deployment;
      this.export(name, before, deployment);
      if (before === undefined) {
        log.info("the watch reads a program", { program: name, address: at, ...shown(deployment) });
      } else if (!same(before, deployment)) {
        this.alert("programChanged", "a watched program was deployed again or changed hands", {
          program: name,
          address: at,
          ...shown(deployment),
          ...shown(before, "Before"),
        });
      }
    });
  }

  private async multisig(): Promise<void> {
    const { chain, config, log, metrics } = this.options;
    const multisig = config.watch.multisig;
    if (multisig === null) {
      return;
    }
    if (this.#newest === undefined) {
      // What happened before the keeper started is history, not news.
      const [latest] = await chain.signatures(multisig, 1);
      this.#newest = latest?.signature ?? null;
      metrics.multisigLatestSlot.set(Number(latest?.slot ?? 0n));
      log.info("the watch reads the upgrade multisig", {
        multisig,
        latest: this.#newest ?? "none",
      });
      return;
    }
    const found = await chain.signatures(multisig, SIGNATURES, this.#newest ?? undefined);
    const [newest] = found;
    if (newest === undefined) {
      return;
    }
    this.#newest = newest.signature;
    metrics.multisigLatestSlot.set(Number(newest.slot));
    for (const transaction of [...found].reverse()) {
      metrics.multisigTransactions.inc();
      this.alert("multisig", "the upgrade multisig took part in a transaction", {
        multisig,
        signature: transaction.signature,
        slot: transaction.slot,
        failed: transaction.failed,
      });
    }
    if (found.length === SIGNATURES) {
      log.warn(
        "the multisig had more transactions than the watch reads at once: some are not told",
        {
          multisig,
          told: SIGNATURES,
        },
      );
    }
  }

  private async arenas(): Promise<void> {
    const { chain, log, metrics } = this.options;
    const groups = Object.entries(PHOENIX_GROUPS);
    const heads = await chain.heads(
      groups.map(([, at]) => at),
      GROUP_HEAD,
    );
    groups.forEach(([group, at], i) => {
      const head = heads[i] ?? null;
      const before = this.#arenas.get(group);
      if (
        head === null ||
        head.owner !== PHOENIX_ETERNAL_ADDRESS ||
        head.data.length < GROUP_HEAD
      ) {
        if (before !== null) {
          log.warn(
            "a Phoenix group's header is missing or not Phoenix's: its arenas are not read",
            {
              group,
              address: at,
            },
          );
        }
        this.#arenas.set(group, null);
        return;
      }
      const arenas = new DataView(head.data.buffer, head.data.byteOffset).getUint16(
        ARENAS_OFFSET,
        true,
      );
      this.#arenas.set(group, arenas);
      metrics.phoenixArenas.set(arenas, { group });
      if (arenas !== 1 && arenas !== before) {
        this.alert(
          "phoenixArenas",
          "a Phoenix group spans more arenas than Ballast's program passes",
          {
            group,
            address: at,
            arenas,
            arenasBefore: before ?? "unread",
          },
        );
      }
    });
  }

  /**
   * The deployment as metrics: state, which Prometheus compares across the keeper's restarts
   * (`prometheus/rules.yml`), where the alerts only tell what one run of it saw change.
   */
  private export(
    name: string,
    before: Deployment | null | undefined,
    now: Deployment | null,
  ): void {
    const { metrics } = this.options;
    metrics.deployedSlot.set(now === null ? 0 : Number(now.slot), { program: name });
    const was = before === undefined || before === null ? undefined : (before.authority ?? "none");
    const is = now === null ? undefined : (now.authority ?? "none");
    if (was !== undefined && was !== is) {
      metrics.programAuthority.delete({ program: name, authority: was });
    }
    if (is !== undefined) {
      metrics.programAuthority.set(1, { program: name, authority: is });
    }
  }

  /** Each change is its own alert: none is held back, since none repeats. */
  private alert(kind: AlertKind, message: string, fields: Fields): void {
    this.options.metrics.alerts.inc({ kind });
    this.options.log.alert(message, { kind, ...fields });
  }
}

function same(a: Deployment | null, b: Deployment | null): boolean {
  return a === null || b === null ? a === b : a.slot === b.slot && a.authority === b.authority;
}

/** A deployment as log fields, named with `suffix`. */
function shown(deployment: Deployment | null, suffix = ""): Fields {
  return deployment === null
    ? { [`deployedSlot${suffix}`]: "none", [`authority${suffix}`]: "none" }
    : {
        [`deployedSlot${suffix}`]: deployment.slot,
        [`authority${suffix}`]: deployment.authority ?? "none",
      };
}
