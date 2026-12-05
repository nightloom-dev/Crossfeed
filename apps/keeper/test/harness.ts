/**
 * A keeper wired to a {@link FakeChain} as it is wired to providers in production: the same
 * pool, chain, executor and keeper, a key that signs for real, and a clock the test moves.
 */
import {
  associatedTokenAddress,
  BALLAST_PROGRAM_ADDRESS,
  decodeKaminoReserve,
  JLP_MARKET_ADDRESS,
  JLP_MINT,
  JLP_RESERVE_ADDRESS,
  KLEND_PROGRAM_ADDRESS,
  SYSTEM_PROGRAM_ADDRESS,
  USDC_MINT,
  USDC_RESERVE_ADDRESS,
} from "@ballast/sdk";
import {
  type Address,
  createKeyPairFromPrivateKeyBytes,
  getAddressEncoder,
  getAddressFromPublicKey,
} from "@solana/kit";
import { Chain } from "../src/chain.js";
import { type Config, parseConfig } from "../src/config.js";
import { Executor, type Signer, signerFromBytes } from "../src/executor.js";
import { Keeper } from "../src/keeper.js";
import { jsonLog } from "../src/log.js";
import { type KeeperMetrics, keeperMetrics } from "../src/metrics.js";
import { type Provider, RpcPool } from "../src/rpc.js";
import { sharedAddresses } from "../src/table.js";
import { FakeChain, KEY, OBLIGATION, ORDERBOOK, obligationBytes, reserveBytes } from "./fake.js";

/** Milliseconds a slot takes on the fake chain. */
export const SLOT_MS = 400;

/** A clock the test moves: sleepers wake in time order as it passes them. */
export class Clock {
  #sleepers: Array<{ at: number; wake: () => void }> = [];
  /** The executors whose transactions sleep on this clock. */
  readonly executors: Executor[] = [];

  constructor(
    public now: number,
    private readonly onMove: (from: number, to: number) => void = () => undefined,
  ) {}

  readonly sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const sleeper = { at: this.now + ms, wake: resolve };
      this.#sleepers.push(sleeper);
      signal?.addEventListener("abort", () => {
        this.#sleepers = this.#sleepers.filter((other) => other !== sleeper);
        resolve();
      });
    });

  /** Moves the clock on by `ms`, waking each sleeper on its way and letting it run. */
  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      await quiesce(this);
      this.#sleepers.sort((a, b) => a.at - b.at);
      const next = this.#sleepers[0];
      if (next === undefined || next.at > until) {
        break;
      }
      this.#sleepers.shift();
      this.move(Math.max(this.now, next.at));
      next.wake();
    }
    this.move(until);
    await quiesce(this);
  }

  /** How many wait to wake. */
  get sleeping(): number {
    return this.#sleepers.length;
  }

  private move(to: number): void {
    const from = this.now;
    this.now = to;
    this.onMove(from, to);
  }
}

/** Lets every continuation that waits on nothing but promises run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Resolves once every transaction the clock's executors hold waits on it, or none is left:
 * signing and checking signatures take turns of the event loop that promises do not see.
 */
