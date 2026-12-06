/**
 * An autopilot decision, read as the program reads it (ADR 0009; `docs/reference/venues.md`,
 * "A decision's read"): the lending health from the obligation and its debt reserve as
 * klend's refresh left them, the trader's requests in Phoenix's withdraw queue, the trading
 * health from Hawkeye's views, then the rule. A client that knows which remedy the rule calls
 * for, and with what amount, sends that one and no other.
 *
 * The arithmetic repeats `programs/ballast/src/venues/kamino/decision.rs` step by step, with
 * the program's own rounding and its 128-bit bounds, and `test/decision.test.ts` runs every
 * case of `programs/ballast/vectors/decisions.json` through it.
 *
 * The bytes come from a simulation: of klend's refresh instructions, which returns the
 * accounts as the refresh leaves them, and of Hawkeye's views, which returns their data.
 */
import type { Action, BallastMath, LendingBand, Portfolio, Settings } from "@ballast/math";
import type { Address } from "@solana/kit";
import { ByteReader } from "./core.js";
import type { ProgramErrorName } from "./errors.js";
import { hawkeyeView, readWithdrawQueue, VenueDataError } from "./venues/hawkeye.js";
import {
  LENDING_MARKET_DISCRIMINATOR,
  OBLIGATION_DISCRIMINATOR,
  RESERVE_DISCRIMINATOR,
} from "./venues/kamino.js";

/** The program would refuse the decision's read with this error, and so every remedy. */
export class DecisionRefused extends Error {
  constructor(readonly program: ProgramErrorName) {
    super(`the program refuses the decision's read: ${program}`);
    this.name = "DecisionRefused";
  }
}

/** What a decision reads. */
export interface DecisionInput {
  /** The slot the accounts were refreshed in, and its Unix time in seconds. */
  readonly now: { readonly slot: bigint; readonly unixTimestamp: bigint };
  /** The settings in force. */
  readonly settings: Settings;
  /** The asset ids of the markets the configuration pins, in its order. */
  readonly markets: readonly number[];
  /** The account's Phoenix trader account. */
  readonly trader: Address;
  /** The lending market: its flags say whether klend lends at all. */
  readonly lendingMarket: Uint8Array;
  /** The obligation as klend's refresh left it; `null` for one klend has closed. */
  readonly obligation: Uint8Array | null;
  /** The debt reserve as klend's refresh left it. */
  readonly debtReserve: Uint8Array;
  /** Phoenix's withdraw queue. */
  readonly queue: Uint8Array;
  /**
   * Hawkeye's return data in the order the program reads it: `ViewMargin`, then, if it
   * counts a position, `ViewMarginForAsset` of each pinned market.
   */
  readonly views: readonly Uint8Array[];
}

/** What the program reads, and what the rule says to it. */
export interface Decision {
  /** Both venues' health in base units of USDC, the unit the rule runs in. */
  readonly health: Portfolio;
  /** The position in each of the three places for a market, in base lots: zero for none. */
  readonly positions: readonly bigint[];
  /** The account's requests in Phoenix's withdraw queue, not paid yet. */
  readonly queued: { readonly requests: number; readonly amount: bigint };
  readonly action: Action;
}

/** How many markets a configuration pins at most. */
const MAX_MARKETS = 3;

