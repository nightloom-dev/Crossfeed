/**
 * The planner (ADR 0013, "One step per transaction, the next chosen from what the chain
 * shows"): from one reading, the steps that may go next, in order, and what the run does when
 * none of them can. It reads nothing and sends nothing; the runner simulates each step and
 * sends the first that passes.
 *
 * The order:
 * 1. the autopilot's withdrawal, while the account records one: its crank and
 *    `finish_withdrawal`. While it waits, positions may still close; nothing else goes, since
 *    the program refuses the owner's `withdraw_margin` meanwhile;
 * 2. positions and orders, per pinned market, each reduction with Phoenix's uncross crank on
 *    its market for the runner to send first if the reduction runs out of compute;
 * 3. margin: wrapped USDC the account holds, the owner's queued request, then the rest;
 * 4. the debt; 5. the collateral; 6. the account's tokens of the venues' mints, its token
 *    accounts, and its SOL above rent.
 */
import {
  ALL,
  type AutopilotWithdrawal,
  cancelOrdersInstruction,
  claimMarginInstruction,
  closeTokenAccountInstruction,
  consumeWithdrawQueueInstruction,
  createTokenAccountInstruction,
  finishWithdrawalInstruction,
  kaminoRedeemable,
  PHOENIX_USDC_MINT,
  type ProgramErrorName,
  reducePositionInstruction,
  repayInstruction,
  transferInstruction,
  UNCROSS_MATCHES,
  USDC_MINT,
  uncrossCrankInstruction,
  withdrawCollateralInstruction,
  withdrawLamportsInstruction,
  withdrawMarginInstruction,
  withdrawTokensInstruction,
} from "@ballast/sdk";
import type { Address, Instruction } from "@solana/kit";
import { INITIALIZED } from "./chain.js";
import { sol, tokens, usdc } from "./format.js";
import { freshIndexPrice } from "./hawkeye.js";
import type { Reading } from "./reading.js";

/** The parts of close-all, in their order. */
export type Phase = "autopilot" | "positions" | "margin" | "debt" | "collateral" | "tokens";

/** Instructions that go together, in one transaction, with what they do in a line. */
export interface Unit {
  readonly label: string;
  readonly instructions: readonly Instruction[];
  /** The market a reduction, a cancellation or an uncross crank is on, for the runner to follow. */
  readonly market?: {
    readonly assetId: number;
    readonly action: "reduce" | "cancel" | "uncross";
  };
  /**
   * A reduction's: Phoenix's uncross crank on its market, which the runner sends in its place
   * when the reduction alone runs out of compute (T-87). None once {@link MAX_UNCROSS} of them
   * in a row have landed.
   */
  readonly uncross?: Unit;
}

/**
 * One way to take a step: as many of its units as fit go in one transaction. It goes if its
 * simulation passes and leaves `expect` met; a refusal of the program's named in `notYet`, or
 * a venue's error in `venueNotYet` that the program passes on, means the step must wait, and
 * any other failure is one.
 */
export interface Try {
  readonly units: readonly Unit[];
  /** A token account the simulation must leave holding at least `atLeast`. */
  readonly expect?: { readonly account: Address; readonly atLeast: bigint };
  readonly notYet?: readonly ProgramErrorName[];
  /** A venue's custom error codes, passed on by the program from its call to the venue. */
  readonly venueNotYet?: readonly number[];
}

/** A step: its tries, in order; the first that goes is sent. */
export interface Step {
  readonly phase: Phase;
  readonly tries: readonly Try[];
  /**
   * Close-all goes on without it: a failure of its simulation is said, and is not one of the
   * run's. For margin no larger than Phoenix's queue fee, and for a repayment of everything
   * the account may not hold enough for.
   */
  readonly optional?: boolean;
}

/** What the run does when no step can go. */
export type End =
  /** Nothing is left that close-all moves. */
  | { readonly kind: "done" }
  /** Phoenix or the payout window must move first: look again in `ms`. */
  | { readonly kind: "wait"; readonly reason: string; readonly ms: number }
  /** The owner must act. */
  | { readonly kind: "stop"; readonly reason: string }
  /** The account cannot repay all of its debt alone: the owner says whether their USDC tops it up. */
  | {
      readonly kind: "topUp";
      readonly mint: Address;
      readonly debt: bigint;
      readonly held: bigint;
      readonly shortfall: bigint;
      /** What the owner's associated account of the debt's mint holds. */
      readonly wallet: bigint;
    };

