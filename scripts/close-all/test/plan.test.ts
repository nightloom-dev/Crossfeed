import { JLP_MINT, PHOENIX_USDC_MINT, USDC_MINT, uncrossCrankInstruction } from "@ballast/sdk";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SLIPPAGE,
  MAX_UNCROSS,
  MAX_UNFILLED,
  PAYOUT_WINDOW_SLOTS,
  type Plan,
  plan,
  reductionLimit,
  SLOT_MS,
  type Step,
  slippageOf,
} from "../src/plan.js";
import { ACTIVE, FROZEN, KEY, TRADER } from "./fake.js";
import { reading, type Scene, scene } from "./harness.js";

/** The labels of a plan's steps, try by try. */
const labels = (planned: Plan) =>
  planned.steps.map((step) => step.tries.map((attempt) => attempt.units.map((unit) => unit.label)));
const phases = (planned: Plan) => planned.steps.map((step) => step.phase);
const only = (planned: Plan): Step => {
  const [step] = planned.steps;
  if (step === undefined || planned.steps.length !== 1) {
    throw new Error(`expected one step, got ${planned.steps.length}`);
  }
  return step;
};
const planOf = async (s: Scene, options: Parameters<typeof plan>[1] = {}) =>
  plan(await reading(s), options);

describe("a reduction's worst price", () => {
  it("is the index worsened by the slippage, a sell's rounded up and a buy's down", () => {
    expect(reductionLimit("sell", 150_000n, 100)).toBe(148_500n);
    expect(reductionLimit("sell", 150_001n, 100)).toBe(148_501n);
    expect(reductionLimit("buy", 150_001n, 100)).toBe(151_501n);
    expect(reductionLimit("buy", 150_000n, 0)).toBe(150_000n);
  });

  it("never passes the largest u64 for a buy", () => {
    expect(reductionLimit("buy", 0xffff_ffff_ffff_ffffn, 1_000)).toBe(0xffff_ffff_ffff_ffffn);
  });

  it("allows the account's own slippage, or the option's, or a default when the account's is zero", async () => {
    const own = await reading(await scene({ maxSlippage: 250 }));
    expect(slippageOf(own, {})).toBe(250);
    expect(slippageOf(own, { slippage: 40 })).toBe(40);
    expect(slippageOf(await reading(await scene({ maxSlippage: 0 })), {})).toBe(DEFAULT_SLIPPAGE);
  });
});

describe("the order of close-all", () => {
  it("goes positions first, and nothing after while they are open", async () => {
    const planned = await planOf(
      await scene({
        kamino: { collateral: 1_000n, debt: 10n },
        phoenix: { collateral: 5_000_000n, positions: [{ assetId: 0, baseLots: 100n }] },
        balances: { usdc: 1_000_000n },
      }),
    );
    expect(phases(planned)).toEqual(["positions"]);
    expect(planned.end).toEqual({ kind: "wait", reason: "positions are still open", ms: 5_000 });
  });

  it("then margin, then the debt, then the collateral, then the tokens", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 10_000n },
      phoenix: { collateral: 5_000_000n },
      balances: { usdc: 2_000_000n },
    });
    expect(phases(await planOf(s))).toEqual(["margin"]);
    s.chain.trader().collateral = 0n;
    expect(phases(await planOf(s))).toEqual(["debt"]);
    const repaid = await scene({
      kamino: { collateral: 1_000_000n, debt: 0n },
      phoenix: { collateral: 0n },
    });
    expect(phases(await planOf(repaid))).toEqual(["collateral"]);
    const empty = await scene({ kamino: null, phoenix: { collateral: 0n } });
    expect(phases(await planOf(empty))).toEqual(["tokens"]);
  });

  it("is done when nothing is left: no token account and no SOL above rent", async () => {
    const s = await scene({ kamino: false, phoenix: false, closed: ["usdc", "wrapped", "jlp"] });
    expect(await planOf(s)).toEqual({ steps: [], end: { kind: "done" } });
  });
});