const U64_MAX = (1n << 64n) - 1n;
const I64_MAX = (1n << 63n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
/** klend's `_sf` values are fixed point with 60 fraction bits. */
const SF_BITS = 60n;
const SF_ONE = 1n << SF_BITS;
const BPS = 10_000n;

const refuse = (program: ProgramErrorName): never => {
  throw new DecisionRefused(program);
};
const min = (...values: bigint[]) =>
  // biome-ignore lint/complexity/useMathMinMax: Math.min takes no bigint
  values.reduce((least, value) => (value < least ? value : least));
const positive = (value: bigint) => (value > 0n ? value : 0n);
/** For a dividend that is not negative and a positive divisor. */
const divCeil = (dividend: bigint, divisor: bigint) => (dividend + divisor - 1n) / divisor;
/** A product as the program computes it, in 128 bits: `null` where it would not fit. */
const product = (a: bigint, b: bigint) => (a * b > U128_MAX ? null : a * b);
const u128 = (data: ByteReader, offset: number) => data.u64(offset) | (data.u64(offset + 8) << 64n);

const NO_POSITION = { collateral: 0n, debt: 0n, allowedDebt: 0n, liquidationDebt: 0n };

/** klend's `PriceStatusFlags`: what it requires to liquidate, and to lend. */
const LIQUIDATION = 0b100011;
const ALL = 0b111111;

/**
 * What a base unit of the debt token weighs as debt, kept rounded both ways: a whole
 * token's weight in dollars times 2^60, and the base units in a token.
 */
interface Weight {
  readonly lighter: bigint;
  readonly heavier: bigint;
  readonly mintFactor: bigint;
}

/** `value`, dollars times 2^60, in base units: rounded down by the heavier weight, up by the lighter. */
function units(weight: Weight, value: bigint, rounding: "down" | "up"): bigint {
  const by = rounding === "down" ? weight.heavier : weight.lighter;
  const rest = product(value % by, weight.mintFactor) ?? refuse("MathOverflow");
  const part = rounding === "down" ? rest / by : divCeil(rest, by);
  const whole = product(value / by, weight.mintFactor) ?? refuse("MathOverflow");
  const sum = whole + part;
  return sum > I64_MAX ? refuse("MathOverflow") : sum;
}

/** The debt klend records for a borrow that receives `amount`; `null` where it refuses the borrow. */
function debtOf(rate: bigint, amount: bigint): bigint | null {
  if (amount === 0n) {
    return null;
  }
  if (rate === 0n) {
    return amount;
  }
  const fee = amount * rate > SF_ONE ? amount * rate : SF_ONE;
  if (fee >= amount * SF_ONE) {
    return null;
  }
  const debt = ((fee + SF_ONE / 2n) >> SF_BITS) + amount;
  return debt > U64_MAX ? null : debt;
}

/** The most a borrow can receive with its debt, fee included, at most `maxDebt`. */
function receivable(rate: bigint, maxDebt: bigint): bigint {
  const estimate = (maxDebt * SF_ONE) / (SF_ONE + rate);
  for (let amount = min(estimate + 1n, maxDebt); amount >= positive(estimate - 1n); amount -= 1n) {
    const debt = debtOf(rate, amount);
    if (debt !== null && debt <= maxDebt) {
      return amount;
    }
  }
  return 0n;
}

/** The largest debt, fee included, a borrow from the reserve could add at `unixTimestamp`. */
function reserveRoom(reserve: ByteReader, inElevationGroup: boolean, unixTimestamp: bigint) {
  const available = reserve.u64(224);
  const lentSf = u128(reserve, 232);
  const lent = divCeil(lentSf, SF_ONE);
  // What the liquidity amounts to: the vault and what is lent, less the fees kept out of it.
  const gross = available * SF_ONE + lentSf;
  const fees = u128(reserve, 344) + u128(reserve, 360) + u128(reserve, 376);
  const supplySf = gross > U128_MAX || gross < fees ? null : gross - fees;

  const belowBorrowLimit = positive(reserve.u64(5024) - lent);

  const queuedCollateral = reserve.u64(6968);
  const collateralSupply = reserve.u64(2592);
  const queuedLiquidity = (): bigint | null => {
    if (queuedCollateral === 0n) {
      return 0n;
    }
    if (supplySf === null) {
      return null;
    }
    if (collateralSupply === 0n || supplySf === 0n) {
      return queuedCollateral;
    }
    const scaled = product(queuedCollateral, divCeil(supplySf, SF_ONE));
    const worth = scaled === null ? null : divCeil(scaled, collateralSupply);
    return worth === null || worth > U64_MAX ? null : worth;
  };
  const claimed = queuedLiquidity();
  const freeLiquidity = claimed === null ? 0n : positive(available - claimed);

  const limitPct = BigInt(reserve.u8(5501));
  const belowUtilizationLimit = (): bigint => {
    // klend divides by the liquidity whatever the limit, and fails on zero.
    if (supplySf === null || supplySf === 0n) {
      return 0n;
    }
    if (limitPct === 0n) {
      return U64_MAX;
    }
    const supply = supplySf >> SF_BITS;
    const margin = divCeil(supply, SF_ONE) > 1n ? divCeil(supply, SF_ONE) : 1n;
    return min(positive(positive((supply * limitPct) / 100n - lent) - margin), U64_MAX);
  };

  const belowOutsideLimit = inElevationGroup
    ? U64_MAX
    : positive(reserve.u64(5504) - reserve.u64(6704));

  const capRoom = (): bigint => {
    const capacity = reserve.i64(5448);
    const interval = reserve.u64(5472);
    if (interval === 0n) {
      return I64_MAX;
    }
    const elapsed = unixTimestamp - reserve.u64(5464);
    if (capacity < 0n || unixTimestamp < 0n || elapsed < 0n) {
      return 0n;
    }
    const taken = elapsed >= interval ? 0n : reserve.i64(5456);
    return positive(min(capacity - taken, I64_MAX));
  };

  return min(
    belowBorrowLimit,
    freeLiquidity,
    belowUtilizationLimit(),
    belowOutsideLimit,
    capRoom(),
  );
}

/**
 * Whether klend lends for its flags, its limits aside: the market's (`borrow_disabled`), the
 * reserve's (obsolete, emergency mode, its debt matured at `unixTimestamp`) and the
 * obligation's (borrowing disabled outside elevation groups, marked for deleveraging, a
 * position in an obsolete reserve).
 */
function lends(
  market: ByteReader,
  reserve: ByteReader,
  obligation: ByteReader,
  unixTimestamp: bigint,
) {
  const maturity = reserve.u64(5776);
  const reserveLends =
    reserve.u8(4856) !== 1 &&
    reserve.u8(4864) === 0 &&
    (maturity === 0n || unixTimestamp < maturity);
  const inElevationGroup = obligation.u8(2285) !== 0;
  const obligationMayBorrow =
    (inElevationGroup || obligation.u8(2320) === 0) &&
    obligation.u64(2336) === 0n &&
    obligation.u8(2286) === 0 &&
    obligation.u8(2323) === 0;
  return market.u8(124) === 0 && reserveLends && obligationMayBorrow;
}

/** The obligation's health for a decision, in base units of the debt reserve's token. */
function lendingHealth(
  marketData: Uint8Array,
  obligationData: Uint8Array | null,
  reserveData: Uint8Array,
  now: DecisionInput["now"],
  band: LendingBand,
): Portfolio["lending"] {
  // An obligation klend has closed: no position, and nothing was refreshed.
  if (obligationData === null) {
    return NO_POSITION;
  }
  const market = klendAccount(marketData, LENDING_MARKET_DISCRIMINATOR);
  const obligation = klendAccount(obligationData, OBLIGATION_DISCRIMINATOR);
  const reserve = klendAccount(reserveData, RESERVE_DISCRIMINATOR);
  for (const account of [obligation, reserve]) {
    if (account.u64(16) !== now.slot || account.u8(24) !== 0) {
      refuse("ObligationStale");
    }
  }
  const checks = obligation.u8(25) & reserve.u8(25);
  if ((checks & LIQUIDATION) !== LIQUIDATION) {
    return NO_POSITION;
  }
  const inElevationGroup = obligation.u8(2285) !== 0;
  const decimals = reserve.u64(272);
  if (decimals > 38n) {
    refuse("MathOverflow");
  }
  const percent = (reserve.u64(5008) * SF_ONE) / 100n;
  const borrowFactor = inElevationGroup || percent < SF_ONE ? SF_ONE : percent;
  const weighed = product(u128(reserve, 248), borrowFactor) ?? refuse("MathOverflow");
  if (weighed >> SF_BITS === 0n) {
    return NO_POSITION;
  }
  const weight: Weight = {
    lighter: weighed >> SF_BITS,
    heavier: divCeil(weighed, SF_ONE),
    mintFactor: 10n ** decimals,
  };
  const collateral = units(weight, u128(obligation, 1192), "down");
  const debt = units(weight, u128(obligation, 2208), "up");
  const ownAllowedDebt = units(weight, u128(obligation, 2240), "down");
  const liquidationDebt = units(weight, u128(obligation, 2256), "down");

  // The room to borrow: what klend would really lend now, within the band in force.
  const maxDebt =
    (checks & ALL) === ALL && lends(market, reserve, obligation, now.unixTimestamp)
      ? reserveRoom(reserve, inElevationGroup, now.unixTimestamp)
      : 0n;
  const limit = min(
    ownAllowedDebt,
    (collateral * BigInt(band.borrowCapLtv)) / BPS,
    (liquidationDebt * BigInt(band.trigger)) / BPS,
  );
  // Less one unit: the read after the borrow may round the debt up by it.
  const withRoom = debt + receivable(reserve.u64(4896), min(positive(limit - debt - 1n), maxDebt));
  if (withRoom > I64_MAX) {
    refuse("MathOverflow");
  }
  return { collateral, debt, allowedDebt: min(withRoom, ownAllowedDebt), liquidationDebt };
}

function klendAccount(data: Uint8Array, discriminator: Uint8Array): ByteReader {
  if (discriminator.some((byte, at) => data[at] !== byte)) {
    refuse("WrongKlendAccountType");
  }
  return new ByteReader(data);
}

/** The trader's active requests in Phoenix's withdraw queue, and the fees of paying them. */
function queuedFor(data: Uint8Array, trader: Address) {
  const { requests, amount, enqueueingFee } = readWithdrawQueue(data, trader);
  const fees = enqueueingFee * BigInt(requests);
  if (amount > U64_MAX || fees > U64_MAX || amount + fees > U64_MAX) {
    refuse("ValueOutOfRange");
  }
  return { requests, amount, fees };
}

/** One of Hawkeye's views as the program has it, at its full length. */
function view(data: Uint8Array | undefined, kind: "margin" | "asset") {
  if (data === undefined) {
    throw new RangeError("a view the program reads is missing");
  }
  return hawkeyeView(data, kind);
}

const flag = (byte: number) => (byte > 1 ? refuse("UnexpectedReturnData") : byte === 1);
/** An amount of the views in the rule's money: a quote lot is a micro-dollar. */
const usd = (quoteLots: bigint) => (quoteLots > I64_MAX ? refuse("ValueOutOfRange") : quoteLots);

/**
 * Reads the decision the program would take on `input`, with the rule of `math`
 * (`loadBallastMath`).
 *
 * @throws {DecisionRefused} where the program refuses the read, naming its error.
 * @throws {RangeError} if a view the program would read is missing, or data is cut short.
 */
export function readDecision(input: DecisionInput, math: Pick<BallastMath, "decide">): Decision {
  try {
    return decision(input, math);
  } catch (error) {
    // What the venues' readers refuse, the program refuses by the error they name.
    throw error instanceof VenueDataError ? new DecisionRefused(error.program) : error;
  }
}

function decision(input: DecisionInput, math: Pick<BallastMath, "decide">): Decision {
  const { settings, markets } = input;
  if (settings.mode !== "protect") {
    refuse("AutopilotOff");
  }
  const lending = lendingHealth(
    input.lendingMarket,
    input.obligation,
    input.debtReserve,
    input.now,
    settings.lending,
  );
  const queued = queuedFor(input.queue, input.trader);

  const margin = view(input.views[0], "margin");
  flag(margin.u8(14));
  const positionCount = margin.u16(10);
  const positions = Array.from({ length: MAX_MARKETS }, () => 0n);
  let held = 0;
  let notional = 0n;
  if (positionCount > 0) {
    markets.forEach((market, place) => {
      const asset = view(input.views[place + 1], "asset");
      if (asset.u32(8) !== market) {
        refuse("WrongAsset");
      }
      held += flag(asset.u8(14)) ? 1 : 0;
      const value = asset.i64(56);
      notional += value < 0n ? -value : value;
      positions[place] = asset.i64(24);
    });
  }
  // A position or orders in a market the configuration does not pin: not left out.
  if (held !== positionCount) {
    refuse("UnpinnedPosition");
  }
  // The queued requests and the fee of each count as paid.
  const pending = usd(queued.amount + queued.fees);
  const trading = {
    equity: margin.i64(24) - pending,
    maintenance: usd(margin.u64(56)),
    initial: usd(margin.u64(48)),
    notional: usd(notional),
    withdrawable: positive(usd(margin.u64(40)) - pending),
  };
  if (trading.equity < -I64_MAX - 1n) {
    refuse("MathOverflow");
  }
  const health = { lending, trading };
  return {
    health,
    positions,
    queued: { requests: queued.requests, amount: queued.amount },
    action: math.decide(health, settings),
  };
}
