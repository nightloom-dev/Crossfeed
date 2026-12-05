/**
 * A chain the CLI's tests talk to instead of an RPC (ADR 0013, "Consequences"). It holds
 * accounts as bytes, answers the RPC methods the CLI calls, and runs transactions with a model
 * of the program's owner instructions and `finish_withdrawal`; of Phoenix: a trader's
 * collateral and positions, the markets' books and index prices, the withdraw queue, its crank
 * and Hawkeye's views; of klend: an obligation repaid, withdrawn, then closed; of SPL Token and
 * of the associated token program. The model is what the fork showed and the references say.
 *
 * It decodes what the CLI compiles and signs, and checks the fee payer's signature, so what is
 * tested is what would be sent. What it answers is laid out as the venues lay it out, from the
 * reference (`docs/reference/venues.md`) rather than from the CLI's own constants: Hawkeye's
 * return data without its trailing zero bytes, as a simulation records it, and the withdraw
 * queue with its nodes out of order and a free node holding a stale request.
 */
import {
  ACCOUNT_DISCRIMINATOR,
  ACCOUNT_SIZE,
  ALL,
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  associatedTokenAddress,
  BALLAST_PROGRAM_ADDRESS,
  type BallastAccount,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  decodeBallastAccount,
  decodeKaminoReserve,
  findBallastAccountAddress,
  INSTRUCTION_TAG,
  JLP_MARKET_ADDRESS,
  JLP_MINT,
  JLP_RESERVE_ADDRESS,
  KAMINO_FARMS_PROGRAM_ADDRESS,
  type KaminoConfig,
  KLEND_PROGRAM_ADDRESS,
  kaminoFarmUserStateAddress,
  kaminoRedeemable,
  kaminoUserMetadataAddress,
  OBLIGATION_DISCRIMINATOR,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  PHOENIX_USDC_MINT,
  PHOENIX_WITHDRAW_QUEUE,
  type PhoenixConfig,
  phoenixSplinesAddress,
  RESERVE_DISCRIMINATOR,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  USDC_MINT,
  USDC_RESERVE_ADDRESS,
} from "@ballast/sdk";
import {
  type Address,
  type Blockhash,
  createKeyPairFromPrivateKeyBytes,
  decompileTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  isSignerRole,
  type Signature,
  type SignatureBytes,
  verifySignature,
} from "@solana/kit";
import type { SolanaRpc } from "../src/chain.js";
import { type Signer, signerFromBytes } from "../src/signer.js";

/** A test address: 32 bytes of `n`. */
export const KEY = (n: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(n));

/** The reference's layouts and numbers, written out here rather than taken from the CLI. */
const QUEUE = {
  discriminant: [0x7d, 0x3b, 0x5e, 0x6c, 0xab, 0x10, 0x2b, 0xe4],
  length: 213_136,
  nodesAt: 144,
  nodeLength: 104,
} as const;
const MAGIC = {
  margin: [0x3f, 0x25, 0xff, 0x3d, 0x9d, 0x5b, 0x5f, 0x95],
  asset: [0xb9, 0x1d, 0x5e, 0x28, 0xf8, 0xff, 0x58, 0xdb],
  bbo: [0x71, 0x41, 0xa7, 0x1f, 0xa3, 0x1f, 0xca, 0xef],
} as const;
const VIEW = {
  margin: [0xb2, 0x0a, 0x7c, 0xad, 0xec, 0xd2, 0x75, 0x06],
  asset: [0x20, 0x12, 0xaf, 0xfe, 0xa1, 0xed, 0x4d, 0x9b],
  bbo: [0x37, 0x5f, 0x23, 0x2d, 0x53, 0xaf, 0x12, 0x52],
} as const;
/** Eternal's `ConsumeWithdrawQueue`. */
const CRANK = [228, 40, 211, 139, 39, 212, 116, 113] as const;
/** `UncrossCrank`'s discriminator (`phoenix-rise-ix` 0.15), written out here as the fork pins it. */
const UNCROSS = [196, 121, 94, 253, 139, 42, 252, 147] as const;
/** The accounts before the book and its splines in an uncross crank. */
const UNCROSS_ACCOUNTS = [
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_PERP_ASSET_MAP,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_ACTIVE_TRADER_BUFFER,
];
/**
 * Compute units, as the fork measured them: an instruction of the model's, a crossed order a
 * reduction or a crank matches, and the uncross crank itself; and the most a transaction has
 * when it asks for no limit.
 */
const INSTRUCTION_UNITS = 40_000;
const MATCH_UNITS = 12_000;
const CRANK_UNITS = 100_000;
const DEFAULT_LIMIT = 200_000;
/** The accounts every view of Hawkeye's takes first. */
const VIEW_ACCOUNTS = [
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_PERP_ASSET_MAP,
];

/** The program's errors the fake answers with (`docs/reference/errors.md`). */
export const CODE = {
  ZeroAmount: 0xba11_0003,
  MissingSignature: 0xba11_0101,
  WrongAccountOwner: 0xba11_0103,
  NotTheOwner: 0xba11_0106,
  VenueNotOpen: 0xba11_0109,
  WrongTokenAccount: 0xba11_010f,
  KaminoWrongTokenAccount: 0xba11_0408,
  ObligationClosed: 0xba11_040a,
  WrongTraderAccount: 0xba11_0502,
  UnknownMarket: 0xba11_0504,
  PhoenixWrongTokenAccount: 0xba11_0505,
  PhoenixZeroAmount: 0xba11_050c,
  AboveBorrowCap: 0xba11_0600,
  ForeignInstruction: 0xba11_0704,
  WithdrawalPending: 0xba11_0706,
  NoPendingWithdrawal: 0xba11_0707,
  WithdrawalNotPaid: 0xba11_0708,
  PayoutNotFound: 0xba11_0709,
} as const;
/** A venue's own refusal, which the program passes on: not one of Ballast's. */
export const VENUE_ERROR = 6_001;
/** Phoenix's `WithdrawDepositCooldownActive`, written here from the fork's test, not the CLI's constant. */
const DEPOSIT_COOLDOWN = 37_123;
/** SPL Token's errors. */
const TOKEN_ERROR = {
  InsufficientFunds: 1,
  OwnerMismatch: 4,
  NonNativeHasBalance: 11,
  AccountFrozen: 17,
} as const;

/** The lamports an account of `size` bytes needs to be exempt from rent, as the runtime prices them. */
export const rentOf = (size: number): bigint => BigInt(size + 128) * 6_960n;
export const TOKEN_RENT = rentOf(165);
export const ACCOUNT_RENT = rentOf(ACCOUNT_SIZE);
const SIGNATURE_FEE = 5_000n;
const PAYOUT_WINDOW_SLOTS = 150n;
const WAD = 1n << 60n;
const U64 = 0xffff_ffff_ffff_ffffn;
/** A request's state while Phoenix holds it, and the states it has finished with. */
export const ACTIVE = 1;
/** The state of a request Phoenix dropped. */
export const DROPPED = 6;
const TERMINAL = new Set([4, 5, 6, 7]);
/** SPL Token's state of an account frozen by its mint's freeze authority. */
export const FROZEN = 2;

export const TRADER = KEY(201);
export const OBLIGATION = KEY(204);
export const COLLATERAL_FARM = KEY(40);
/** The order books of Phoenix's markets, by asset id. */
export const ORDERBOOKS = [KEY(202), KEY(205), KEY(206)] as const;

/** A market: its book's best prices, how much it takes, and Phoenix's index price. */
export interface Market {
  readonly orderbook: Address;
  readonly splines: Address;
  readonly assetId: number;
  /** The oracle's price in ticks, zero for none. */
  index: bigint;
  /** The slot the index was set in; the current slot when `null`. */
  indexSlot: bigint | null;
  mark: bigint;
  bid: bigint | null;
  ask: bigint | null;
  /** The base lots the book takes at its best price; all an order asks for when `null`. */
  depth: bigint | null;
}

export interface Position {
  baseLots: bigint;
  orders: boolean;
  /** Hawkeye still reports orders that a cancellation took away. */
  staleFlag: boolean;
}

export interface Trader {
  collateral: bigint;
  readonly positions: Map<number, Position>;
}

/** A request in Phoenix's withdraw queue. */
export interface Request {
  readonly trader: Address;
  readonly amount: bigint;
  readonly state: number;
}

interface Stored {
  owner: Address;
  data: Uint8Array;
  lamports: bigint;
}

/** Everything a transaction changes: copied for each one, and kept if it lands. */
export interface World {
  readonly stored: Map<Address, Stored>;
  readonly traders: Map<Address, Trader>;
  /** Phoenix's withdraw queue, head first. */
  queue: Request[];
  /** What Phoenix may pay out now, in quote lots: at once, or by the crank. */
  budget: bigint;
  /**
   * Crossed orders resting on each book, by its address: a reduction on it pays to match every
   * one of them, and an uncross crank matches as many as its limit (T-87).
   */
  readonly crossed: Map<Address, number>;
}

/**
 * How a transaction that runs out of compute fails, as the fork saw it: the runtime's
 * `ComputationalBudgetExceeded`, or `ProgramFailedToComplete` with the runtime's line, or with
 * the logs cut before it.
 */
export type Exhaustion = "budget" | "meter" | "truncated";

interface Decoded {
  readonly payer: Address;
  readonly instructions: ReadonlyArray<{
    readonly programAddress: Address;
    readonly accounts?: ReadonlyArray<{ readonly address: Address; readonly role: number }>;
    readonly data?: ArrayLike<number>;
  }>;
}