/**
 * The steps that may go next, in order, and what ends the run if none can. A step follows
 * another only where it is safe to send whatever became of that one: positions closing while
 * the autopilot's withdrawal waits; anything after an optional step; and a step's later tries,
 * which are other ways to take it.
 */
export interface Plan {
  readonly steps: readonly Step[];
  readonly end: End;
}

export interface PlanOptions {
  /** A reduction's worst price, in basis points from the index: the account's `maxSlippage` if not given. */
  readonly slippage?: number;
  /** Whether the owner's USDC tops up a repayment the account cannot make alone; asked if not given. */
  readonly topUp?: boolean;
  /** Per asset, reductions in a row that landed and left the position as it was. */
  readonly unfilled?: ReadonlyMap<number, number>;
  /** Assets whose orders a cancellation that landed has cancelled: a flag left is no order. */
  readonly cancelled?: ReadonlySet<number>;
  /** Per asset, uncross cranks that landed since a reduction of its position last did. */
  readonly uncrossed?: ReadonlyMap<number, number>;
}

/**
 * Phoenix's `WithdrawDepositCooldownActive`: a withdrawal of margin soon after a deposit, which
 * the keeper's `top_up_trading` makes too, is refused until Phoenix's deposit cooldown is over.
 * The program passes the error on (`a_withdrawal_inside_phoenixs_deposit_cooldown_succeeds_after_it`
 * in `fork/tests/deployed/trading.rs`); the cooldown was zero slots on mainnet's snapshot of
 * 2026-12-03, and Phoenix may set one.
 */
export const PHOENIX_DEPOSIT_COOLDOWN = 37_123;

/** Reductions in a row that fill nothing before the run stops for the owner. */
export const MAX_UNFILLED = 3;
/**
 * Uncross cranks in a row on a market, with no reduction of its position landing between them,
 * before the run stops for the owner: {@link UNCROSS_MATCHES} crossed orders each. A
 * reduction that runs out of compute for another reason runs a crank that matches nothing, and
 * this bounds what that costs.
 */
export const MAX_UNCROSS = 16;
/** How many slots after the autopilot's payout was first missed its record may be cleared. */
export const PAYOUT_WINDOW_SLOTS = 150n;
/** A slot, about. */
export const SLOT_MS = 400;
/** The slippage a reduction allows when the account's own is zero, in basis points. */
export const DEFAULT_SLIPPAGE = 100;
/** The interest a repayment of everything allows for until it lands: 0.01%, and one unit. */
const INTEREST_ALLOWANCE = 10_000n;
const U64_MAX = 0xffff_ffff_ffff_ffffn;
const BPS_ONE = 10_000n;

/** What a phase found: steps to try, and, unless the next phase may go too, how the run ends. */
interface Found {
  readonly steps: readonly Step[];
  readonly end?: End;
}

/** The steps that may go next for the account `reading` shows, and what ends the run if none can. */
export function plan(reading: Reading, options: PlanOptions = {}): Plan {
  const record = reading.account.withdrawal;
  if (record !== null) {
    return autopilot(reading, record, options);
  }
  const steps: Step[] = [];
  for (const phase of [positions, margin, debt, collateral, tokenAccounts]) {
    const found = phase(reading, options);
    steps.push(...found.steps);
    if (found.end !== undefined) {
      return { steps, end: found.end };
    }
  }
  return { steps, end: { kind: "done" } };
}

/**
 * The worst price a reduction on `side` may fill at: the index worsened by `slippage` basis
 * points, rounded as the program's `reduce_trading` rounds it, a sell's limit up and a buy's
 * down, and a buy's at most the largest `u64`.
 */
export function reductionLimit(side: "buy" | "sell", index: bigint, slippage: number): bigint {
  const bps = BigInt(slippage);
  if (side === "sell") {
    const keep = bps >= BPS_ONE ? 0n : BPS_ONE - bps;
    return (index * keep + BPS_ONE - 1n) / BPS_ONE;
  }
  const limit = (index * (BPS_ONE + bps)) / BPS_ONE;
  return limit > U64_MAX ? U64_MAX : limit;
}

const waiting = (reason: string, ms = 5_000): End => ({ kind: "wait", reason, ms });

