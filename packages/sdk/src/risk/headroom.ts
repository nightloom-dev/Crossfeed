/**
 * Headroom and "what if": how far crypto can move before the portfolio is at risk, and
 * what happens on the way (`docs/ux/risk-visualization.md`, «Запас хода»).
 *
 * - **Each venue alone** — the move at which the venue liquidates if nobody acts.
 *   Kamino liquidates when crypto falls, Phoenix when it rises.
 * - **With Ballast** — the move up to which the autopilot keeps both venues safe by
 *   moving money alone. Past it a transfer is not enough: the autopilot reduces
 *   positions or needs help, which the account's health shows as «Опасно». The price
 *   walks there in small steps, and the autopilot checks at every step, as it does
 *   every minute while prices move. In the other modes the autopilot does not act, so
 *   the portfolio's headroom is where the first venue liquidates.
 *
 * All three coins move together by the same share: `headroom.assumption.note`.
 */
import type { Action, Settings } from "@ballast/math";
import { type Account, kaminoLiquidatable, netValue, phoenixLiquidatable } from "./account.js";
import { type Jlp, movePrices, type Prices } from "./market.js";
import { BPS } from "./num.js";
import { type Event, isDanger, type Rule, step } from "./run.js";

/** The search range in basis points: a move past ±90% reads as "more than 90%". */
export const RANGE = 9_000;

/** The walk's step: 0.25%. The autopilot checks every minute, which a gradual move allows. */
export const WALK_STEP = 25;

/** "What if" values are on a 1% grid. */
export const WHAT_IF_STEP = 100;

/** A venue. */
export type Venue = "kamino" | "phoenix";

/**
 * Moves in signed basis points: `+4 525` is a 45.25% rise, `−5 800` a 58% fall. `null`
 * means nothing happens within the search range.
 */
export interface Headroom {
  /** With Ballast: the rise at which a transfer is no longer enough. */
  readonly up: number | null;
  /** With Ballast: the fall at which a transfer is no longer enough. */
  readonly down: number | null;
  /** Kamino alone: the fall at which it liquidates. */
  readonly kamino: number | null;
  /** Phoenix alone: the rise at which it liquidates. */
  readonly phoenix: number | null;
}

/** All the autopilot's actions of one kind on the way to a move. */
export type ActionTotal =
  | {
      readonly kind: "topUpTrading" | "repayLending" | "returnExcess";
      readonly count: number;
      /** Money moved, in micro-dollars. */
      readonly amount: bigint;
    }
  | {
      readonly kind: "reduceTrading";
      readonly count: number;
      /** Share of the hedge closed in all, in basis points. */
      readonly fraction: number;
    }
  | {
      readonly kind: "reduceLending";
      readonly count: number;
      /** Collateral sold, in micro-dollars. */
      readonly collateral: bigint;
    }
  | { readonly kind: "noRemedy"; readonly count: number };

/** What a move of crypto prices would do, with the autopilot acting on the way. */
export interface WhatIf {
  /** The move, in basis points. */
  readonly move: number;
  /** Net value after the move. */
  readonly netValue: bigint;
  /** The autopilot's actions on the way, by kind, in the order they first happen. */
  readonly actions: readonly ActionTotal[];
  /** Past the headroom with Ballast: the portfolio is at risk even with the autopilot. */
  readonly beyond: boolean;
  /** Venues that liquidated on the way even with Ballast. */
  readonly liquidated: readonly Venue[];
  /** Venues that would have liquidated on the way without Ballast. */
  readonly alone: readonly Venue[];
}

/** Headroom and the "what if" grid for an account at `prices`. */
export interface RiskMap {
  readonly headroom: Headroom;
  /** From −90% to +90% in steps of 1%, in order. */
  readonly whatIf: readonly WhatIf[];
}

/** Each venue's headroom on its own: where it liquidates if nobody acts. */
export function aloneHeadroom(
  account: Account,
  jlp: Jlp,
  prices: Prices,
): Pick<Headroom, "kamino" | "phoenix"> {
  return {
    kamino: firstMove(-1, (move) => kaminoLiquidatable(account, jlp, movePrices(prices, move))),
    phoenix: firstMove(1, (move) => phoenixLiquidatable(account, movePrices(prices, move))),
  };
}

/**
 * Headroom and "what if" for `account` at `prices` under `settings`. Pass the account
 * as it will be once the autopilot's current action lands: the headroom starts there.
 */