interface Outcome {
  readonly names: string[];
  readonly err: unknown;
  readonly logs: string[];
  readonly units: number;
  readonly returnData: Uint8Array | null;
  readonly world: World;
}

/** What one instruction sees. */
interface Context {
  readonly accounts: readonly Address[];
  readonly signers: ReadonlySet<Address>;
  readonly data: Uint8Array;
  readonly payer: Address;
  readonly world: World;
  /** The names of the transaction's instructions, for the autopilot's guard. */
  readonly names: readonly string[];
}

const encoder = getAddressEncoder();
const custom = (code: number) => ({ Custom: code });

export class FakeChain {
  slot = 50_000n;
  height = 40_000n;
  world: World = {
    stored: new Map(),
    traders: new Map(),
    queue: [],
    budget: 10n ** 15n,
    crossed: new Map(),
  };
  /** How a transaction that runs out of compute fails. */
  exhaustion: Exhaustion = "budget";
  /** Eternal refuses the uncross crank, with {@link VENUE_ERROR}. */
  refuseUncross = false;
  readonly markets = new Map<number, Market>();
  /** The queue's fees, in quote lots. */
  immediateFee = 0n;
  enqueueingFee = 50_000n;
  /**
   * Phoenix charges the immediate fee on top of the amount, from the collateral, and refuses an
   * immediate withdrawal the withdrawable cannot cover with it; on the fork it charged none.
   */
  immediateFeeOnTop = false;
  /**
   * The slot before which Phoenix refuses a withdrawal of margin, at once or queued, with its
   * `WithdrawDepositCooldownActive` (37123), which the program passes on: a deposit's cooldown.
   */
  cooldownUntil = 0n;
  /**
   * Interest the debt reserve accrues between its last refresh, which a reading sees, and the
   * refresh a repayment runs, in basis points.
   */
  unseenInterest = 0n;
  /** Margin each base lot of a position holds back from withdrawal, and a market's resting orders. */
  lockPerLot = 1_000n;
  lockForOrders = 10_000n;
  /** Hawkeye keeps reporting orders once they are cancelled. */
  stickyOrders = false;
  /** The version Hawkeye answers in. */
  hawkeyeVersion = 1;
  /** Bytes the withdraw queue holds instead of the model's, for a test of what the CLI refuses. */
  queueBytes: Uint8Array | null = null;
  /** An instruction of the program's that fails inside a venue, with {@link VENUE_ERROR}. */
  broken: string | null = null;
  /** How sent transactions land: at once, or never. */
  landing: "now" | "drop" = "now";
  /** Runs between a transaction's preflight and its landing: the chain moving meanwhile. */
  beforeLanding: (() => void) | null = null;
  readonly statuses = new Map<Signature, { readonly slot: bigint; readonly err: unknown }>();
  /** Every transaction that landed, in order: the names of what it ran. */
  readonly landed: string[][] = [];
  /** The priority price of every transaction that landed. */
  readonly prices: bigint[] = [];
  /** Every simulation: the names of what it ran. */
  readonly simulated: string[][] = [];
  /** RPC calls by method. */
  readonly calls = new Map<string, number>();
  /** Methods that fail, with an error the RPC would throw; `*` for all. */
  readonly failing = new Set<string>();
  /** Fees the recent blocks paid, in micro-lamports per compute unit. */
  fees: number[] = [];

  /** The RPC a provider would be, answering from this chain. */
  rpc(): SolanaRpc {
    const request =
      <A extends unknown[], R>(method: string, answer: (...args: A) => R | Promise<R>) =>
      (...args: A) => ({
        send: async () => {
          this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
          if (this.failing.has(method) || this.failing.has("*")) {
            throw new Error(`${method}: the provider is down`);
          }
          return answer(...args);
        },
      });
    return {
      getSlot: request("getSlot", () => this.slot),
      getMultipleAccounts: request("getMultipleAccounts", (addresses: Address[]) => {
        if (addresses.length > 100) {
          throw new Error("getMultipleAccounts takes 100 addresses at most");
        }
        return {
          context: { slot: this.slot },
          value: addresses.map((at) => this.info(this.world, at)),
        };
      }),
      getTokenAccountsByOwner: request(
        "getTokenAccountsByOwner",
        (owner: Address, filter: { readonly programId?: Address }) => {
          if (filter.programId !== TOKEN_PROGRAM_ADDRESS) {
            throw new Error("the fake answers getTokenAccountsByOwner by SPL Token's id only");
          }
          return {
            context: { slot: this.slot },
            value: [...this.world.stored]
              .filter(([, stored]) => readToken(stored)?.owner === owner)
              .map(([pubkey]) => ({ pubkey, account: this.info(this.world, pubkey) })),
          };
        },
      ),
      getMinimumBalanceForRentExemption: request(
        "getMinimumBalanceForRentExemption",
        (size: bigint) => rentOf(Number(size)),
      ),
      getLatestBlockhash: request("getLatestBlockhash", () => ({
        context: { slot: this.slot },
        value: { blockhash: blockhashAt(this.height), lastValidBlockHeight: this.height + 150n },
      })),
      getRecentPrioritizationFees: request("getRecentPrioritizationFees", () =>
        this.fees.map((fee, i) => ({ slot: BigInt(i), prioritizationFee: BigInt(fee) })),
      ),
      simulateTransaction: request(
        "simulateTransaction",
        (
          wire: string,
          config: { readonly accounts?: { readonly addresses: readonly Address[] } },
        ) => this.simulateWire(wire, config),
      ),
      sendTransaction: request("sendTransaction", (wire: string) => this.sendWire(wire)),
      getSignatureStatuses: request("getSignatureStatuses", (signatures: Signature[]) => ({
        context: { slot: this.slot },
        value: signatures.map((signature) => {
          const landed = this.statuses.get(signature);
          return landed === undefined
            ? null
            : {
                slot: landed.slot,
                confirmations: 1n,
                err: landed.err,
                confirmationStatus: "confirmed",
              };
        }),
      })),
      getBlockHeight: request("getBlockHeight", () => this.height),
    } as unknown as SolanaRpc;
  }

  /** Moves the chain on by `slots`, and its block height with it. */
  advance(slots: bigint): void {
    this.slot += slots;
    this.height += slots;
  }

  /** A market of the asset `assetId`, with a book around the index price. */
  async market(assetId: number, spec: Partial<Omit<Market, "assetId">> = {}): Promise<Market> {
    const orderbook = spec.orderbook ?? ORDERBOOKS[assetId] ?? KEY(210 + assetId);
    const market: Market = {
      orderbook,
      splines: spec.splines ?? (await phoenixSplinesAddress(orderbook)),
      assetId,
      index: 150_000n,
      indexSlot: null,
      mark: 150_000n,
      bid: 149_950n,
      ask: 150_050n,
      depth: null,
      ...spec,
    };
    this.markets.set(assetId, market);
    return market;
  }

  /** The account at `at`, as the chain holds it now. */
  stored(at: Address): Stored | undefined {
    return this.world.stored.get(at);
  }

  /** What the token account at `at` holds, or `null` if there is none. */
  balance(at: Address): bigint | null {
    const stored = this.world.stored.get(at);
    return stored === undefined ? null : (readToken(stored)?.amount ?? null);
  }

  /** The lamports at `at`; zero where there is no account. */
  lamports(at: Address): bigint {
    return this.world.stored.get(at)?.lamports ?? 0n;
  }

  /** The Ballast account at `at`, decoded. */
  account(at: Address): BallastAccount {
    const stored = this.world.stored.get(at);
    if (stored === undefined) {
      throw new Error(`no account at ${at}`);
    }
    return decodeBallastAccount(stored.data);
  }

  /** A token account at `at` of `owner` for `mint`, holding `amount`. */
  token(
    at: Address,
    owner: Address,
    mint: Address,
    amount = 0n,
    extra: {
      readonly state?: number;
      readonly native?: bigint;
      readonly closeAuthority?: Address;
    } = {},
  ): void {
    this.world.stored.set(at, {
      owner: TOKEN_PROGRAM_ADDRESS,
      data: tokenBytes(mint, owner, amount, extra),
      lamports: TOKEN_RENT + (extra.native ?? 0n),
    });
  }

  /** Rests `orders` crossed orders on the book of the market of `assetId`. */
  cross(assetId: number, orders: number): void {
    this.world.crossed.set(this.marketOf(assetId).orderbook, orders);
  }

  /** The crossed orders resting on the book of the market of `assetId`. */
  crossed(assetId: number): number {
    return this.world.crossed.get(this.marketOf(assetId).orderbook) ?? 0;
  }

  private marketOf(assetId: number): Market {
    const market = this.markets.get(assetId);
    if (market === undefined) {
      throw new Error(`no market of asset ${assetId}`);
    }
    return market;
  }

  /** The trader account's model. */
  trader(at: Address = TRADER): Trader {
    const found = this.world.traders.get(at);
    if (found === undefined) {
      throw new Error(`no trader at ${at}`);
    }
    return found;
  }

  /** The position of the trader `TRADER` in `assetId`. */
  position(assetId: number, at: Address = TRADER): Position {
    const positions = this.trader(at).positions;
    const found = positions.get(assetId) ?? { baseLots: 0n, orders: false, staleFlag: false };
    positions.set(assetId, found);
    return found;
  }