function autopilot(reading: Reading, record: AutopilotWithdrawal, options: PlanOptions): Plan {
  const { kamino, phoenix } = reading;
  if (kamino === null || phoenix === null) {
    return {
      steps: [],
      end: {
        kind: "stop",
        reason:
          "the account records a withdrawal of the autopilot's with a venue not open, which the program never leaves: this CLI does not close such an account",
      },
    };
  }
  const usdcAta = { address: phoenix.accounts.usdcTokenAccount, mint: USDC_MINT };
  const wrappedAta = { address: phoenix.accounts.phoenixUsdcTokenAccount, mint: PHOENIX_USDC_MINT };
  const remedy = {
    caller: reading.owner,
    account: reading.address,
    kamino: kamino.accounts,
    phoenix: phoenix.accounts,
  };
  const amount = usdc(record.amount);
  // While the autopilot's withdrawal waits, positions may still close; if one cannot, the
  // wait says why.
  const closing = positions(reading, options);
  const meanwhile = closing.steps;
  const also = closing.end?.kind === "stop" ? `; meanwhile, ${closing.end.reason}` : "";
  if (phoenix.queue.requests > 0) {
    // The crank alone, its payout then finished from the account at the next reading: with
    // finish_withdrawal it takes 1,272 bytes, more than a transaction holds without the
    // keeper's lookup table, which close-all does not depend on (ADR 0013). It pays only
    // within Phoenix's budget, and otherwise succeeds paying nothing: the payout it expects is
    // what tells.
    return {
      steps: [
        {
          phase: "autopilot",
          tries: [
            {
              units: [
                {
                  label: `Phoenix's crank for the autopilot's withdrawal of ${amount}, paid into the account's wrapped USDC for finish_withdrawal`,
                  instructions: [
                    ...creates(reading, [wrappedAta]),
                    consumeWithdrawQueueInstruction(reading.address, phoenix.accounts),
                  ],
                },
              ],
              expect: {
                account: wrappedAta.address,
                atLeast: balance(reading, wrappedAta.address) + record.amount,
              },
            },
          ],
        },
        ...meanwhile,
      ],
      end: waiting(
        `Phoenix's queue holds the autopilot's withdrawal of ${amount}, and its crank cannot pay it yet${also}`,
      ),
    };
  }
  // Whoever runs the crank chooses where the payout lands: the associated account if it holds
  // it, else another of the account's that does (ADR 0009, "The owner's exit").
  const holders = reading.tokens.filter(
    (held) =>
      held.mint === PHOENIX_USDC_MINT && held.state === INITIALIZED && held.amount >= record.amount,
  );
  const payout =
    holders.find((held) => held.address === wrappedAta.address)?.address ??
    holders[0]?.address ??
    wrappedAta.address;
  const label =
    holders.length > 0
      ? `finish_withdrawal: unwrap the autopilot's payout of ${amount}${payout === wrappedAta.address ? "" : ` from ${payout}`} and repay the debt with it`
      : record.unpaidSince === null
        ? `finish_withdrawal: note that the autopilot's payout of ${amount} is not in the account; its record clears ${PAYOUT_WINDOW_SLOTS} slots later`
        : `finish_withdrawal: clear the record of the autopilot's payout of ${amount}, which never came`;
  const since = record.unpaidSince ?? reading.slot;
  const clearsAt = since + PAYOUT_WINDOW_SLOTS;
  const left = clearsAt > reading.slot ? clearsAt - reading.slot : 0n;
  // The token accounts finish_withdrawal needs, as a unit of their own: it goes with them if
  // they fit together, and, if they do not, first and alone (each reserve's oracles and farms
  // add accounts to finish_withdrawal).
  const created = creates(reading, [
    usdcAta,
    ...(payout === wrappedAta.address ? [wrappedAta] : []),
  ]);
  return {
    steps: [
      {
        phase: "autopilot",
        tries: [
          {
            units: [
              ...(created.length === 0
                ? []
                : [
                    {
                      label: `create the account's ${created.length === 1 ? "token account" : "token accounts"} finish_withdrawal pays into, the rent from your wallet until close-all closes ${created.length === 1 ? "it" : "them"}`,
                      instructions: created,
                    },
                  ]),
              {
                label,
                instructions: [finishWithdrawalInstruction({ ...remedy, payoutAccount: payout })],
              },
            ],
            notYet: ["PayoutNotFound", "WithdrawalNotPaid"],
          },
        ],
      },
      ...meanwhile,
    ],
    end: waiting(
      `the autopilot's payout of ${amount} is not in the account: finish_withdrawal clears its record ${left} slots from now${also}`,
      Math.max(2_000, Number(left) * SLOT_MS),
    ),
  };
}