export async function quiesce(clock: Clock): Promise<void> {
  const busy = () =>
    clock.executors.reduce((sum, executor) => sum + executor.inFlight, 0) > clock.sleeping;
  for (let turn = 0; turn < 2_000; turn += 1) {
    await settle();
    if (!busy()) {
      await settle();
      if (!busy()) {
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("the executors kept working without the clock");
}

/** A key from its 32-byte seed, in the 64 bytes `solana-keygen` writes. */
export async function keypairFile(seed: number): Promise<Uint8Array> {
  const secret = new Uint8Array(32).fill(seed);
  const pair = await createKeyPairFromPrivateKeyBytes(secret);
  const address = await getAddressFromPublicKey(pair.publicKey);
  return Uint8Array.from([...secret, ...getAddressEncoder().encode(address)]);
}

/** A signer from a seed, as the keeper makes it from its keypair file. */
export async function testSigner(seed: number): Promise<Signer> {
  return signerFromBytes(await keypairFile(seed));
}

/** The shared lookup table of the tests' accounts. */
export const TABLE = KEY(250);

/** The addresses the tests' table holds: what `keeper table` would put in it. */
export async function testTableAddresses(): Promise<Address[]> {
  return sharedAddresses({
    market: JLP_MARKET_ADDRESS,
    reserves: [
      // The reserves as the fake chain holds them.
      {
        address: JLP_RESERVE_ADDRESS,
        reserve: decodeKaminoReserve(reserveBytes(JLP_MINT, KEY(31))),
      },
      {
        address: USDC_RESERVE_ADDRESS,
        reserve: decodeKaminoReserve(reserveBytes(USDC_MINT, KEY(32))),
      },
    ],
    markets: [ORDERBOOK],
  });
}

/** The canary's account in the tests, and its owner. */
export const CANARY = KEY(120);
export const CANARY_OWNER = KEY(121);

/** How the tests shape the canary; each default is what the runbook asks of it. */
export interface CanaryShape {
  /** What each of its token accounts holds, JLP's and USDC's. */
  readonly idle?: bigint;
  /** The JLP reserve's receipts its obligation holds. */
  readonly deposited?: bigint;
  /** What it owes the USDC reserve, in base units. */
  readonly owed?: bigint;
  /** Whether its owner has an associated USDC account. */
  readonly ownerUsdc?: boolean;
}

/**
 * Puts the canary on `chain` as docs/ops/canary.md shapes it: both venues open, collateral and
 * a debt on Kamino, idle JLP and USDC, and its owner's USDC account.
 */
export async function putCanary(chain: FakeChain, shape: CanaryShape = {}): Promise<void> {
  const idle = shape.idle ?? 5_000_000n;
  await chain.account(CANARY, { owner: CANARY_OWNER });
  chain.token(await associatedTokenAddress(CANARY, JLP_MINT), CANARY, JLP_MINT, idle);
  chain.token(chain.associated(CANARY).usdc, CANARY, USDC_MINT, idle);
  chain.stored.set(OBLIGATION, {
    owner: KLEND_PROGRAM_ADDRESS,
    data: obligationBytes({
      deposits: [{ reserve: JLP_RESERVE_ADDRESS, amount: shape.deposited ?? 2_000_000_000n }],
      borrows: [{ reserve: USDC_RESERVE_ADDRESS, amountSf: (shape.owed ?? 50_000_000n) << 60n }],
    }),
    lamports: 1n,
  });
  if (shape.ownerUsdc !== false) {
    const ownerUsdc = await associatedTokenAddress(CANARY_OWNER, USDC_MINT);
    chain.token(ownerUsdc, CANARY_OWNER, USDC_MINT);
  }
}

/** A log line, parsed. */
export interface LogLine {
  readonly level: string;
  readonly message: string;
  readonly kind?: string;
  readonly [field: string]: unknown;
}

export interface Harness {
  readonly chain: FakeChain;
  readonly clock: Clock;
  readonly signer: Signer;
  readonly keeper: Keeper;
  readonly executor: Executor;
  readonly metrics: KeeperMetrics;
  readonly config: Config;
  /** Every log line, parsed. */
  readonly logs: LogLine[];
  /** One tick, then every transaction it sent settled, as far as the clock allows. */
  tick(): Promise<void>;
  /** The alerts logged, by kind. */
  alerts(): string[];
}

export interface HarnessOptions {
  /** The chain; a new one with the venues and the table unless given. */
  readonly chain?: FakeChain;
  /** The configuration's keys, over the tests' defaults. */
  readonly config?: Record<string, unknown>;
  /** The providers' RPCs; the chain's own unless given. */
  readonly providers?: (chain: FakeChain) => Provider[];
  /** The key's seed. */
  readonly seed?: number;
  /** The lamports the key holds. */
  readonly lamports?: bigint;
  readonly clock?: Clock;
}

/** The chain's start: Unix seconds the fake chain starts its clock at. */
export async function testChain(): Promise<FakeChain> {
  const chain = new FakeChain();
  chain.venues(TABLE, await testTableAddresses());
  return chain;
}

export async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const chain = options.chain ?? (await testChain());
  const start = Number(chain.time) * 1_000;
  const clock =
    options.clock ??
    new Clock(start, (from, to) => {
      // The chain moves with the clock: a slot every 400 ms, its clock with them.
      const slots = Math.floor((to - start) / SLOT_MS) - Math.floor((from - start) / SLOT_MS);
      if (slots > 0) {
        chain.advance(BigInt(slots));
      }
    });
  const signer = await testSigner(options.seed ?? 7);
  chain.stored.set(signer.address, {
    owner: SYSTEM_PROGRAM_ADDRESS,
    data: new Uint8Array(),
    lamports: options.lamports ?? 1_000_000_000n,
  });
  const config = parseConfig({
    programAddress: BALLAST_PROGRAM_ADDRESS,
    lookupTable: TABLE,
    ...options.config,
  });
  const providers = options.providers?.(chain) ?? [{ name: "rpc1", rpc: chain.rpc() }];
  const metrics = keeperMetrics(providers.map(({ name }) => name));
  const logs: LogLine[] = [];
  const log = jsonLog([], (line) => logs.push(JSON.parse(line) as LogLine));
  const pool = new RpcPool(providers, {
    now: () => clock.now,
    onError: (name) => metrics.rpcErrors.inc({ provider: name }),
  });
  const reader = new Chain(pool, config.programAddress);
  const executor: Executor = new Executor({
    chain: reader,
    signer,
    lookupTables: () => keeper.lookupTables,
    maxPriorityPrice: config.limits.maxPriorityPrice,
    resendEvery: config.intervals.resend,
    sleep: (ms) => clock.sleep(ms),
  });
  clock.executors.push(executor);
  const keeper: Keeper = new Keeper({
    chain: reader,
    executor,
    signer,
    config,
    metrics,
    log,
    now: () => clock.now,
  });
  return {
    chain,
    clock,
    signer,
    keeper,
    executor,
    metrics,
    config,
    logs,
    async tick() {
      await keeper.tick();
      await quiesce(clock);
    },
    alerts: () => logs.filter((line) => line.level === "alert").map((line) => String(line.kind)),
  };
}