  /** What the trader may withdraw now: its collateral less what its positions and orders hold back. */
  withdrawable(trader: Trader): bigint {
    let held = 0n;
    for (const position of trader.positions.values()) {
      held +=
        abs(position.baseLots) * this.lockPerLot + (position.orders ? this.lockForOrders : 0n);
    }
    return trader.collateral > held ? trader.collateral - held : 0n;
  }

  /** The obligation's deposit and debt now, in collateral units and base units owed, rounded up. */
  obligation(at: Address = OBLIGATION): { collateral: bigint; debt: bigint } | null {
    const stored = this.world.stored.get(at);
    if (stored === undefined || stored.data.length === 0) {
      return null;
    }
    const view = viewOf(stored);
    const reserve = this.world.stored.get(USDC_RESERVE_ADDRESS);
    return {
      collateral: view.getBigUint64(DEPOSIT_AT + 32, true),
      debt: reserve === undefined ? 0n : owed(view, decodeKaminoReserve(reserve.data)),
    };
  }

  /** The interest the debt reserve has accrued since the obligation's last refresh, in basis points. */
  accrue(bps: bigint): void {
    const reserve = this.world.stored.get(USDC_RESERVE_ADDRESS);
    if (reserve !== undefined) {
      setU256(viewOf(reserve), RATE_AT, (WAD * (10_000n + bps)) / 10_000n);
    }
  }

  private info(world: World, at: Address) {
    const stored =
      at === PHOENIX_WITHDRAW_QUEUE
        ? {
            owner: PHOENIX_ETERNAL_ADDRESS,
            data: this.queueData(world),
            lamports: rentOf(QUEUE.length),
          }
        : world.stored.get(at);
    if (stored === undefined) {
      return null;
    }
    return {
      data: [getBase64Decoder().decode(stored.data), "base64"],
      owner: stored.owner,
      lamports: stored.lamports,
      executable: false,
      space: BigInt(stored.data.length),
      rentEpoch: 0n,
    };
  }

  /**
   * The withdraw queue's bytes: the fees, then the deque. Its n-th request sits at node 2n + 3,
   * linked forwards, and node 1, outside the deque, holds a stale request of every trader's:
   * the walk must not count it.
   */
  queueData(world: World = this.world): Uint8Array {
    if (this.queueBytes !== null) {
      return this.queueBytes;
    }
    const data = new Uint8Array(QUEUE.length);
    const view = new DataView(data.buffer);
    data.set(QUEUE.discriminant, 0);
    view.setBigUint64(64, this.immediateFee, true);
    view.setBigUint64(72, this.enqueueingFee, true);
    const node = (index: number) => QUEUE.nodesAt + QUEUE.nodeLength * (index - 1);
    const write = (index: number, request: Request, previous: number, next: number) => {
      const at = node(index);
      view.setUint32(at, previous, true);
      view.setUint32(at + 4, next, true);
      data.set(encoder.encode(request.trader), at + 8);
      view.setBigUint64(at + 72, request.amount, true);
      data[at + 98] = request.state;
    };
    const indexOf = (n: number) => 2 * n + 3;
    const { queue } = world;
    queue.forEach((request, n) => {
      write(
        indexOf(n),
        request,
        n === 0 ? 0 : indexOf(n - 1),
        n + 1 < queue.length ? indexOf(n + 1) : 0,
      );
    });
    for (const trader of world.traders.keys()) {
      write(1, { trader, amount: 999n, state: ACTIVE }, 0, 0);
    }
    view.setUint32(120, queue.length === 0 ? 0 : indexOf(0), true);
    view.setUint32(124, queue.length === 0 ? 0 : indexOf(queue.length - 1), true);
    view.setBigUint64(128, BigInt(queue.length), true);
    return data;
  }

  private async simulateWire(
    wire: string,
    config: { readonly accounts?: { readonly addresses: readonly Address[] } },
  ) {
    const bytes = getBase64Encoder().encode(wire) as Uint8Array;
    tooLarge(bytes);
    const outcome = await this.execute(decode(bytes));
    this.simulated.push(outcome.names);
    const ok = outcome.err === null;
    return {
      context: { slot: this.slot },
      value: {
        err: outcome.err,
        logs: outcome.logs,
        unitsConsumed: BigInt(outcome.units),
        accounts:
          ok && config.accounts !== undefined
            ? config.accounts.addresses.map((at) => this.info(outcome.world, at))
            : null,
        returnData:
          outcome.returnData === null
            ? null
            : {
                programId: PHOENIX_HAWKEYE_ADDRESS,
                data: [getBase64Decoder().decode(trimmed(outcome.returnData)), "base64"],
              },
      },
    };
  }

  private async sendWire(wire: string): Promise<Signature> {
    const bytes = getBase64Encoder().encode(wire) as Uint8Array;
    tooLarge(bytes);
    const transaction = getTransactionDecoder().decode(bytes);
    const signature = getSignatureFromTransaction(transaction);
    const decoded = decode(bytes);
    const payerSignature = transaction.signatures[decoded.payer];
    if (
      payerSignature === null ||
      payerSignature === undefined ||
      !(await verifySignature(
        await getPublicKeyFromAddress(decoded.payer),
        payerSignature as SignatureBytes,
        transaction.messageBytes,
      ))
    ) {
      throw new Error("the fee payer's signature does not verify");
    }
    if (this.statuses.has(signature)) {
      throw new Error("This transaction has already been processed");
    }
    // Preflight: a transaction that would fail is not sent.
    const preflight = await this.execute(decoded);
    if (preflight.err !== null) {
      throw new Error(`Transaction simulation failed: ${JSON.stringify(preflight.err)}`);
    }
    if (this.landing === "drop") {
      return signature;
    }
    this.beforeLanding?.();
    const outcome = await this.execute(decoded);
    this.statuses.set(signature, { slot: this.slot, err: outcome.err });
    if (outcome.err === null) {
      this.world = outcome.world;
      this.landed.push(outcome.names);
    }
    const payer = this.world.stored.get(decoded.payer);
    const { units, price } = budgetOf(decoded);
    this.prices.push(price);
    if (payer !== undefined) {
      payer.lamports -= SIGNATURE_FEE + (BigInt(units) * price + 999_999n) / 1_000_000n;
    }
    this.advance(1n);
    return signature;
  }

  /**
   * Runs a transaction on a copy of the world, the associated token program's derivations
   * checked first (which the steps cannot, being synchronous).
   */
  private async execute(transaction: Decoded): Promise<Outcome> {
    const world = cloneWorld(this.world);
    const empty = { names: [], logs: [], units: 0, returnData: null, world };
    // A wallet of no SOL is no account; one of less than the fee cannot pay it.
    const funds = world.stored.get(transaction.payer)?.lamports ?? 0n;
    if (funds === 0n) {
      return { ...empty, err: "AccountNotFound" };
    }
    if (funds < SIGNATURE_FEE) {
      return { ...empty, err: "InsufficientFundsForFee" };
    }
    for (const [i, instruction] of transaction.instructions.entries()) {
      const data = Uint8Array.from(instruction.data ?? []);
      if (nameOf(instruction.programAddress, data) !== "createIdempotent") {
        continue;
      }
      const [, at, owner, mint] = (instruction.accounts ?? []).map((meta) => meta.address);
      if (
        at === undefined ||
        owner === undefined ||
        mint === undefined ||
        at !== (await associatedTokenAddress(owner, mint))
      ) {
        return { ...empty, err: { InstructionError: [i, "InvalidSeeds"] } };
      }
    }
    return this.run(transaction, world);
  }

  private run(transaction: Decoded, world: World): Outcome {
    const names = transaction.instructions.map((instruction) =>
      nameOf(instruction.programAddress, Uint8Array.from(instruction.data ?? [])),
    );
    const logs: string[] = [];
    let returnData: Uint8Array | null = null;
    let units = 0;
    const limit = budgetOf(transaction).units;
    for (const [i, instruction] of transaction.instructions.entries()) {
      const name = names[i] as string;
      const metas = instruction.accounts ?? [];
      const context: Context = {
        accounts: metas.map((meta) => meta.address),
        signers: new Set(
          metas.filter((meta) => isSignerRole(meta.role)).map((meta) => meta.address),
        ),
        data: Uint8Array.from(instruction.data ?? []),
        payer: transaction.payer,
        world,
        names,
      };
      logs.push(`Program ${instruction.programAddress} invoke [1]`);
      units += unitsOf(name, context);
      if (units > limit) {
        return {
          names: names.slice(0, i + 1),
          err: {
            InstructionError: [
              i,
              this.exhaustion === "budget"
                ? "ComputationalBudgetExceeded"
                : "ProgramFailedToComplete",
            ],
          },
          logs: [...logs, ...exhaustedLogs(instruction.programAddress, limit, this.exhaustion)],
          units: limit,
          returnData: null,
          world,
        };
      }
      let failure: unknown = null;
      if (name.startsWith("view")) {
        const answered = this.view(name, context);
        if (answered instanceof Uint8Array) {
          returnData = answered;
        } else {
          failure = answered;
        }
      } else {
        failure = this.step(name, context);
      }
      if (failure !== null) {
        logs.push(`Program ${instruction.programAddress} failed: ${JSON.stringify(failure)}`);
        return {
          names: names.slice(0, i + 1),
          err: { InstructionError: [i, failure] },
          logs,
          units,
          returnData: null,
          world,
        };
      }
      logs.push(`Program ${instruction.programAddress} success`);
    }
    return { names, err: null, logs, units, returnData, world };
  }