function positions(reading: Reading, options: PlanOptions): Found {
  const { phoenix } = reading;
  if (phoenix === null) {
    return { steps: [] };
  }
  // As the program's health (UnpinnedPosition): the pinned markets must hold every market in
  // which Phoenix counts a position or orders. The account orders only in pinned markets.
  const held = phoenix.markets.filter(({ position }) => position.hasPositionOrOrders).length;
  const counted = phoenix.margin.positionCount;
  if (counted > held) {
    return {
      steps: [],
      end: {
        kind: "stop",
        reason: `Phoenix counts ${counted} ${counted === 1 ? "market" : "markets"} where the trader account has a position or orders, and the account pins ${held === 0 ? "none" : held} of them: the rest are in markets it does not pin, which neither close-all nor the program can close (UnpinnedPosition)`,
      },
    };
  }
  const owner = { owner: reading.owner, account: reading.address, phoenix: phoenix.accounts };
  const slippage = slippageOf(reading, options);
  const units: Unit[] = [];
  const waits: string[] = [];
  const stuck: string[] = [];
  /** Whether a wider slippage might let a market that waits for the owner close. */
  let unfilledStuck = false;
  for (const { market, position, prices } of phoenix.markets) {
    const asset = `asset ${market.assetId}`;
    const accounts = { orderbook: market.orderbook, splines: market.splines };
    if (position.baseLots === 0n) {
      if (position.hasPositionOrOrders && !options.cancelled?.has(market.assetId)) {
        units.push({
          label: `cancel_orders: the orders on ${asset}`,
          instructions: [cancelOrdersInstruction({ ...owner, market: accounts })],
          market: { assetId: market.assetId, action: "cancel" },
        });
      }
      continue;
    }
    const side = position.baseLots > 0n ? "sell" : "buy";
    if ((options.unfilled?.get(market.assetId) ?? 0) >= MAX_UNFILLED) {
      // This market waits for the owner; the others still close.
      unfilledStuck = true;
      stuck.push(
        `${MAX_UNFILLED} reductions in a row of the position in ${asset} filled nothing: the book holds no ${side === "sell" ? "bid" : "ask"} within ${slippage} basis points of the index price`,
      );
      continue;
    }
    if ((options.uncrossed?.get(market.assetId) ?? 0) >= MAX_UNCROSS) {
      // A run that starts again counts its cranks from none.
      stuck.push(
        `the reduction of the position in ${asset} ran out of compute before each of ${MAX_UNCROSS} uncross cranks in a row on its book, each matching up to ${UNCROSS_MATCHES} crossed orders: the book holds more of them than close-all clears in one run, or the reduction runs out for another reason`,
      );
      continue;
    }
    const index = prices === null ? null : freshIndexPrice(prices.view, prices.slot);
    if (index === null) {
      waits.push(`the index price of ${asset} is not fresh: its reduction waits for one`);
      continue;
    }
    const baseLots = position.baseLots < 0n ? -position.baseLots : position.baseLots;
    const priceLimit = reductionLimit(side, index, slippage);
    units.push({
      label: `reduce_position: ${side} ${baseLots} base lots of ${asset}, the whole position, at ${priceLimit} ticks or better`,
      instructions: [
        reducePositionInstruction({
          ...owner,
          market: accounts,
          order: { side, baseLots, priceLimit },
        }),
      ],
      market: { assetId: market.assetId, action: "reduce" },
      uncross: {
        label: `Phoenix's uncross crank on ${asset}: match up to ${UNCROSS_MATCHES} of the crossed orders on its book, which leave the reduction of the position short of compute; anyone may send it, and it moves nothing of the account's`,
        instructions: [uncrossCrankInstruction(accounts)],
        market: { assetId: market.assetId, action: "uncross" },
      },
    });
  }
  // A fresh price may come; a book without liquidity needs the owner, once nothing else can go.
  const end: End | undefined =
    waits.length > 0
      ? waiting([...waits, ...stuck].join("; "))
      : stuck.length > 0
        ? {
            kind: "stop",
            reason: `${stuck.join("; ")}. Run again later${unfilledStuck ? ", or with a wider --slippage" : ""}`,
          }
        : undefined;
  if (units.length === 0) {
    return end === undefined ? { steps: [] } : { steps: [], end };
  }
  return {
    steps: [{ phase: "positions", tries: [{ units }] }],
    end: end ?? waiting("positions are still open"),
  };
}