describe("positions", () => {
  const twoMarkets = (
    positions: ReadonlyArray<{ assetId: number; baseLots: bigint; orders?: boolean }>,
  ) => scene({ phoenix: { collateral: 1_000_000n, markets: [0, 1], positions } });

  it("closes a long by selling it all and a short by buying it all, in one transaction where they fit", async () => {
    const step = only(
      await planOf(
        await twoMarkets([
          { assetId: 0, baseLots: 300n },
          { assetId: 1, baseLots: -7n },
        ]),
      ),
    );
    expect(step.phase).toBe("positions");
    expect(step.tries).toHaveLength(1);
    expect(step.tries[0]?.units.map((unit) => [unit.label, unit.market])).toEqual([
      [
        "reduce_position: sell 300 base lots of asset 0, the whole position, at 148500 ticks or better",
        { assetId: 0, action: "reduce" },
      ],
      [
        "reduce_position: buy 7 base lots of asset 1, the whole position, at 151500 ticks or better",
        { assetId: 1, action: "reduce" },
      ],
    ]);
  });

  it("cancels the orders of a market without a position, once", async () => {
    const s = await twoMarkets([{ assetId: 1, baseLots: 0n, orders: true }]);
    expect(labels(await planOf(s))).toEqual([[["cancel_orders: the orders on asset 1"]]]);
    expect(only(await planOf(s)).tries[0]?.units[0]?.market).toEqual({
      assetId: 1,
      action: "cancel",
    });
    // Hawkeye's flag that outlives a cancellation that landed is no order.
    const after = await planOf(s, { cancelled: new Set([1]) });
    expect(phases(after)).toEqual(["margin"]);
  });

  it("waits for an index price that is fresh, as the program would", async () => {
    const s = await twoMarkets([{ assetId: 0, baseLots: 300n }]);
    const market = s.chain.markets.get(0);
    if (market === undefined) {
      throw new Error("no market");
    }
    market.indexSlot = s.chain.slot - 51n;
    expect(await planOf(s)).toEqual({
      steps: [],
      end: {
        kind: "wait",
        reason: "the index price of asset 0 is not fresh: its reduction waits for one",
        ms: 5_000,
      },
    });
    market.indexSlot = null;
    market.index = 0n;
    expect((await planOf(s)).end.kind).toBe("wait");
  });

  it("reduces where it can while another market waits for its price", async () => {
    const s = await twoMarkets([
      { assetId: 0, baseLots: 300n },
      { assetId: 1, baseLots: 5n },
    ]);
    const stale = s.chain.markets.get(1);
    if (stale === undefined) {
      throw new Error("no market");
    }
    stale.index = 0n;
    const planned = await planOf(s);
    expect(labels(planned)).toEqual([
      [
        [
          "reduce_position: sell 300 base lots of asset 0, the whole position, at 148500 ticks or better",
        ],
      ],
    ]);
    expect(planned.end).toMatchObject({ kind: "wait", reason: expect.stringContaining("asset 1") });
  });

  it("stops after reductions that fill nothing, for the owner to widen the slippage", async () => {
    const s = await twoMarkets([{ assetId: 0, baseLots: -300n }]);
    const planned = await planOf(s, { unfilled: new Map([[0, MAX_UNFILLED]]) });
    expect(planned.steps).toEqual([]);
    expect(planned.end).toEqual({
      kind: "stop",
      reason:
        "3 reductions in a row of the position in asset 0 filled nothing: the book holds no ask within 100 basis points of the index price. Run again later, or with a wider --slippage",
    });
    expect((await planOf(s, { unfilled: new Map([[0, MAX_UNFILLED - 1]]) })).steps).toHaveLength(1);
  });

  it("goes on with the other markets while one fills nothing, and stops for the owner after them", async () => {
    const s = await twoMarkets([
      { assetId: 0, baseLots: -300n },
      { assetId: 1, baseLots: 5n },
    ]);
    const stuck =
      "3 reductions in a row of the position in asset 0 filled nothing: the book holds no ask within 100 basis points of the index price";
    const planned = await planOf(s, { unfilled: new Map([[0, MAX_UNFILLED]]) });
    expect(labels(planned)).toEqual([
      [
        [
          "reduce_position: sell 5 base lots of asset 1, the whole position, at 148500 ticks or better",
        ],
      ],
    ]);
    expect(planned.end).toEqual({
      kind: "stop",
      reason: `${stuck}. Run again later, or with a wider --slippage`,
    });
    // A market that waits for its price is waited for first.
    const stale = s.chain.markets.get(1);
    if (stale === undefined) {
      throw new Error("no market");
    }
    stale.index = 0n;
    expect(await planOf(s, { unfilled: new Map([[0, MAX_UNFILLED]]) })).toEqual({
      steps: [],
      end: {
        kind: "wait",
        reason: `the index price of asset 1 is not fresh: its reduction waits for one; ${stuck}`,
        ms: 5_000,
      },
    });
  });

  it("gives each reduction its market's uncross crank for when it runs out of compute, and a cancellation none (T-87)", async () => {
    const s = await twoMarkets([
      { assetId: 0, baseLots: 300n },
      { assetId: 1, baseLots: 0n, orders: true },
    ]);
    const [reduce, cancel] = only(await planOf(s)).tries[0]?.units ?? [];
    const market = s.chain.markets.get(0);
    if (market === undefined) {
      throw new Error("no market");
    }
    expect(reduce?.uncross).toEqual({
      label:
        "Phoenix's uncross crank on asset 0: match up to 32 of the crossed orders on its book, which leave the reduction of the position short of compute; anyone may send it, and it moves nothing of the account's",
      instructions: [uncrossCrankInstruction(market)],
      market: { assetId: 0, action: "uncross" },
    });
    expect(cancel?.market?.action).toBe("cancel");
    expect(cancel?.uncross).toBeUndefined();
  });

  it(`stops for the owner after ${MAX_UNCROSS} uncross cranks in a row on a market, while the others close`, async () => {
    const s = await twoMarkets([
      { assetId: 0, baseLots: 300n },
      { assetId: 1, baseLots: -7n },
    ]);
    const crossed =
      "the reduction of the position in asset 0 ran out of compute before each of 16 uncross cranks in a row on its book, each matching up to 32 crossed orders: the book holds more of them than close-all clears in one run, or the reduction runs out for another reason";
    const planned = await planOf(s, { uncrossed: new Map([[0, MAX_UNCROSS]]) });
    expect(labels(planned)).toEqual([
      [
        [
          "reduce_position: buy 7 base lots of asset 1, the whole position, at 151500 ticks or better",
        ],
      ],
    ]);
    expect(planned.end).toEqual({ kind: "stop", reason: `${crossed}. Run again later` });
    // One crank fewer, and the reduction goes with its crank.
    const before = await planOf(s, { uncrossed: new Map([[0, MAX_UNCROSS - 1]]) });
    expect(only(before).tries[0]?.units[0]?.uncross?.market).toEqual({
      assetId: 0,
      action: "uncross",
    });
    // A slippage may help a book that fills nothing, and not one that is crossed.
    const both = await planOf(s, {
      uncrossed: new Map([[0, MAX_UNCROSS]]),
      unfilled: new Map([[1, MAX_UNFILLED]]),
    });
    expect(both).toEqual({
      steps: [],
      end: {
        kind: "stop",
        reason: `${crossed}; 3 reductions in a row of the position in asset 1 filled nothing: the book holds no ask within 100 basis points of the index price. Run again later, or with a wider --slippage`,
      },
    });
  });

  it("stops for a position in a market the account does not pin, which nothing here can close", async () => {
    const s = await scene({
      phoenix: {
        collateral: 1_000_000n,
        markets: [0],
        positions: [
          { assetId: 0, baseLots: 300n },
          { assetId: 3, baseLots: 10n },
        ],
      },
    });
    expect(await planOf(s)).toEqual({
      steps: [],
      end: {
        kind: "stop",
        reason:
          "Phoenix counts 2 markets where the trader account has a position or orders, and the account pins 1 of them: the rest are in markets it does not pin, which neither close-all nor the program can close (UnpinnedPosition)",
      },
    });
    s.chain.position(0).baseLots = 0n;
    expect((await planOf(s)).end).toMatchObject({
      kind: "stop",
      reason: expect.stringMatching(
        /^Phoenix counts 1 market where the trader account has a position or orders, and the account pins none of them: /,
      ),
    });
  });

  it("prices with the slippage the option gives", async () => {
    const s = await twoMarkets([{ assetId: 0, baseLots: 1n }]);
    expect(labels(await planOf(s, { slippage: 1_000 }))[0]?.[0]?.[0]).toContain(
      "at 135000 ticks or better",
    );
  });
});