  /** One instruction: `null` if it ran, the instruction error otherwise. */
  private step(name: string, c: Context): unknown {
    switch (name) {
      case "computeBudget":
        return null;
      case "createIdempotent":
        return createIdempotent(c);
      case "transferChecked":
        return transferChecked(c);
      case "crank":
        return this.crank(c);
      case "uncross":
        return this.uncross(c);
      default:
        return name.startsWith("unknown") ? "IncorrectProgramId" : this.ballast(name, c);
    }
  }

  /** Hawkeye's views: the return data, laid out as the reference gives it. */
  private view(name: string, c: Context): Uint8Array | unknown {
    if (VIEW_ACCOUNTS.some((at, i) => c.accounts[i] !== at)) {
      return custom(VENUE_ERROR);
    }
    const version = this.hawkeyeVersion;
    if (name === "viewBbo") {
      const market = [...this.markets.values()].find(
        (found) => found.orderbook === c.accounts[5] && found.splines === c.accounts[6],
      );
      if (market === undefined) {
        return custom(VENUE_ERROR);
      }
      const data = new Uint8Array(64);
      const view = new DataView(data.buffer);
      data.set(MAGIC.bbo, 0);
      view.setUint16(8, version, true);
      data[10] = (market.bid === null ? 0 : 1) | (market.ask === null ? 0 : 2);
      view.setBigUint64(16, market.bid ?? 0n, true);
      view.setBigUint64(24, market.ask ?? 0n, true);
      view.setBigUint64(32, market.mark, true);
      view.setBigUint64(40, market.index, true);
      view.setBigUint64(48, this.slot, true);
      view.setBigUint64(56, market.indexSlot ?? this.slot, true);
      return data;
    }
    const trader = c.accounts[5] === undefined ? undefined : c.world.traders.get(c.accounts[5]);
    if (trader === undefined) {
      return custom(VENUE_ERROR);
    }
    const flagged = (position: Position) =>
      position.baseLots !== 0n || position.orders || position.staleFlag;
    if (name === "viewMargin") {
      const data = new Uint8Array(112);
      const view = new DataView(data.buffer);
      data.set(MAGIC.margin, 0);
      view.setUint16(8, version, true);
      view.setUint16(10, [...trader.positions.values()].filter(flagged).length, true);
      view.setBigInt64(16, trader.collateral, true);
      view.setBigInt64(24, trader.collateral, true);
      view.setBigUint64(40, this.withdrawable(trader), true);
      return data;
    }
    const assetId = new DataView(c.data.buffer).getUint32(8, true);
    const position = trader.positions.get(assetId) ?? {
      baseLots: 0n,
      orders: false,
      staleFlag: false,
    };
    const mark = this.markets.get(assetId)?.mark ?? 0n;
    const data = new Uint8Array(128);
    const view = new DataView(data.buffer);
    data.set(MAGIC.asset, 0);
    view.setUint32(8, assetId, true);
    view.setUint16(12, version, true);
    data[14] = flagged(position) ? 1 : 0;
    view.setBigInt64(24, position.baseLots, true);
    view.setBigUint64(40, mark, true);
    view.setBigInt64(56, position.baseLots * mark, true);
    return data;
  }

  /** Eternal's crank: pays the named trader's request into the named token account of the wallet's. */
  private crank(c: Context): unknown {
    if (c.accounts.length !== 12) {
      return custom(VENUE_ERROR);
    }
    const [wallet, destination, traderAt] = [c.accounts[9], c.accounts[10], c.accounts[11]];
    const stored = destination === undefined ? undefined : c.world.stored.get(destination);
    const token = stored === undefined ? null : readToken(stored);
    if (stored === undefined || token === null || token.owner !== wallet) {
      return custom(VENUE_ERROR);
    }
    if (token.mint !== PHOENIX_USDC_MINT) {
      return custom(VENUE_ERROR);
    }
    const request = c.world.queue.find(
      (found) => found.trader === traderAt && !TERMINAL.has(found.state),
    );
    const trader = traderAt === undefined ? undefined : c.world.traders.get(traderAt);
    if (request === undefined || trader === undefined) {
      return null;
    }
    if (request.amount + this.enqueueingFee > c.world.budget) {
      return null;
    }
    // Processed in full or dropped: the collateral must cover the request and the fee.
    if (request.amount + this.enqueueingFee > trader.collateral) {
      c.world.queue = c.world.queue.map((found) =>
        found === request ? { ...request, state: DROPPED } : found,
      );
      return null;
    }
    trader.collateral -= request.amount + this.enqueueingFee;
    c.world.budget -= request.amount;
    writeAmount(stored, token.amount + request.amount);
    c.world.queue = c.world.queue.filter((found) => found !== request);
    return null;
  }

  /** Eternal's uncross crank: matches up to its limit of the crossed orders on the book named. */
  private uncross(c: Context): unknown {
    if (
      this.refuseUncross ||
      c.accounts.length !== 8 ||
      c.data.length !== 16 ||
      UNCROSS_ACCOUNTS.some((at, i) => c.accounts[i] !== at)
    ) {
      return custom(VENUE_ERROR);
    }
    const book = c.accounts[6] as Address;
    const matched = matchedBy(c);
    c.world.crossed.set(book, (c.world.crossed.get(book) ?? 0) - matched);
    return null;
  }

  /** The program's instructions: the owner's, and `finish_withdrawal`. */
  private ballast(name: string, c: Context): unknown {
    const [signer, at] = c.accounts;
    const stored = at === undefined ? undefined : c.world.stored.get(at);
    if (at === undefined || stored === undefined || stored.owner !== BALLAST_PROGRAM_ADDRESS) {
      return custom(CODE.WrongAccountOwner);
    }
    const account = decodeBallastAccount(stored.data);
    if (this.broken === name) {
      return custom(VENUE_ERROR);
    }
    if (name === "finishWithdrawal") {
      return this.finish(c, at, stored, account);
    }
    if (signer === undefined || !c.signers.has(signer)) {
      return custom(CODE.MissingSignature);
    }
    if (signer !== account.owner) {
      return custom(CODE.NotTheOwner);
    }
    switch (name) {
      case "repay":
        return this.repay(c, at, account);
      case "withdrawCollateral":
        return this.withdrawCollateral(c, at, stored, account);
      case "withdrawMargin":
        return this.withdrawMargin(c, at, account);
      case "claimMargin":
        return claimMargin(c, at);
      case "reducePosition":
      case "cancelOrders":
        return this.order(name, c, account);
      case "withdrawTokens":
        return withdrawTokens(c, at, account);
      case "closeTokenAccount":
        return closeTokenAccount(c, at, account);
      case "withdrawLamports":
        return withdrawLamports(c, stored, account);
      default:
        return custom(VENUE_ERROR);
    }
  }

  /** `repay`: klend takes up to the debt, `ALL` being all of it, from the account's token account. */
  private repay(c: Context, at: Address, account: BallastAccount): unknown {
    const kamino = lendingOf(account);
    if (kamino === null) {
      return custom(CODE.VenueNotOpen);
    }
    const obligation = openObligation(c.world, kamino);
    if (obligation === null) {
      return custom(CODE.ObligationClosed);
    }
    const reserve = reserveOf(c.world, kamino.debtReserve);
    // Accounts: the owner, the account, klend's four programs, the twelve of the refresh,
    // then the debt group, whose token account is its fifth.
    const source = tokenOf(c, 22, at, reserve.liquidityMint);
    if (source === null) {
      return custom(CODE.KaminoWrongTokenAccount);
    }
    const amount = u64(c.data, 1);
    const view = viewOf(obligation);
    const debt = refresh(view, {
      cumulativeBorrowRateBsf:
        (reserve.cumulativeBorrowRateBsf * (10_000n + this.unseenInterest)) / 10_000n,
    });
    const pay = amount === ALL || amount > debt ? debt : amount;
    if (pay === 0n) {
      return custom(CODE.ZeroAmount);
    }
    if (source.token.amount < pay) {
      return custom(TOKEN_ERROR.InsufficientFunds);
    }
    writeAmount(source.stored, source.token.amount - pay);
    repayBorrow(view, pay, debt);
    return null;
  }

  /** `withdraw_collateral`: klend redeems the deposit; all of it, with no debt, closes the obligation. */
  private withdrawCollateral(
    c: Context,
    at: Address,
    stored: Stored,
    account: BallastAccount,
  ): unknown {
    const kamino = lendingOf(account);
    if (kamino === null) {
      return custom(CODE.VenueNotOpen);
    }
    const obligation = openObligation(c.world, kamino);
    if (obligation === null) {
      return custom(CODE.ObligationClosed);
    }
    const reserve = reserveOf(c.world, kamino.collateralReserve);
    const destination = tokenOf(c, 23, at, reserve.liquidityMint);
    if (destination === null) {
      return custom(CODE.KaminoWrongTokenAccount);
    }
    const view = viewOf(obligation);
    const deposited = view.getBigUint64(DEPOSIT_AT + 32, true);
    const amount = u64(c.data, 1);
    const take = amount === ALL ? deposited : amount;
    if (take === 0n) {
      return custom(CODE.ZeroAmount);
    }
    if (take > deposited) {
      return custom(VENUE_ERROR);
    }
    const debt = owed(view, reserveOf(c.world, kamino.debtReserve));
    if (debt > 0n && take === deposited) {
      return custom(CODE.AboveBorrowCap);
    }
    writeAmount(destination.stored, destination.token.amount + kaminoRedeemable(reserve, take));
    view.setBigUint64(DEPOSIT_AT + 32, deposited - take, true);
    if (deposited === take) {
      obligation.data.fill(0, DEPOSIT_AT, DEPOSIT_AT + 32);
    }
    if (deposited === take && debt === 0n) {
      stored.lamports += obligation.lamports;
      c.world.stored.delete(kamino.obligation);
    }
    return null;
  }