function margin(reading: Reading): Found {
  const { phoenix } = reading;
  if (phoenix === null) {
    return { steps: [] };
  }
  const usdcAta = { address: phoenix.accounts.usdcTokenAccount, mint: USDC_MINT };
  const wrappedAta = { address: phoenix.accounts.phoenixUsdcTokenAccount, mint: PHOENIX_USDC_MINT };
  const owner = { owner: reading.owner, account: reading.address };
  // Wrapped USDC in any of the account's token accounts: a payout of the crank's, wherever the
  // one who ran it sent it. Ember unwraps it from any of them.
  const wrapped = reading.tokens.filter(
    (held) => held.mint === PHOENIX_USDC_MINT && held.state === INITIALIZED && held.amount > 0n,
  );
  if (wrapped.length > 0) {
    return {
      steps: [
        {
          phase: "margin",
          tries: [
            {
              units: wrapped.map((held) => ({
                label: `claim_margin: unwrap ${tokens(held.amount, held.mint)}${held.address === wrappedAta.address ? "" : ` from ${held.address}`} into the account's USDC`,
                instructions: [
                  ...creates(reading, [usdcAta]),
                  claimMarginInstruction({
                    ...owner,
                    phoenix: { ...phoenix.accounts, phoenixUsdcTokenAccount: held.address },
                  }),
                ],
              })),
            },
          ],
        },
      ],
      end: waiting("wrapped USDC is still in the account"),
    };
  }
  const { queue } = phoenix;
  const fee = queue.enqueueingFee;
  const { collateral, withdrawable } = phoenix.margin;
  const withdraw = (amount: bigint) => [
    ...creates(reading, [usdcAta, wrappedAta]),
    withdrawMarginInstruction({ ...owner, phoenix: phoenix.accounts, amount }),
  ];
  const queued = (label: string): Try => ({
    units: [{ label, instructions: withdraw(withdrawable - fee) }],
    venueNotYet: [PHOENIX_DEPOSIT_COOLDOWN],
  });
  if (queue.requests > 0 && queue.amount + fee > collateral) {
    // Phoenix's crank pays a request in full, its fee taken from the collateral, or not at all:
    // a request the collateral cannot cover with the fee never pays. A new one replaces it, of
    // the withdrawable amount less the fee: Hawkeye's views read no queue, so the withdrawable
    // amount does not count the request it replaces.
    if (withdrawable <= fee) {
      // A new one could ask for nothing: the margin is no more than the fee, and close-all goes
      // on without it.
      return { steps: [] };
    }
    return {
      steps: [
        {
          phase: "margin",
          tries: [
            queued(
              `withdraw_margin: replace your request of ${usdc(queue.amount)}, which Phoenix's crank cannot pay with its fee of ${usdc(fee)} from the margin of ${usdc(collateral)}, with one of ${usdc(withdrawable - fee)}`,
            ),
          ],
        },
      ],
      end: waiting(
        `Phoenix's queue holds your withdrawal of ${usdc(queue.amount)}, which its crank cannot pay with its fee`,
      ),
    };
  }
  if (queue.requests > 0) {
    return {
      steps: [
        {
          phase: "margin",
          tries: [
            {
              units: [
                {
                  label: `Phoenix's crank for your withdrawal of ${usdc(queue.amount)}, then claim_margin: unwrap the payout`,
                  instructions: [
                    ...creates(reading, [usdcAta, wrappedAta]),
                    consumeWithdrawQueueInstruction(reading.address, phoenix.accounts),
                    claimMarginInstruction({ ...owner, phoenix: phoenix.accounts }),
                  ],
                },
              ],
              expect: {
                account: usdcAta.address,
                atLeast: balance(reading, usdcAta.address) + queue.amount,
              },
              notYet: ["ZeroAmount"],
            },
          ],
        },
      ],
      end: waiting(
        `Phoenix's queue holds your withdrawal of ${usdc(queue.amount)}, and its crank cannot pay it yet`,
      ),
    };
  }
  if (withdrawable <= 0n) {
    return { steps: [] };
  }
  const atOnce: Try = {
    units: [
      {
        label: `withdraw_margin: ${usdc(withdrawable)} from Phoenix, paid at once`,
        instructions: withdraw(withdrawable),
      },
    ],
    expect: { account: usdcAta.address, atLeast: balance(reading, usdcAta.address) + withdrawable },
    venueNotYet: [PHOENIX_DEPOSIT_COOLDOWN],
  };
  if (withdrawable <= fee) {
    // No more than the queue's fee: it leaves only at once, and close-all goes on without it,
    // whatever became of the try.
    return { steps: [{ phase: "margin", tries: [atOnce], optional: true }] };
  }
  return {
    steps: [
      {
        phase: "margin",
        tries: [
          atOnce,
          queued(
            `withdraw_margin: ask Phoenix for ${usdc(withdrawable - fee)}, its queue's fee of ${usdc(fee)} left for the crank that pays it`,
          ),
        ],
      },
    ],
    end: waiting(
      "Phoenix has not taken the withdrawal of the margin: its deposit cooldown holds withdrawals for a while after a deposit",
    ),
  };
}