export function riskMap(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  rule: Rule,
  settings: Settings,
): RiskMap {
  const settled = account;
  const alone = aloneHeadroom(settled, jlp, prices);
  const isAlone = (move: number): Venue[] => [
    ...(alone.kamino !== null && move <= alone.kamino ? (["kamino"] as const) : []),
    ...(alone.phoenix !== null && move >= alone.phoenix ? (["phoenix"] as const) : []),
  ];
  const up = walk(settled, jlp, prices, rule, settings, 1, isAlone);
  const down = walk(settled, jlp, prices, rule, settings, -1, isAlone);
  // Without the autopilot acting, the portfolio's headroom is exactly the venues' own.
  const headroom: Headroom =
    settings.mode === "protect"
      ? { up: up.danger, down: down.danger, ...alone }
      : { up: alone.phoenix, down: alone.kamino, ...alone };
  const isBeyond = (move: number): boolean =>
    (headroom.up !== null && move >= headroom.up) ||
    (headroom.down !== null && move <= headroom.down);
  const now: WhatIf = {
    move: 0,
    netValue: netValue(settled, jlp, prices),
    actions: [],
    beyond: isBeyond(0),
    liquidated: [],
    alone: isAlone(0),
  };
  const points = [...down.points.reverse(), now, ...up.points];
  return { headroom, whatIf: points.map((point) => ({ ...point, beyond: isBeyond(point.move) })) };
}

/** Walks the price from `prices` in one direction to the edge of the range. */
function walk(
  account: Account,
  jlp: Jlp,
  prices: Prices,
  rule: Rule,
  settings: Settings,
  direction: 1 | -1,
  isAlone: (move: number) => Venue[],
): { readonly danger: number | null; readonly points: WhatIf[] } {
  const totals = new Totals();
  const liquidated = new Set<Venue>();
  const points: WhatIf[] = [];
  let current = account;
  let danger: number | null = null;
  for (let distance = WALK_STEP; distance <= RANGE; distance += WALK_STEP) {
    const move = direction * distance;
    const at = movePrices(prices, move);
    const done = step(current, jlp, at, rule, settings);
    current = done.account;
    for (const event of done.events) {
      totals.add(event);
      if (danger === null && isDanger(event)) {
        danger = move;
      }
      if (event.kind === "phoenixLiquidation") {
        liquidated.add("phoenix");
      } else if (event.kind === "kaminoLiquidation") {
        liquidated.add("kamino");
      }
    }
    if (distance % WHAT_IF_STEP === 0) {
      points.push({
        move,
        netValue: netValue(current, jlp, at),
        actions: totals.list(),
        beyond: danger !== null,
        liquidated: [...liquidated],
        alone: isAlone(move),
      });
    }
  }
  return { danger, points };
}

/**
 * The smallest move in `direction`, in whole basis points up to the range, at which
 * `happens` is true; `null` if it is not true even at the edge. `happens` must not turn
 * false again once true on the way out.
 */
export function firstMove(direction: 1 | -1, happens: (move: number) => boolean): number | null {
  if (happens(0)) {
    return 0;
  }
  if (!happens(direction * RANGE)) {
    return null;
  }
  let safe = 0;
  let unsafe = RANGE;
  while (unsafe - safe > 1) {
    const middle = Math.floor((safe + unsafe) / 2);
    if (happens(direction * middle)) {
      unsafe = middle;
    } else {
      safe = middle;
    }
  }
  return direction * unsafe;
}

/** Running totals of the autopilot's actions, by kind. */
class Totals {
  readonly #totals = new Map<Action["kind"], ActionTotal>();
  /** The share of the hedge still open, in 10^-8. */
  #hedgeLeft = 100_000_000n;

  add(event: Event): void {
    if (event.kind === "alert") {
      this.#bump("noRemedy", (total) => ({ kind: "noRemedy", count: (total?.count ?? 0) + 1 }));
      return;
    }
    if (event.kind !== "acted") {
      return;
    }
    const { action } = event;
    switch (action.kind) {
      case "topUpTrading":
      case "repayLending":
      case "returnExcess":
        this.#bump(action.kind, (total) => ({
          kind: action.kind,
          count: (total?.count ?? 0) + 1,
          amount: (total !== undefined && "amount" in total ? total.amount : 0n) + action.amount,
        }));
        return;
      case "reduceTrading": {
        this.#hedgeLeft = (this.#hedgeLeft * (BPS - BigInt(action.fraction))) / BPS;
        const closed = Number((100_000_000n - this.#hedgeLeft) / 10_000n);
        this.#bump("reduceTrading", (total) => ({
          kind: "reduceTrading",
          count: (total?.count ?? 0) + 1,
          fraction: closed,
        }));
        return;
      }
      case "reduceLending":
        this.#bump("reduceLending", (total) => ({
          kind: "reduceLending",
          count: (total?.count ?? 0) + 1,
          collateral:
            (total !== undefined && "collateral" in total ? total.collateral : 0n) +
            action.collateral,
        }));
        return;
      case "none":
      case "noRemedy":
        return;
    }
  }

  list(): readonly ActionTotal[] {
    return [...this.#totals.values()];
  }

  #bump(kind: Action["kind"], next: (total: ActionTotal | undefined) => ActionTotal): void {
    this.#totals.set(kind, next(this.#totals.get(kind)));
  }
}