  /** `withdraw_margin`: paid at once when Phoenix's budget covers it and its queue is empty, queued otherwise. */
  private withdrawMargin(c: Context, at: Address, account: BallastAccount): unknown {
    const phoenix = tradingOf(account);
    if (phoenix === null) {
      return custom(CODE.VenueNotOpen);
    }
    // Accounts: the withdrawal group (the trader its fourth, the wrapped USDC its seventh),
    // then Ember's that are new (the USDC account their fifth), then Hawkeye.
    if (c.accounts[5] !== phoenix.traderAccount) {
      return custom(CODE.WrongTraderAccount);
    }
    const wrapped = tokenOf(c, 8, at, PHOENIX_USDC_MINT);
    const usdc = tokenOf(c, 17, at, USDC_MINT);
    if (wrapped === null || usdc === null) {
      return custom(CODE.PhoenixWrongTokenAccount);
    }
    if (account.withdrawal !== null) {
      return custom(CODE.WithdrawalPending);
    }
    const amount = u64(c.data, 1);
    if (amount === 0n) {
      return custom(CODE.PhoenixZeroAmount);
    }
    if (this.slot < this.cooldownUntil) {
      return custom(DEPOSIT_COOLDOWN);
    }
    const trader = c.world.traders.get(phoenix.traderAccount);
    if (trader === undefined || amount > this.withdrawable(trader)) {
      return custom(VENUE_ERROR);
    }
    const waiting = c.world.queue.some((request) => !TERMINAL.has(request.state));
    if (!waiting && amount + this.immediateFee <= c.world.budget) {
      if (this.immediateFeeOnTop) {
        if (amount + this.immediateFee > this.withdrawable(trader)) {
          return custom(VENUE_ERROR);
        }
        trader.collateral -= amount + this.immediateFee;
        c.world.budget -= amount;
        writeAmount(usdc.stored, usdc.token.amount + amount);
        return null;
      }
      trader.collateral -= amount;
      c.world.budget -= amount;
      writeAmount(usdc.stored, usdc.token.amount + amount - this.immediateFee);
      return null;
    }
    c.world.queue = [
      ...c.world.queue.filter(
        (request) => request.trader !== phoenix.traderAccount || TERMINAL.has(request.state),
      ),
      { trader: phoenix.traderAccount, amount, state: ACTIVE },
    ];
    return null;
  }

  /** `reduce_position` and `cancel_orders` on a pinned market. */
  private order(name: string, c: Context, account: BallastAccount): unknown {
    const phoenix = tradingOf(account);
    if (phoenix === null) {
      return custom(CODE.VenueNotOpen);
    }
    if (c.accounts[5] !== phoenix.traderAccount) {
      return custom(CODE.WrongTraderAccount);
    }
    const pinned = phoenix.markets.find(
      (market) => market.orderbook === c.accounts[9] && market.splines === c.accounts[10],
    );
    const trader = c.world.traders.get(phoenix.traderAccount);
    if (pinned === undefined || trader === undefined) {
      return custom(CODE.UnknownMarket);
    }
    const position = trader.positions.get(pinned.assetId) ?? {
      baseLots: 0n,
      orders: false,
      staleFlag: false,
    };
    trader.positions.set(pinned.assetId, position);
    if (name === "cancelOrders") {
      position.staleFlag = this.stickyOrders && (position.orders || position.staleFlag);
      position.orders = false;
      return null;
    }
    const side = c.data[1] === 0 ? "buy" : "sell";
    const lots = u64(c.data, 2);
    const limit = u64(c.data, 10);
    if (lots === 0n || limit === 0n) {
      return custom(CODE.PhoenixZeroAmount);
    }
    // Reduce-only: Phoenix refuses an order that would add to the position, or open one.
    if (side === "sell" ? position.baseLots <= 0n : position.baseLots >= 0n) {
      return custom(VENUE_ERROR);
    }
    const book = this.markets.get(pinned.assetId);
    const crosses =
      side === "sell"
        ? book?.bid !== null && book?.bid !== undefined && book.bid >= limit
        : book?.ask !== null && book?.ask !== undefined && book.ask <= limit;
    const fill = crosses ? min(lots, abs(position.baseLots), book?.depth ?? lots) : 0n;
    position.baseLots += side === "sell" ? -fill : fill;
    return null;
  }

  /**
   * `finish_withdrawal`: once Phoenix has paid the autopilot's withdrawal, unwrap the payout
   * from the token account named and repay the debt with it; a payout not there is noted, and
   * cleared 150 slots later. The guard admits the crank and `CreateIdempotent` beside it.
   */
  private finish(c: Context, at: Address, stored: Stored, account: BallastAccount): unknown {
    const allowed = new Set(["computeBudget", "createIdempotent", "crank", "finishWithdrawal"]);
    if (c.names.some((name) => !allowed.has(name))) {
      return custom(CODE.ForeignInstruction);
    }
    const record = account.withdrawal;
    const kamino = lendingOf(account);
    const phoenix = tradingOf(account);
    if (record === null || kamino === null || phoenix === null) {
      return custom(CODE.NoPendingWithdrawal);
    }
    const usdc = tokenOf(c, 22, at, USDC_MINT);
    if (usdc === null) {
      return custom(CODE.KaminoWrongTokenAccount);
    }
    if (
      c.world.queue.some(
        (request) => request.trader === phoenix.traderAccount && !TERMINAL.has(request.state),
      )
    ) {
      return custom(CODE.WithdrawalNotPaid);
    }
    const payouts = c.accounts.flatMap((address) => {
      const found = c.world.stored.get(address);
      const token = found === undefined ? null : readToken(found);
      return found !== undefined &&
        token !== null &&
        token.owner === at &&
        token.mint === PHOENIX_USDC_MINT
        ? [{ stored: found, token }]
        : [];
    });
    const [payout] = payouts;
    if (payout === undefined || payouts.length !== 1) {
      return custom(CODE.PhoenixWrongTokenAccount);
    }
    const view = viewOf(stored);
    if (payout.token.amount >= record.amount) {
      writeAmount(payout.stored, payout.token.amount - record.amount);
      let held = usdc.token.amount + record.amount;
      const obligation = openObligation(c.world, kamino);
      if (obligation !== null) {
        const borrow = viewOf(obligation);
        const debt = refresh(borrow, reserveOf(c.world, kamino.debtReserve));
        const pay = min(debt, record.amount);
        repayBorrow(borrow, pay, debt);
        held -= pay;
      }
      writeAmount(usdc.stored, held);
      writeRecord(view, null);
      return null;
    }
    if (record.unpaidSince === null) {
      writeRecord(view, { ...record, unpaidSince: this.slot });
      return null;
    }
    if (this.slot - record.unpaidSince >= PAYOUT_WINDOW_SLOTS) {
      writeRecord(view, null);
      return null;
    }
    return custom(CODE.PayoutNotFound);
  }
}

/** The CLI's account: what each part holds. Everything the venues opened exists unless said. */
export interface Setup {
  readonly owner: Signer;
  readonly index?: number;
  readonly mode?: "off" | "warnOnly" | "protect";
  readonly maxSlippage?: number;
  /** The obligation: collateral units and USDC owed. `null` once klend closed it, `false` for no venue. */
  readonly kamino?: { readonly collateral: bigint; readonly debt: bigint } | null | false;
  /** The trader: its collateral, and positions in the markets of these assets, pinned in this order. */
  readonly phoenix?:
    | {
        readonly collateral: bigint;
        readonly markets?: readonly number[];
        readonly positions?: ReadonlyArray<{
          readonly assetId: number;
          readonly baseLots: bigint;
          readonly orders?: boolean;
        }>;
      }
    | false;
  /** What the account's associated token accounts hold. */
  readonly balances?: { readonly usdc?: bigint; readonly wrapped?: bigint; readonly jlp?: bigint };
  /** The account's associated token accounts the owner closed. */
  readonly closed?: ReadonlyArray<"usdc" | "wrapped" | "jlp">;
  readonly withdrawal?: {
    readonly amount: bigint;
    readonly slot: bigint;
    readonly unpaidSince?: bigint;
  };
  /** The owner's wallet: its SOL, and its USDC, `null` for no account of it. */
  readonly wallet?: { readonly lamports?: bigint; readonly usdc?: bigint | null };
  /** The account's lamports above its rent. */
  readonly extraLamports?: bigint;
  /** The lending venue's configuration version, to try one the CLI does not read. */
  readonly lendingVersion?: number;
}

/** The addresses of a set-up account. */
export interface Opened {
  readonly address: Address;
  readonly usdc: Address;
  readonly wrapped: Address;
  readonly jlp: Address;
  readonly ownerUsdc: Address;
  readonly ownerJlp: Address;
  readonly ownerWrapped: Address;
  readonly userMetadata: Address;
  readonly farmUserState: Address;
}