function debt(reading: Reading, options: PlanOptions): Found {
  const { kamino } = reading;
  if (kamino === null || kamino.obligation === null || kamino.debt === 0n) {
    return { steps: [] };
  }
  const side = kamino.accounts.debt;
  const mint = side.reserve.liquidityMint;
  const owner = { owner: reading.owner, account: reading.address, kamino: kamino.accounts };
  const held = balance(reading, side.tokenAccount);
  const need = kamino.debt + kamino.debt / INTEREST_ALLOWANCE + 1n;
  const repayAll = repayInstruction({ ...owner, amount: ALL });
  const debtNow = tokens(kamino.debt, mint);
  // What the account holds may cover the debt with the interest since klend last refreshed it,
  // short of the allowance: tried first, and close-all goes on without it if it does not.
  const atFirst: readonly Step[] =
    held < need && held >= kamino.debt
      ? [
          {
            phase: "debt",
            tries: [
              {
                units: [
                  {
                    label: `repay: all of the debt, ${debtNow}, from the ${tokens(held, mint)} the account holds: enough unless the interest since klend last refreshed it is more than ${tokens(held - kamino.debt, mint)}`,
                    instructions: [repayAll],
                  },
                ],
              },
            ],
            optional: true,
          },
        ]
      : [];
  const repaid = (label: string, instructions: readonly Instruction[]): Found => ({
    steps: [...atFirst, { phase: "debt", tries: [{ units: [{ label, instructions }] }] }],
    end: waiting("the debt is not repaid yet"),
  });
  if (held >= need) {
    return repaid(`repay: all of the debt, ${debtNow} and the interest until it lands`, [repayAll]);
  }
  const shortfall = need - held;
  const wallet = reading.wallet.tokens.get(mint);
  const inWallet = wallet?.amount ?? 0n;
  if (options.topUp === undefined) {
    return {
      steps: atFirst,
      end: { kind: "topUp", mint, debt: kamino.debt, held, shortfall, wallet: inWallet },
    };
  }
  if (options.topUp) {
    if (wallet === undefined || inWallet < shortfall) {
      return {
        steps: atFirst,
        end: {
          kind: "stop",
          reason: `the account holds ${tokens(held, mint)} of its debt of ${debtNow}, and your wallet ${tokens(inWallet, mint)}: short of the ${tokens(shortfall, mint)} more that repaying all of it needs`,
        },
      };
    }
    return repaid(
      `send ${tokens(shortfall, mint)} from your wallet to the account, then repay: all of the debt, ${debtNow}`,
      [
        ...creates(reading, [{ address: side.tokenAccount, mint }]),
        transferInstruction({
          source: wallet.address,
          mint,
          destination: side.tokenAccount,
          owner: reading.owner,
          amount: shortfall,
          decimals: side.reserve.mintDecimals,
        }),
        repayAll,
      ],
    );
  }
  if (held > 0n) {
    return repaid(
      `repay: ${tokens(held, mint)}, all the account holds, of its debt of ${debtNow}`,
      [repayInstruction({ ...owner, amount: held })],
    );
  }
  return {
    steps: [],
    end: {
      kind: "stop",
      reason: `the account owes ${debtNow} and holds nothing to repay it with: send ${tokens(shortfall, mint)} to its token account ${side.tokenAccount}, or run again with --top-up`,
    },
  };
}