describe("margin", () => {
  it("unwraps wrapped USDC wherever the account holds it, naming each account", async () => {
    const s = await scene({ phoenix: { collateral: 0n }, balances: { wrapped: 5_000_000n } });
    const decoy = KEY(77);
    s.chain.token(decoy, s.opened.address, PHOENIX_USDC_MINT, 1_000_000n);
    const planned = await planOf(s);
    const [claims] = labels(planned)[0] ?? [];
    // The RPC lists the account's token accounts in no set order; each is claimed once.
    expect([...(claims ?? [])].sort()).toEqual(
      [
        "claim_margin: unwrap 5.000000 Phoenix's wrapped USDC into the account's USDC",
        `claim_margin: unwrap 1.000000 Phoenix's wrapped USDC from ${decoy} into the account's USDC`,
      ].sort(),
    );
    expect(planned.end.kind).toBe("wait");
  });

  it("cranks the owner's own request and unwraps it, expecting the USDC to arrive", async () => {
    const s = await scene({ phoenix: { collateral: 9_000_000n }, balances: { usdc: 1_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    const step = only(await planOf(s));
    expect(step.tries).toEqual([
      {
        units: [
          expect.objectContaining({
            label:
              "Phoenix's crank for your withdrawal of 4.000000 USDC, then claim_margin: unwrap the payout",
          }),
        ],
        expect: { account: s.opened.usdc, atLeast: 4_001_000n },
        notYet: ["ZeroAmount"],
      },
    ]);
  });

  it("replaces a request the crank cannot pay with its fee from the margin", async () => {
    const s = await scene({ phoenix: { collateral: 4_000_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    const planned = await planOf(s);
    expect(labels(planned)).toEqual([
      [
        [
          "withdraw_margin: replace your request of 4.000000 USDC, which Phoenix's crank cannot pay with its fee of 0.050000 USDC from the margin of 4.000000 USDC, with one of 3.950000 USDC",
        ],
      ],
    ]);
    expect(only(planned).tries[0]?.expect).toBeUndefined();
    expect(planned.end).toEqual({
      kind: "wait",
      reason:
        "Phoenix's queue holds your withdrawal of 4.000000 USDC, which its crank cannot pay with its fee",
      ms: 5_000,
    });
    // No more than the fee is left: nothing could replace it, and close-all goes on.
    const dust = await scene({
      kamino: { collateral: 1_000_000n, debt: 0n },
      phoenix: { collateral: 40_000n },
    });
    dust.chain.world.queue = [{ trader: TRADER, amount: 40_000n, state: ACTIVE }];
    expect(phases(await planOf(dust))).toEqual(["collateral"]);
  });

  it("withdraws all that is withdrawable at once, or, failing that, less the queue's fee", async () => {
    const s = await scene({ phoenix: { collateral: 9_000_000n }, balances: { usdc: 1_000n } });
    const planned = await planOf(s);
    const [atOnce, queued] = only(planned).tries;
    expect(atOnce?.units.map((unit) => unit.label)).toEqual([
      "withdraw_margin: 9.000000 USDC from Phoenix, paid at once",
    ]);
    expect(atOnce?.expect).toEqual({ account: s.opened.usdc, atLeast: 9_001_000n });
    expect(queued?.units.map((unit) => unit.label)).toEqual([
      "withdraw_margin: ask Phoenix for 8.950000 USDC, its queue's fee of 0.050000 USDC left for the crank that pays it",
    ]);
    expect(queued?.expect).toBeUndefined();
    expect(planned.end).toMatchObject({ kind: "wait" });
  });

  it("tries dust no larger than the queue's fee at once only, and goes on without it", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 0n },
      phoenix: { collateral: 50_000n },
    });
    const planned = await planOf(s);
    expect(phases(planned)).toEqual(["margin", "collateral"]);
    expect(planned.steps[0]?.tries).toHaveLength(1);
    expect(planned.steps[0]?.optional).toBe(true);
    expect(planned.steps[1]?.optional).toBeUndefined();
  });
});

describe("the debt", () => {
  const owing = (usdc: bigint, wallet: bigint | null = 0n) =>
    scene({
      kamino: { collateral: 1_000_000n, debt: 10_000_000n },
      phoenix: false,
      balances: { usdc },
      wallet: { usdc: wallet },
    });

  it("repays all of it when the account holds the debt and the interest until it lands", async () => {
    expect(labels(await planOf(await owing(10_001_001n)))).toEqual([
      [["repay: all of the debt, 10.000000 USDC and the interest until it lands"]],
    ]);
  });

  it("asks the owner about a top-up when it holds less", async () => {
    expect(await planOf(await owing(9_000_000n, 3n))).toEqual({
      steps: [],
      end: {
        kind: "topUp",
        mint: USDC_MINT,
        debt: 10_000_000n,
        held: 9_000_000n,
        shortfall: 1_001_001n,
        wallet: 3n,
      },
    });
  });

  it("first tries to repay all of it with what the account holds, when that covers the debt but not the allowance", async () => {
    const planned = await planOf(await owing(10_000_500n, 3n));
    expect(planned.steps).toHaveLength(1);
    expect(planned.steps[0]).toMatchObject({ phase: "debt", optional: true });
    expect(labels(planned)).toEqual([
      [
        [
          "repay: all of the debt, 10.000000 USDC, from the 10.000500 USDC the account holds: enough unless the interest since klend last refreshed it is more than 0.000500 USDC",
        ],
      ],
    ]);
    expect(planned.end).toMatchObject({ kind: "topUp", held: 10_000_500n, shortfall: 501n });
    // Before a top-up, and before repaying only what it holds.
    const s = await owing(10_000_500n, 50_000_000n);
    for (const topUp of [true, false]) {
      const either = await planOf(s, { topUp });
      expect(phases(either)).toEqual(["debt", "debt"]);
      expect(either.steps.map((step) => step.optional)).toEqual([true, undefined]);
    }
    // With the debt and the allowance in hand, it is no try.
    expect(only(await planOf(await owing(10_001_001n))).optional).toBeUndefined();
  });

  it("with a top-up, sends the shortfall from the owner's wallet and repays all in one transaction", async () => {
    const s = await owing(4_000_000n, 50_000_000n);
    const step = only(await planOf(s, { topUp: true }));
    expect(step.tries[0]?.units.map((unit) => unit.label)).toEqual([
      "send 6.001001 USDC from your wallet to the account, then repay: all of the debt, 10.000000 USDC",
    ]);
  });

  it("with a top-up the wallet cannot make, stops", async () => {
    for (const wallet of [6_001_000n, null]) {
      const planned = await planOf(await owing(4_000_000n, wallet), { topUp: true });
      expect(planned.steps).toEqual([]);
      expect(planned.end).toMatchObject({
        kind: "stop",
        reason: expect.stringContaining("short of the 6.001001 USDC more"),
      });
    }
  });

  it("without a top-up, repays what the account holds, then stops", async () => {
    expect(labels(await planOf(await owing(4_000_000n), { topUp: false }))).toEqual([
      [["repay: 4.000000 USDC, all the account holds, of its debt of 10.000000 USDC"]],
    ]);
    const nothing = await planOf(await owing(0n), { topUp: false });
    expect(nothing.end).toMatchObject({
      kind: "stop",
      reason: expect.stringContaining("or run again with --top-up"),
    });
  });

  it("counts the interest the reserve accrued since the obligation's last refresh", async () => {
    const s = await owing(0n);
    s.chain.accrue(25n);
    expect((await planOf(s)).end).toMatchObject({ kind: "topUp", debt: 10_025_000n });
  });
});

describe("the collateral", () => {
  it("withdraws all of it once there is no debt, creating its token account if closed", async () => {
    const s = await scene({
      kamino: { collateral: 2_000_000n, debt: 0n },
      phoenix: false,
      closed: ["jlp"],
    });
    const step = only(await planOf(s));
    expect(step.tries[0]?.units[0]?.label).toBe(
      "withdraw_collateral: all of it, about 2.100000 JLP; klend then closes the obligation",
    );
    expect(step.tries[0]?.units[0]?.instructions).toHaveLength(2);
  });

  it("leaves an obligation klend closed alone", async () => {
    const planned = await planOf(await scene({ kamino: null, phoenix: false, balances: {} }));
    expect(phases(planned)).toEqual(["tokens"]);
  });
});

describe("the tokens", () => {
  it("sends the venues' tokens to the owner's wallet and closes the accounts, then the SOL above rent", async () => {
    const s = await scene({
      kamino: null,
      phoenix: false,
      balances: { usdc: 3n, jlp: 4n },
      extraLamports: 1_000n,
    });
    const step = only(await planOf(s));
    expect(step.tries[0]?.units.map((unit) => unit.label)).toEqual(
      expect.arrayContaining([
        `withdraw_tokens: 0.000003 USDC to your wallet, then close_token_account: ${s.opened.usdc}, its rent to you`,
        `withdraw_tokens: 0.000004 JLP to your wallet, then close_token_account: ${s.opened.jlp}, its rent to you`,
        `close_token_account: ${s.opened.wrapped}, its rent to you`,
        "withdraw_lamports: 0.000001000 SOL above the account's rent, to you",
      ]),
    );
    // The owner has no JLP account yet: it is created in the same unit, the owner paying.
    const jlp = step.tries[0]?.units.find((unit) => unit.label.includes("JLP"));
    expect(jlp?.instructions).toHaveLength(3);
  });

  it("leaves tokens of other mints, wrapped SOL, frozen accounts, and accounts another may close", async () => {
    const s = await scene({ kamino: null, phoenix: false, closed: ["usdc", "wrapped", "jlp"] });
    const { address } = s.opened;
    s.chain.token(KEY(80), address, KEY(90), 5n);
    s.chain.token(KEY(81), address, KEY(91), 0n, { native: 1_000_000n });
    s.chain.token(KEY(82), address, USDC_MINT, 7n, { state: FROZEN });
    s.chain.token(KEY(83), address, JLP_MINT, 9n, { closeAuthority: KEY(99) });
    const step = only(await planOf(s));
    expect(step.tries[0]?.units.map((unit) => unit.label)).toEqual([
      "withdraw_tokens: 0.000009 JLP to your wallet",
    ]);
  });
});

describe("the autopilot's withdrawal", () => {
  const recorded = (
    extra: Partial<Parameters<typeof scene>[0]> = {},
    withdrawal: { amount: bigint; slot: bigint; unpaidSince?: bigint } = {
      amount: 3_000_000n,
      slot: 49_000n,
    },
  ) =>
    scene({
      kamino: { collateral: 1_000_000n, debt: 5_000_000n },
      phoenix: { collateral: 9_000_000n },
      withdrawal,
      ...extra,
    });

  it("cranks the queued request alone, before anything else, expecting its payout in the account", async () => {
    const s = await recorded({ balances: { wrapped: 5n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 3_000_000n, state: ACTIVE }];
    const planned = await planOf(s);
    expect(phases(planned)).toEqual(["autopilot"]);
    expect(planned.steps[0]?.tries).toEqual([
      {
        units: [
          expect.objectContaining({
            label:
              "Phoenix's crank for the autopilot's withdrawal of 3.000000 USDC, paid into the account's wrapped USDC for finish_withdrawal",
          }),
        ],
        expect: { account: s.opened.wrapped, atLeast: 3_000_005n },
      },
    ]);
    expect(planned.end).toMatchObject({
      kind: "wait",
      reason:
        "Phoenix's queue holds the autopilot's withdrawal of 3.000000 USDC, and its crank cannot pay it yet",
    });
  });

  it("lets positions close while it waits, and nothing else", async () => {
    const s = await recorded({
      phoenix: { collateral: 9_000_000n, positions: [{ assetId: 0, baseLots: 10n }] },
    });
    expect(phases(await planOf(s))).toEqual(["autopilot", "positions"]);
  });

  it("finishes from whichever of the account's token accounts holds the payout", async () => {
    const s = await recorded({ balances: { wrapped: 3_000_000n } });
    expect(labels(await planOf(s))[0]?.[0]).toEqual([
      "finish_withdrawal: unwrap the autopilot's payout of 3.000000 USDC and repay the debt with it",
    ]);
    const decoyed = await recorded();
    decoyed.chain.token(KEY(77), decoyed.opened.address, PHOENIX_USDC_MINT, 3_000_000n);
    expect(labels(await planOf(decoyed))[0]?.[0]).toEqual([
      `finish_withdrawal: unwrap the autopilot's payout of 3.000000 USDC from ${KEY(77)} and repay the debt with it`,
    ]);
  });

  it("notes a payout that is not there, and waits out the window before clearing it", async () => {
    const s = await recorded();
    const first = await planOf(s);
    expect(labels(first)[0]?.[0]).toEqual([
      "finish_withdrawal: note that the autopilot's payout of 3.000000 USDC is not in the account; its record clears 150 slots later",
    ]);
    expect(first.steps[0]?.tries[0]?.notYet).toEqual(["PayoutNotFound", "WithdrawalNotPaid"]);
    expect(first.end).toMatchObject({ ms: Number(PAYOUT_WINDOW_SLOTS) * SLOT_MS });
    const noted = await recorded(
      {},
      { amount: 3_000_000n, slot: 49_000n, unpaidSince: s.chain.slot - 100n },
    );
    const later = await planOf(noted);
    expect(labels(later)[0]?.[0]).toEqual([
      "finish_withdrawal: clear the record of the autopilot's payout of 3.000000 USDC, which never came",
    ]);
    expect(later.end).toMatchObject({ ms: 50 * SLOT_MS });
    const past = await recorded({}, { amount: 1n, slot: 1n, unpaidSince: 1n });
    expect((await planOf(past)).end).toMatchObject({ ms: 2_000 });
  });

  it("creates the token accounts finish_withdrawal needs as a unit of their own, which may go alone", async () => {
    const s = await recorded({ closed: ["usdc"] });
    const [attempt] = only(await planOf(s)).tries;
    expect(attempt?.units.map((unit) => [unit.label, unit.instructions.length])).toEqual([
      [
        "create the account's token account finish_withdrawal pays into, the rent from your wallet until close-all closes it",
        1,
      ],
      [
        "finish_withdrawal: note that the autopilot's payout of 3.000000 USDC is not in the account; its record clears 150 slots later",
        1,
      ],
    ]);
  });

  it("says why positions cannot close while it waits", async () => {
    const s = await recorded({
      phoenix: { collateral: 9_000_000n, positions: [{ assetId: 0, baseLots: 10n }] },
    });
    s.chain.world.queue = [{ trader: TRADER, amount: 3_000_000n, state: ACTIVE }];
    const planned = await planOf(s, { unfilled: new Map([[0, MAX_UNFILLED]]) });
    expect(phases(planned)).toEqual(["autopilot"]);
    expect(planned.end).toMatchObject({
      kind: "wait",
      reason:
        "Phoenix's queue holds the autopilot's withdrawal of 3.000000 USDC, and its crank cannot pay it yet; meanwhile, 3 reductions in a row of the position in asset 0 filled nothing: the book holds no bid within 100 basis points of the index price. Run again later, or with a wider --slippage",
    });
  });

  it("stops for a record beside a venue that is not open, which the program never leaves", async () => {
    const planned = await planOf(await recorded({ kamino: false }));
    expect(planned).toMatchObject({ steps: [], end: { kind: "stop" } });
  });
});