/** Puts a Ballast account of `setup.owner` on `chain`, with its venues as `setup` says. */
export async function openAccount(chain: FakeChain, setup: Setup): Promise<Opened> {
  const owner = setup.owner.address;
  const { address, bump } = await findBallastAccountAddress(owner, setup.index ?? 0);
  const ata = (holder: Address, mint: Address) => associatedTokenAddress(holder, mint);
  const opened: Opened = {
    address,
    usdc: await ata(address, USDC_MINT),
    wrapped: await ata(address, PHOENIX_USDC_MINT),
    jlp: await ata(address, JLP_MINT),
    ownerUsdc: await ata(owner, USDC_MINT),
    ownerJlp: await ata(owner, JLP_MINT),
    ownerWrapped: await ata(owner, PHOENIX_USDC_MINT),
    userMetadata: await kaminoUserMetadataAddress(address),
    farmUserState: await kaminoFarmUserStateAddress(COLLATERAL_FARM, OBLIGATION),
  };
  const { stored } = chain.world;
  stored.set(owner, {
    owner: SYSTEM_PROGRAM_ADDRESS,
    data: new Uint8Array(0),
    lamports: setup.wallet?.lamports ?? 1_000_000_000n,
  });
  const walletUsdc = setup.wallet?.usdc === undefined ? 0n : setup.wallet.usdc;
  if (walletUsdc !== null) {
    chain.token(opened.ownerUsdc, owner, USDC_MINT, walletUsdc);
  }
  const kamino = setup.kamino ?? { collateral: 0n, debt: 0n };
  const phoenix = setup.phoenix ?? { collateral: 0n };
  if (kamino !== false) {
    stored.set(JLP_RESERVE_ADDRESS, {
      owner: KLEND_PROGRAM_ADDRESS,
      data: reserveBytes({
        mint: JLP_MINT,
        farmCollateral: COLLATERAL_FARM,
        available: 1_050_000_000_000n,
        collateralSupply: 1_000_000_000_000n,
        seed: 50,
      }),
      lamports: 1n,
    });
    stored.set(USDC_RESERVE_ADDRESS, {
      owner: KLEND_PROGRAM_ADDRESS,
      data: reserveBytes({
        mint: USDC_MINT,
        available: 1_000_000_000_000n,
        collateralSupply: 1_000_000_000_000n,
        seed: 60,
      }),
      lamports: 1n,
    });
    if (kamino !== null) {
      stored.set(OBLIGATION, {
        owner: KLEND_PROGRAM_ADDRESS,
        data: obligationBytes(address, kamino.collateral, kamino.debt * WAD),
        lamports: rentOf(3_344),
      });
    }
    stored.set(opened.userMetadata, {
      owner: KLEND_PROGRAM_ADDRESS,
      data: new Uint8Array(1_024),
      lamports: rentOf(1_024),
    });
    stored.set(opened.farmUserState, {
      owner: KAMINO_FARMS_PROGRAM_ADDRESS,
      data: new Uint8Array(920),
      lamports: rentOf(920),
    });
  }
  const markets: Market[] = [];
  if (phoenix !== false) {
    for (const assetId of phoenix.markets ?? [0]) {
      markets.push(chain.markets.get(assetId) ?? (await chain.market(assetId)));
    }
    stored.set(TRADER, {
      owner: PHOENIX_ETERNAL_ADDRESS,
      data: new Uint8Array(4_096),
      lamports: rentOf(4_096),
    });
    chain.world.traders.set(TRADER, {
      collateral: phoenix.collateral,
      positions: new Map(
        (phoenix.positions ?? []).map((position) => [
          position.assetId,
          { baseLots: position.baseLots, orders: position.orders ?? false, staleFlag: false },
        ]),
      ),
    });
  }
  const closed = new Set(setup.closed ?? []);
  const balances = setup.balances ?? {};
  if (!closed.has("usdc")) {
    chain.token(opened.usdc, address, USDC_MINT, balances.usdc ?? 0n);
  }
  if (!closed.has("wrapped")) {
    chain.token(opened.wrapped, address, PHOENIX_USDC_MINT, balances.wrapped ?? 0n);
  }
  if (!closed.has("jlp")) {
    chain.token(opened.jlp, address, JLP_MINT, balances.jlp ?? 0n);
  }
  stored.set(address, {
    owner: BALLAST_PROGRAM_ADDRESS,
    data: ballastAccountBytes({
      owner,
      index: setup.index ?? 0,
      bump,
      mode: setup.mode ?? "protect",
      maxSlippage: setup.maxSlippage ?? 100,
      lending: kamino === false ? null : { obligation: OBLIGATION },
      lendingVersion: setup.lendingVersion ?? 1,
      trading: phoenix === false ? null : { trader: TRADER, markets },
      withdrawal: setup.withdrawal ?? null,
    }),
    lamports: ACCOUNT_RENT + (setup.extraLamports ?? 0n),
  });
  return opened;
}

/** A key from its 32-byte seed, in the 64 bytes `solana-keygen` writes. */
export async function keypairFile(seed: number): Promise<Uint8Array> {
  const secret = new Uint8Array(32).fill(seed);
  const pair = await createKeyPairFromPrivateKeyBytes(secret);
  const address = await getAddressFromPublicKey(pair.publicKey);
  return Uint8Array.from([...secret, ...encoder.encode(address)]);
}

/** A signer from a seed, as the CLI makes it from a keypair file. */
export async function testSigner(seed: number): Promise<Signer> {
  return signerFromBytes(await keypairFile(seed));
}

/** A Ballast account's bytes, as `docs/reference/accounts.md` lays them out. */
export function ballastAccountBytes(spec: {
  readonly owner: Address;
  readonly index: number;
  readonly bump: number;
  readonly mode: "off" | "warnOnly" | "protect";
  readonly maxSlippage: number;
  readonly lending: { readonly obligation: Address } | null;
  readonly lendingVersion: number;
  readonly trading: { readonly trader: Address; readonly markets: readonly Market[] } | null;
  readonly withdrawal: {
    readonly amount: bigint;
    readonly slot: bigint;
    readonly unpaidSince?: bigint;
  } | null;
}): Uint8Array {
  const data = new Uint8Array(ACCOUNT_SIZE);
  const view = new DataView(data.buffer);
  data.set(ACCOUNT_DISCRIMINATOR, 0);
  view.setUint8(8, 1);
  view.setUint8(9, spec.bump);
  view.setUint16(10, spec.index, true);
  data.set(encoder.encode(spec.owner), 16);
  // The settings in force: the mode, the order, the bands, the slippage, the return threshold.
  view.setUint8(48, { off: 0, warnOnly: 1, protect: 2 }[spec.mode]);
  [11_000, 13_000, 16_000, 6_000, 7_000, 5_000, spec.maxSlippage].forEach((value, i) => {
    view.setUint32(50 + i * 4, value, true);
  });
  view.setBigInt64(78, 1_000_000n, true);
  if (spec.lending !== null) {
    // Kamino: venue 1, then its configuration 8 bytes after the slot starts.
    view.setUint8(133, 1);
    view.setUint8(134, spec.lendingVersion);
    data.set(encoder.encode(JLP_MARKET_ADDRESS), 141);
    data.set(encoder.encode(spec.lending.obligation), 173);
    data.set(encoder.encode(JLP_RESERVE_ADDRESS), 205);
    data.set(encoder.encode(USDC_RESERVE_ADDRESS), 237);
  }
  if (spec.trading !== null) {
    // Phoenix: venue 2, configuration 1; the trader, then up to three markets of 68 bytes.
    view.setUint8(397, 2);
    view.setUint8(398, 1);
    data.set(encoder.encode(spec.trading.trader), 405);
    spec.trading.markets.forEach((market, i) => {
      const at = 437 + i * 68;
      data.set(encoder.encode(market.orderbook), at);
      data.set(encoder.encode(market.splines), at + 32);
      view.setUint32(at + 64, market.assetId, true);
    });
  }
  writeRecord(
    view,
    spec.withdrawal === null
      ? null
      : {
          amount: spec.withdrawal.amount,
          slot: spec.withdrawal.slot,
          unpaidSince: spec.withdrawal.unpaidSince ?? null,
        },
  );
  return data;
}

/** Where a klend reserve keeps its cumulative borrow rate, and an obligation its first deposit and borrow. */
const RATE_AT = 296;
const DEPOSIT_AT = 96;
const BORROW_AT = 1_208;

/** A klend reserve's bytes with what the SDK reads; its borrow rate starts at one. */
export function reserveBytes(spec: {
  readonly mint: Address;
  readonly farmCollateral?: Address;
  readonly available: bigint;
  readonly collateralSupply: bigint;
  /** A number the reserve's own accounts are made from. */
  readonly seed: number;
}): Uint8Array {
  const data = new Uint8Array(8 + 8_616);
  const view = new DataView(data.buffer);
  data.set(RESERVE_DISCRIMINATOR, 0);
  data.set(encoder.encode(JLP_MARKET_ADDRESS), 32);
  if (spec.farmCollateral !== undefined) {
    data.set(encoder.encode(spec.farmCollateral), 64);
  }
  data.set(encoder.encode(spec.mint), 128);
  data.set(encoder.encode(KEY(spec.seed)), 160);
  data.set(encoder.encode(KEY(spec.seed + 1)), 192);
  view.setBigUint64(224, spec.available, true);
  setU128(view, 248, WAD);
  view.setBigUint64(272, 6n, true);
  setU256(view, RATE_AT, WAD);
  data.set(encoder.encode(TOKEN_PROGRAM_ADDRESS), 408);
  data.set(encoder.encode(KEY(spec.seed + 2)), 2_560);
  view.setBigUint64(2_592, spec.collateralSupply, true);
  data.set(encoder.encode(KEY(spec.seed + 3)), 2_600);
  view.setUint8(4_872, 50);
  view.setUint8(4_873, 65);
  view.setBigUint64(5_008, 100n, true);
  data.set(encoder.encode(KEY(spec.seed + 4)), 5_112);
  return data;
}