function collateral(reading: Reading): Found {
  const { kamino } = reading;
  if (kamino === null || kamino.obligation === null || kamino.collateral === 0n) {
    return { steps: [] };
  }
  const side = kamino.accounts.collateral;
  const mint = side.reserve.liquidityMint;
  const redeemable = kaminoRedeemable(side.reserve, kamino.collateral);
  return {
    steps: [
      {
        phase: "collateral",
        tries: [
          {
            units: [
              {
                label: `withdraw_collateral: all of it, about ${tokens(redeemable, mint)}; klend then closes the obligation`,
                instructions: [
                  ...creates(reading, [{ address: side.tokenAccount, mint }]),
                  withdrawCollateralInstruction({
                    owner: reading.owner,
                    account: reading.address,
                    kamino: kamino.accounts,
                    collateralAmount: ALL,
                  }),
                ],
              },
            ],
          },
        ],
      },
    ],
    end: waiting("the collateral is still on Kamino"),
  };
}

function tokenAccounts(reading: Reading): Found {
  const owner = { owner: reading.owner, account: reading.address };
  const units: Unit[] = [];
  for (const held of reading.tokens) {
    // Tokens of other mints stay, and so does wrapped SOL: anyone may send them, and moving
    // them costs the owner a token account each (ADR 0013, "Alternatives").
    if (!reading.venueMints.has(held.mint) || held.native || held.state !== INITIALIZED) {
      continue;
    }
    const instructions: Instruction[] = [];
    const parts: string[] = [];
    if (held.amount > 0n) {
      const wallet = reading.wallet.tokens.get(held.mint);
      if (wallet === undefined) {
        continue;
      }
      if (wallet.amount === null) {
        instructions.push(
          createTokenAccountInstruction({
            payer: reading.owner,
            owner: reading.owner,
            mint: held.mint,
            tokenAccount: wallet.address,
          }),
        );
      }
      instructions.push(
        withdrawTokensInstruction({
          ...owner,
          source: held.address,
          destination: wallet.address,
          amount: ALL,
        }),
      );
      parts.push(`withdraw_tokens: ${tokens(held.amount, held.mint)} to your wallet`);
    }
    if (held.closeAuthority === null || held.closeAuthority === reading.address) {
      instructions.push(closeTokenAccountInstruction({ ...owner, tokenAccount: held.address }));
      parts.push(`close_token_account: ${held.address}, its rent to you`);
    }
    if (instructions.length > 0) {
      units.push({ label: parts.join(", then "), instructions });
    }
  }
  if (reading.lamports > reading.rent) {
    units.push({
      label: `withdraw_lamports: ${sol(reading.lamports - reading.rent)} above the account's rent, to you`,
      instructions: [withdrawLamportsInstruction(owner)],
    });
  }
  return units.length === 0
    ? { steps: [] }
    : {
        steps: [{ phase: "tokens", tries: [{ units }] }],
        end: waiting("the account's tokens are not all out yet"),
      };
}

/** What the account's token account at `address` holds; zero if there is none. */
export function balance(reading: Reading, address: Address): bigint {
  return reading.tokens.find((held) => held.address === address)?.amount ?? 0n;
}

/** The slippage a reduction allows, in basis points. */
export function slippageOf(reading: Reading, options: PlanOptions): number {
  const own = reading.account.settings.maxSlippage;
  return options.slippage ?? (own > 0 ? own : DEFAULT_SLIPPAGE);
}

/**
 * `CreateIdempotent` for each of the account's associated token accounts in `needed` that does
 * not exist: the owner may have closed it, and anyone may create it again. The owner pays the
 * rent, and gets it back when close-all closes it.
 */
function creates(
  reading: Reading,
  needed: readonly { readonly address: Address; readonly mint: Address }[],
): Instruction[] {
  const existing = new Set(reading.tokens.map((held) => held.address));
  const made: Instruction[] = [];
  for (const { address, mint } of needed) {
    if (!existing.has(address)) {
      existing.add(address);
      made.push(
        createTokenAccountInstruction({
          payer: reading.owner,
          owner: reading.address,
          mint,
          tokenAccount: address,
        }),
      );
    }
  }
  return made;
}