/** An obligation of `owner`'s with a deposit in the JLP reserve and a borrow from the USDC one. */
export function obligationBytes(owner: Address, collateral: bigint, debtSf: bigint): Uint8Array {
  const data = new Uint8Array(8 + 3_336);
  const view = new DataView(data.buffer);
  data.set(OBLIGATION_DISCRIMINATOR, 0);
  data.set(encoder.encode(JLP_MARKET_ADDRESS), 32);
  data.set(encoder.encode(owner), 64);
  if (collateral > 0n) {
    data.set(encoder.encode(JLP_RESERVE_ADDRESS), DEPOSIT_AT);
    view.setBigUint64(DEPOSIT_AT + 32, collateral, true);
  }
  if (debtSf > 0n) {
    data.set(encoder.encode(USDC_RESERVE_ADDRESS), BORROW_AT);
    setU256(view, BORROW_AT + 32, WAD);
    setU128(view, BORROW_AT + 88, debtSf);
  }
  return data;
}

/** An SPL Token account's bytes: mint, owner, amount, then its state, native and close authority options. */
export function tokenBytes(
  mint: Address,
  owner: Address,
  amount: bigint,
  extra: {
    readonly state?: number;
    readonly native?: bigint;
    readonly closeAuthority?: Address;
  } = {},
): Uint8Array {
  const data = new Uint8Array(165);
  const view = new DataView(data.buffer);
  data.set(encoder.encode(mint), 0);
  data.set(encoder.encode(owner), 32);
  view.setBigUint64(64, amount, true);
  data[108] = extra.state ?? 1;
  if (extra.native !== undefined) {
    view.setUint32(109, 1, true);
    view.setBigUint64(113, TOKEN_RENT, true);
  }
  if (extra.closeAuthority !== undefined) {
    view.setUint32(129, 1, true);
    data.set(encoder.encode(extra.closeAuthority), 133);
  }
  return data;
}

function cloneWorld(world: World): World {
  return {
    stored: new Map(
      [...world.stored].map(([at, stored]) => [at, { ...stored, data: stored.data.slice() }]),
    ),
    traders: new Map(
      [...world.traders].map(([at, trader]) => [
        at,
        {
          collateral: trader.collateral,
          positions: new Map(
            [...trader.positions].map(([asset, position]) => [asset, { ...position }]),
          ),
        },
      ]),
    ),
    queue: [...world.queue],
    budget: world.budget,
    crossed: new Map(world.crossed),
  };
}

function decode(bytes: Uint8Array): Decoded {
  const transaction = getTransactionDecoder().decode(bytes);
  const compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
  const message = decompileTransactionMessage(compiled);
  return { payer: message.feePayer.address, instructions: message.instructions };
}

/** The compute unit limit and the priority price a transaction asks for. */
function budgetOf(transaction: Decoded): { units: number; price: bigint } {
  let units = DEFAULT_LIMIT;
  let price = 0n;
  for (const instruction of transaction.instructions) {
    const data = Uint8Array.from(instruction.data ?? []);
    if (instruction.programAddress !== COMPUTE_BUDGET_PROGRAM_ADDRESS) {
      continue;
    }
    const view = new DataView(data.buffer);
    if (data[0] === 2) {
      units = view.getUint32(1, true);
    } else if (data[0] === 3) {
      price = view.getBigUint64(1, true);
    }
  }
  return { units, price };
}

/**
 * The compute units an instruction takes: a reduction pays for every crossed order on its book
 * (`reduce_position` names the book tenth), the uncross crank for those it matches.
 */
function unitsOf(name: string, c: Context): number {
  switch (name) {
    case "computeBudget":
      return 150;
    case "reducePosition": {
      const book = c.accounts[9];
      return (
        INSTRUCTION_UNITS +
        MATCH_UNITS * (book === undefined ? 0 : (c.world.crossed.get(book) ?? 0))
      );
    }
    case "uncross":
      return CRANK_UNITS + MATCH_UNITS * matchedBy(c);
    default:
      return INSTRUCTION_UNITS;
  }
}

/** The crossed orders an uncross crank matches: as many as its limit, of those on its book. */
function matchedBy(c: Context): number {
  const book = c.accounts[6];
  const resting = book === undefined ? 0 : (c.world.crossed.get(book) ?? 0);
  const limit = c.data.length < 16 ? 0n : new DataView(c.data.buffer).getBigUint64(8, true);
  return Number(BigInt(resting) < limit ? BigInt(resting) : limit);
}

/** The logs of a transaction that ran out of compute in `program`, as the runtime ends them. */
function exhaustedLogs(program: Address, limit: number, exhaustion: Exhaustion): string[] {
  switch (exhaustion) {
    case "budget":
      return [`Program ${program} consumed ${limit} of ${limit} compute units`];
    case "meter":
      return [
        `Program ${program} consumed ${limit} of ${limit} compute units`,
        `Program ${program} failed: exceeded CUs meter at BPF instruction`,
      ];
    case "truncated":
      return ["Log truncated"];
  }
}

/** What an instruction is, by its program and its first bytes. */
function nameOf(program: Address, data: Uint8Array): string {
  if (program === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
    return "computeBudget";
  }
  if (program === ASSOCIATED_TOKEN_PROGRAM_ADDRESS && data.length === 1 && data[0] === 1) {
    return "createIdempotent";
  }
  if (program === TOKEN_PROGRAM_ADDRESS && data.length === 10 && data[0] === 12) {
    return "transferChecked";
  }
  if (program === PHOENIX_ETERNAL_ADDRESS && same(data, CRANK)) {
    return "crank";
  }
  if (program === PHOENIX_ETERNAL_ADDRESS && same(data.subarray(0, 8), UNCROSS)) {
    return "uncross";
  }
  if (program === PHOENIX_HAWKEYE_ADDRESS) {
    if (same(data, VIEW.margin)) {
      return "viewMargin";
    }
    if (
      data.length === 16 &&
      same(data.subarray(0, 8), VIEW.asset) &&
      data.subarray(12).every((byte) => byte === 0)
    ) {
      return "viewMarginForAsset";
    }
    if (same(data, VIEW.bbo)) {
      return "viewBbo";
    }
  }
  if (program === BALLAST_PROGRAM_ADDRESS) {
    const found = Object.entries(INSTRUCTION_TAG).find(([, tag]) => tag === data[0]);
    return found?.[0] ?? "unknown:tag";
  }
  return `unknown:${program}`;
}

/** The associated token program's `CreateIdempotent`: nothing if the account is already the one asked for. */
function createIdempotent(c: Context): unknown {
  const [funder, at, owner, mint] = c.accounts;
  if (funder === undefined || at === undefined || owner === undefined || mint === undefined) {
    return "NotEnoughAccountKeys";
  }
  const existing = c.world.stored.get(at);
  if (existing !== undefined) {
    const token = readToken(existing);
    return token !== null && token.owner === owner && token.mint === mint ? null : "IllegalOwner";
  }
  if (!c.signers.has(funder)) {
    return "MissingRequiredSignature";
  }
  // The System program's ResultWithNegativeLamports, which the associated token program passes on.
  const payer = c.world.stored.get(funder);
  if (payer === undefined || payer.lamports < TOKEN_RENT) {
    return custom(1);
  }
  payer.lamports -= TOKEN_RENT;
  c.world.stored.set(at, {
    owner: TOKEN_PROGRAM_ADDRESS,
    data: tokenBytes(mint, owner, 0n),
    lamports: TOKEN_RENT,
  });
  return null;
}

/** SPL Token's `TransferChecked`, its owner signing. */
function transferChecked(c: Context): unknown {
  const [source, mint, destination, authority] = c.accounts;
  const from = source === undefined ? undefined : c.world.stored.get(source);
  const to = destination === undefined ? undefined : c.world.stored.get(destination);
  const fromToken = from === undefined ? null : readToken(from);
  const toToken = to === undefined ? null : readToken(to);
  if (from === undefined || to === undefined || fromToken === null || toToken === null) {
    return "InvalidAccountData";
  }
  if (authority === undefined || fromToken.owner !== authority || !c.signers.has(authority)) {
    return custom(TOKEN_ERROR.OwnerMismatch);
  }
  if (fromToken.mint !== mint || toToken.mint !== mint || c.data[9] !== 6) {
    return custom(3);
  }
  const amount = u64(c.data, 1);
  if (fromToken.amount < amount) {
    return custom(TOKEN_ERROR.InsufficientFunds);
  }
  writeAmount(from, fromToken.amount - amount);
  writeAmount(to, (readToken(to)?.amount ?? 0n) + amount);
  return null;
}

/** `claim_margin`: Ember unwraps all the named account holds of wrapped USDC into the account's USDC. */
function claimMargin(c: Context, at: Address): unknown {
  // Accounts: Ember's group, whose USDC account is its fifth and wrapped USDC its sixth.
  const usdc = tokenOf(c, 6, at, USDC_MINT);
  const wrapped = tokenOf(c, 7, at, PHOENIX_USDC_MINT);
  if (usdc === null || wrapped === null) {
    return custom(CODE.PhoenixWrongTokenAccount);
  }
  if (wrapped.token.amount === 0n) {
    return custom(CODE.ZeroAmount);
  }
  writeAmount(usdc.stored, usdc.token.amount + wrapped.token.amount);
  writeAmount(wrapped.stored, 0n);
  return null;
}

/** `withdraw_tokens`: from a token account of the account's to one of the owner's of the same mint. */
function withdrawTokens(c: Context, at: Address, account: BallastAccount): unknown {
  const source = c.accounts[2] === undefined ? undefined : c.world.stored.get(c.accounts[2]);
  const destination = c.accounts[3] === undefined ? undefined : c.world.stored.get(c.accounts[3]);
  const from = source === undefined ? null : readToken(source);
  const to = destination === undefined ? null : readToken(destination);
  if (
    source === undefined ||
    destination === undefined ||
    from === null ||
    to === null ||
    from.owner !== at ||
    to.owner !== account.owner ||
    from.mint !== to.mint
  ) {
    return custom(CODE.WrongTokenAccount);
  }
  if (from.state === FROZEN || to.state === FROZEN) {
    return custom(TOKEN_ERROR.AccountFrozen);
  }
  const amount = u64(c.data, 1);
  const take = amount === ALL ? from.amount : amount;
  if (take === 0n) {
    return custom(CODE.ZeroAmount);
  }
  if (take > from.amount) {
    return custom(TOKEN_ERROR.InsufficientFunds);
  }
  writeAmount(source, from.amount - take);
  writeAmount(destination, to.amount + take);
  return null;
}

/** `close_token_account`: SPL Token closes an empty account, or wrapped SOL, its rent to the owner. */
function closeTokenAccount(c: Context, at: Address, account: BallastAccount): unknown {
  const target = c.accounts[2];
  const stored = target === undefined ? undefined : c.world.stored.get(target);
  const token = stored === undefined ? null : readToken(stored);
  if (target === undefined || stored === undefined || token === null || token.owner !== at) {
    return custom(CODE.WrongTokenAccount);
  }
  if (token.amount > 0n && !token.native) {
    return custom(TOKEN_ERROR.NonNativeHasBalance);
  }
  if (token.closeAuthority !== null && token.closeAuthority !== at) {
    return custom(TOKEN_ERROR.OwnerMismatch);
  }
  credit(c.world, account.owner, stored.lamports);
  c.world.stored.delete(target);
  return null;
}

/** `withdraw_lamports`: the account's lamports above its rent, to the owner. */
function withdrawLamports(c: Context, stored: Stored, account: BallastAccount): unknown {
  const above = stored.lamports - ACCOUNT_RENT;
  if (above <= 0n) {
    return custom(CODE.ZeroAmount);
  }
  stored.lamports -= above;
  credit(c.world, account.owner, above);
  return null;
}

function credit(world: World, at: Address, lamports: bigint): void {
  const found = world.stored.get(at);
  if (found === undefined) {
    world.stored.set(at, { owner: SYSTEM_PROGRAM_ADDRESS, data: new Uint8Array(0), lamports });
  } else {
    found.lamports += lamports;
  }
}

function lendingOf(account: BallastAccount): KaminoConfig | null {
  const slot = account.lending;
  return slot !== null && slot.venue === "kamino" && !(slot.config instanceof Uint8Array)
    ? slot.config
    : null;
}

function tradingOf(account: BallastAccount): PhoenixConfig | null {
  const slot = account.trading;
  return slot !== null && slot.venue === "phoenix" && !(slot.config instanceof Uint8Array)
    ? slot.config
    : null;
}

function openObligation(world: World, kamino: KaminoConfig): Stored | null {
  const found = world.stored.get(kamino.obligation);
  return found === undefined || found.lamports === 0n || found.data.length === 0 ? null : found;
}

function reserveOf(world: World, at: Address) {
  const found = world.stored.get(at);
  if (found === undefined) {
    throw new Error(`no reserve at ${at}`);
  }
  return decodeKaminoReserve(found.data);
}

/** What the obligation's borrow owes at the reserve's rate, rounded up: the SDK's `kaminoOwed`. */
function owed(view: DataView, reserve: { readonly cumulativeBorrowRateBsf: bigint }): bigint {
  const amountSf = getU128(view, BORROW_AT + 88);
  const rate = getU256(view, BORROW_AT + 32);
  return rate === 0n ? 0n : ceilDiv(amountSf * reserve.cumulativeBorrowRateBsf, rate * WAD);
}

/** klend's refresh of the borrow: grown to the reserve's rate. Returns what it owes. */
function refresh(view: DataView, reserve: { readonly cumulativeBorrowRateBsf: bigint }): bigint {
  const rate = getU256(view, BORROW_AT + 32);
  if (rate !== 0n) {
    setU128(
      view,
      BORROW_AT + 88,
      (getU128(view, BORROW_AT + 88) * reserve.cumulativeBorrowRateBsf) / rate,
    );
    setU256(view, BORROW_AT + 32, reserve.cumulativeBorrowRateBsf);
  }
  return ceilDiv(getU128(view, BORROW_AT + 88), WAD);
}

/** Takes `pay` off a refreshed borrow that owes `debt`; all of it clears the borrow. */
function repayBorrow(view: DataView, pay: bigint, debt: bigint): void {
  if (pay >= debt) {
    new Uint8Array(view.buffer, view.byteOffset + BORROW_AT, 200).fill(0);
    return;
  }
  setU128(view, BORROW_AT + 88, getU128(view, BORROW_AT + 88) - pay * WAD);
}

/** The token account at `c.accounts[place]`, if it is one of `owner`'s for `mint`. */
function tokenOf(
  c: Context,
  place: number,
  owner: Address,
  mint: Address,
): { stored: Stored; token: NonNullable<ReturnType<typeof readToken>> } | null {
  const at = c.accounts[place];
  const stored = at === undefined ? undefined : c.world.stored.get(at);
  const token = stored === undefined ? null : readToken(stored);
  return stored === undefined ||
    token === null ||
    token.owner !== owner ||
    token.mint !== mint ||
    token.state === FROZEN
    ? null
    : { stored, token };
}

function readToken(stored: Stored): {
  mint: Address;
  owner: Address;
  amount: bigint;
  state: number;
  native: boolean;
  closeAuthority: Address | null;
} | null {
  if (stored.owner !== TOKEN_PROGRAM_ADDRESS || stored.data.length !== 165) {
    return null;
  }
  const decoder = getAddressDecoder();
  const view = viewOf(stored);
  return {
    mint: decoder.decode(stored.data.subarray(0, 32)),
    owner: decoder.decode(stored.data.subarray(32, 64)),
    amount: view.getBigUint64(64, true),
    state: stored.data[108] ?? 0,
    native: view.getUint32(109, true) === 1,
    closeAuthority:
      view.getUint32(129, true) === 1 ? decoder.decode(stored.data.subarray(133, 165)) : null,
  };
}

function writeAmount(stored: Stored, amount: bigint): void {
  viewOf(stored).setBigUint64(64, amount, true);
}

function writeRecord(
  view: DataView,
  record: { amount: bigint; slot: bigint; unpaidSince: bigint | null } | null,
): void {
  view.setBigUint64(669, record?.amount ?? 0n, true);
  view.setBigUint64(677, record?.slot ?? 0n, true);
  view.setBigUint64(685, record?.unpaidSince ?? 0n, true);
  view.setUint8(693, record === null ? 0 : INSTRUCTION_TAG.repayLending);
}

function viewOf(stored: { readonly data: Uint8Array }): DataView {
  return new DataView(stored.data.buffer, stored.data.byteOffset, stored.data.byteLength);
}

function u64(data: Uint8Array, at: number): bigint {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(at, true);
}

function setU128(view: DataView, at: number, value: bigint): void {
  view.setBigUint64(at, value & U64, true);
  view.setBigUint64(at + 8, value >> 64n, true);
}

function getU128(view: DataView, at: number): bigint {
  return view.getBigUint64(at, true) | (view.getBigUint64(at + 8, true) << 64n);
}

function setU256(view: DataView, at: number, value: bigint): void {
  setU128(view, at, value & ((1n << 128n) - 1n));
  setU128(view, at + 16, value >> 128n);
}

function getU256(view: DataView, at: number): bigint {
  return getU128(view, at) | (getU128(view, at + 16) << 128n);
}

/** Return data as a simulation records it: without its trailing zero bytes. */
function trimmed(data: Uint8Array): Uint8Array {
  let end = data.length;
  while (end > 0 && data[end - 1] === 0) {
    end -= 1;
  }
  return data.subarray(0, end);
}

/** The node refuses a transaction larger than a packet. */
function tooLarge(bytes: Uint8Array): void {
  if (bytes.length > 1_232) {
    throw new Error(`transaction too large: ${bytes.length} bytes (max: encoded/raw 1644/1232)`);
  }
}

function same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return a.length === b.length && Array.from(a).every((byte, i) => byte === b[i]);
}

function blockhashAt(height: bigint): Blockhash {
  const bytes = new Uint8Array(32);
  new DataView(bytes.buffer).setBigUint64(0, height + 1n, true);
  return getBase58Decoder().decode(bytes) as Blockhash;
}

const abs = (value: bigint) => (value < 0n ? -value : value);
// biome-ignore lint/complexity/useMathMinMax: Math.min takes no bigint
const min = (...values: bigint[]) => values.reduce((a, b) => (b < a ? b : a));
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
