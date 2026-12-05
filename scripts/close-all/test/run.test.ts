import { JLP_MINT, PHOENIX_USDC_MINT, USDC_MINT } from "@ballast/sdk";
import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { Chain } from "../src/chain.js";
import { MAX_UNCROSS, plan } from "../src/plan.js";
import { choose, EXIT, MAX_FAILURES } from "../src/run.js";
import {
  ACCOUNT_RENT,
  ACTIVE,
  type Exhaustion,
  FROZEN,
  KEY,
  rentOf,
  TOKEN_RENT,
  TRADER,
} from "./fake.js";
import { reading, run, type Scene, scene } from "./harness.js";

const NATIVE_MINT = address("So11111111111111111111111111111111111111112");

/** What each landed transaction ran, its compute budget aside. */
const landed = ({ chain }: Scene) =>
  chain.landed.map((names) => names.filter((name) => name !== "computeBudget"));

/** How many landed instructions are `name`. */
const count = (s: Scene, name: string) =>
  landed(s)
    .flat()
    .filter((n) => n === name).length;

/** The account emptied: its token accounts closed, nothing on the venues, the mode untouched. */
function expectEmptied(s: Scene, mode = "protect") {
  const { chain, opened } = s;
  for (const ata of [opened.usdc, opened.wrapped, opened.jlp]) {
    expect(chain.stored(ata)).toBeUndefined();
  }
  expect(chain.lamports(opened.address)).toBe(ACCOUNT_RENT);
  const account = chain.account(opened.address);
  expect(account.settings.mode).toBe(mode);
  expect(account.withdrawal).toBeNull();
}

describe("close-all", () => {
  it("closes a full account in five transactions, and leaves the owner all of it", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000_000n, debt: 400_000_000n },
      phoenix: {
        collateral: 500_000_000n,
        markets: [0, 1],
        positions: [
          { assetId: 0, baseLots: -2_000n },
          { assetId: 1, baseLots: 0n, orders: true },
        ],
      },
      extraLamports: 1_000n,
    });
    const { chain, opened, signer } = s;
    const before = chain.lamports(signer.address);
    const { outcome, lines } = await run(s);

    expect(outcome).toEqual({ code: EXIT.done, reason: "nothing is left to close" });
    expect(landed(s)).toEqual([
      ["reducePosition", "cancelOrders"],
      ["withdrawMargin"],
      ["repay"],
      ["withdrawCollateral"],
      [
        "withdrawTokens",
        "closeTokenAccount",
        "closeTokenAccount",
        "createIdempotent",
        "withdrawTokens",
        "closeTokenAccount",
        "withdrawLamports",
      ],
    ]);
    // Every transaction was simulated before it was sent.
    expect(chain.simulated.length).toBeGreaterThan(chain.landed.length);

    expect(chain.position(0)).toMatchObject({ baseLots: 0n, orders: false });
    expect(chain.position(1)).toMatchObject({ baseLots: 0n, orders: false });
    expect(chain.trader().collateral).toBe(0n);
    expect(chain.obligation()).toBeNull();
    expectEmptied(s);
    // The margin, less the debt, in USDC; the collateral, redeemed, in JLP.
    expect(chain.balance(opened.ownerUsdc)).toBe(100_000_000n);
    expect(chain.balance(opened.ownerJlp)).toBe(1_050_000_000n);
    // Five fees, the owner's new JLP account, and back: three token accounts' rent, the
    // obligation's that klend sent the account, and the account's SOL above its rent.
    expect(chain.lamports(signer.address)).toBe(
      before - 5n * 5_000n - TOKEN_RENT + 3n * TOKEN_RENT + rentOf(3_344) + 1_000n,
    );

    expect(lines[0]).toBe(
      `The Ballast account ${opened.address}, of ${signer.address}, in slot 50000; its autopilot's mode: protect.`,
    );
    expect(lines).toContain(
      "  [ ] positions on Phoenix: asset 0, short 2000 base lots; asset 1, orders",
    );
    expect(lines).toContain("→ The next transaction (positions):");
    expect(lines).toContain("Nothing is left that close-all moves: everything is in your wallet.");
    expect(lines.slice(-3)).toEqual([
      `  - Phoenix's trader account ${TRADER} stays open, holding 0.029399040 SOL of rent: no instruction closes it yet`,
      `  - Kamino's user metadata ${opened.userMetadata} stays open, holding 0.008017920 SOL of rent: no instruction closes it yet`,
      `  - Kamino's farm account of the collateral ${opened.farmUserState} stays open, holding 0.007294080 SOL of rent: no instruction closes it yet`,
    ]);
  });

  it("resumes from what the chain shows after it stopped between transactions", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 0n },
      phoenix: { collateral: 2_000_000n },
    });
    const stopped = await run(s, { yes: false }, [true, false]);
    expect(stopped.outcome).toEqual({
      code: EXIT.owner,
      reason: "stopped before the transaction, as you answered; run again to resume",
    });
    expect(stopped.questions).toEqual(["Sign and send it?", "Sign and send it?"]);
    expect(landed(s)).toEqual([["withdrawMargin"]]);

    expect((await run(s)).outcome.code).toBe(EXIT.done);
    expect(landed(s).slice(1)).toEqual([
      ["withdrawCollateral"],
      expect.arrayContaining(["withdrawTokens", "withdrawLamports"]),
    ]);
    expectEmptied(s);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(2_000_000n);
  });

  it("sends nothing when the owner declines the first transaction", async () => {
    const s = await scene({ phoenix: { collateral: 2_000_000n } });
    const { outcome, questions } = await run(s, { yes: false }, [false]);
    expect(outcome.code).toBe(EXIT.owner);
    expect(questions).toEqual(["Sign and send it?"]);
    expect(s.chain.landed).toEqual([]);
    expect(s.chain.calls.get("sendTransaction")).toBeUndefined();
  });

  it("cancels orders once though Phoenix still flags them after the cancellation", async () => {
    const s = await scene({
      kamino: false,
      phoenix: {
        collateral: 1_000_000n,
        markets: [0, 1],
        positions: [{ assetId: 1, baseLots: 0n, orders: true }],
      },
    });
    s.chain.stickyOrders = true;
    expect((await run(s)).outcome.code).toBe(EXIT.done);
    expect(count(s, "cancelOrders")).toBe(1);
    expect(s.chain.position(1)).toMatchObject({ orders: false, staleFlag: true });
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(1_000_000n);
  });
});

describe("Phoenix's queue", () => {
  it("waits for the owner's queued request to be paid, then cranks and unwraps it in one transaction", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 9_000_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    s.chain.world.budget = 0n;
    const { outcome, lines } = await run(s, {}, [], () => {
      s.chain.world.budget = 10n ** 15n;
    });
    expect(outcome.code).toBe(EXIT.done);
    expect(lines).toContain(
      "… Phoenix's queue holds your withdrawal of 4.000000 USDC, and its crank cannot pay it yet: looking again in 5 s",
    );
    expect(landed(s)[0]).toEqual(["crank", "claimMargin"]);
    // The request paid, its fee taken; then the rest at once.
    expect(landed(s)[1]).toEqual(["withdrawMargin"]);
    expect(s.chain.trader().collateral).toBe(0n);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(9_000_000n - 50_000n);
    expectEmptied(s);
  });

  it("stops once it has waited as long as allowed, and says to run again", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 9_000_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    s.chain.world.budget = 0n;
    const { outcome } = await run(s, { wait: 12_000 });
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason:
        "Phoenix's queue holds your withdrawal of 4.000000 USDC, and its crank cannot pay it yet. Waited 12 s; run again later, and close-all resumes from what the chain shows",
    });
    expect(s.chain.landed).toEqual([]);
  });

  it("replaces a request the crank cannot pay with its fee, then cranks the new one", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 4_000_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(lines).toContain(
      "    - withdraw_margin: replace your request of 4.000000 USDC, which Phoenix's crank cannot pay with its fee of 0.050000 USDC from the margin of 4.000000 USDC, with one of 3.950000 USDC",
    );
    expect(landed(s).slice(0, 2)).toEqual([["withdrawMargin"], ["crank", "claimMargin"]]);
    expect(s.chain.trader().collateral).toBe(0n);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(3_950_000n);
    expectEmptied(s);
  });

  it("leaves a request it cannot pay when the margin is no more than the fee, and says so", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 40_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 40_000n, state: ACTIVE }];
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(count(s, "withdrawMargin")).toBe(0);
    expect(lines).toContain(
      "  - Phoenix's queue still holds your request of 0.040000 USDC: with the queue's fee of 0.050000 USDC it is more than the margin of 0.040000 USDC, so the crank cannot pay it, and Phoenix may drop it",
    );
  });

  it("waits out Phoenix's deposit cooldown, then withdraws the margin", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 9_000_000n } });
    // A minute of slots, as the fork set it: the keeper topped the margin up just now.
    s.chain.cooldownUntil = s.chain.slot + 150n;
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(lines).toContain(
      "… Phoenix has not taken the withdrawal of the margin: its deposit cooldown holds withdrawals for a while after a deposit: looking again in 5 s",
    );
    expect(lines.some((line) => line.startsWith("×"))).toBe(false);
    expect(s.chain.slot).toBeGreaterThanOrEqual(s.chain.cooldownUntil);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(9_000_000n);
    expectEmptied(s);
  });

  it("stops for the owner when the cooldown outlasts the wait, with nothing counted as failed", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 9_000_000n } });
    s.chain.cooldownUntil = s.chain.slot + 10_000n;
    const { outcome } = await run(s, { wait: 12_000 });
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason:
        "Phoenix has not taken the withdrawal of the margin: its deposit cooldown holds withdrawals for a while after a deposit. Waited 12 s; run again later, and close-all resumes from what the chain shows",
    });
    expect(s.chain.landed).toEqual([]);
  });

  it("waits out the cooldown before replacing a request the crank cannot pay", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 4_000_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    s.chain.cooldownUntil = s.chain.slot + 50n;
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(lines.some((line) => line.startsWith("×"))).toBe(false);
    expect(landed(s).slice(0, 2)).toEqual([["withdrawMargin"], ["crank", "claimMargin"]]);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(3_950_000n);
    expectEmptied(s);
  });

  it("goes on without dust it cannot withdraw at once, and says so once", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 0n },
      phoenix: { collateral: 50_000n },
    });
    s.chain.broken = "withdrawMargin";
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(lines.filter((line) => line.startsWith("· Not now"))).toEqual([
      '· Not now, and close-all goes on without it: {"InstructionError":[1,{"Custom":6001}]}',
    ]);
    expect(lines).toContain("    - withdraw_margin: 0.050000 USDC from Phoenix, paid at once");
    expect(lines.some((line) => line.startsWith("× "))).toBe(false);
    expect(s.chain.obligation()).toBeNull();
    expect(s.chain.trader().collateral).toBe(50_000n);
  });

  it("asks for the margin less the queue's fee when Phoenix refuses all of it at once", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 2_000_000n } });
    s.chain.immediateFee = 50_000n;
    s.chain.immediateFeeOnTop = true;
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    // Its first try failed, and the next way to take the step went.
    expect(lines.some((line) => line.startsWith("× "))).toBe(false);
    expect(landed(s)[0]).toEqual(["withdrawMargin"]);
    expect(s.chain.trader().collateral).toBe(0n);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(1_950_000n);
  });

  it("counts failures in a row only: a round that waits starts the count again", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 9_000_000n } });
    s.chain.world.queue = [{ trader: TRADER, amount: 4_000_000n, state: ACTIVE }];
    s.chain.world.budget = 0n;
    s.chain.broken = "claimMargin";
    const { outcome, lines } = await run(s, { wait: 20_000 }, [], () => {
      s.chain.broken = s.chain.broken === null ? "claimMargin" : null;
    });
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason:
        "Phoenix's queue holds your withdrawal of 4.000000 USDC, and its crank cannot pay it yet. Waited 20 s; run again later, and close-all resumes from what the chain shows",
    });
    expect(lines.filter((line) => line.startsWith("× A step would fail: "))).toHaveLength(5);
  });

  it("leaves margin no larger than the queue's fee, which only an immediate payment takes", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 50_000n } });
    s.chain.world.budget = 0n;
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(count(s, "withdrawMargin")).toBe(0);
    expect(s.chain.trader().collateral).toBe(50_000n);
    expect(lines).toContain(
      "  - 0.050000 USDC of margin stays on Phoenix: no more than the fee of its queue, it leaves only when Phoenix pays a withdrawal at once. Run again later to try",
    );
  });
});

describe("the autopilot's withdrawal", () => {
  const recorded = (unpaidSince?: bigint) =>
    scene({
      kamino: { collateral: 1_000_000n, debt: 5_000_000n },
      phoenix: { collateral: 9_000_000n },
      withdrawal: {
        amount: 3_000_000n,
        slot: 49_000n,
        ...(unpaidSince === undefined ? {} : { unpaidSince }),
      },
    });

  it("cranks the queued request, finishes the withdrawal with its payout, then closes", async () => {
    const s = await recorded();
    s.chain.world.queue = [{ trader: TRADER, amount: 3_000_000n, state: ACTIVE }];
    expect((await run(s)).outcome.code).toBe(EXIT.done);
    expect(landed(s).slice(0, 2)).toEqual([["crank"], ["finishWithdrawal"]]);
    expect(count(s, "finishWithdrawal")).toBe(1);
    expect(s.chain.obligation()).toBeNull();
    expectEmptied(s);
    // 3 of the debt repaid by the payout, 2 by the margin left, whose rest comes back.
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(9_000_000n - 50_000n - 5_000_000n);
  });

  it("fits every transaction without a lookup table, the token accounts it creates included", async () => {
    const queued = await scene({
      kamino: { collateral: 1_000_000n, debt: 5_000_000n },
      phoenix: { collateral: 9_000_000n },
      withdrawal: { amount: 3_000_000n, slot: 49_000n },
      closed: ["usdc", "wrapped", "jlp"],
    });
    queued.chain.world.queue = [{ trader: TRADER, amount: 3_000_000n, state: ACTIVE }];
    expect((await run(queued)).outcome.code).toBe(EXIT.done);
    expect(landed(queued).slice(0, 2)).toEqual([
      ["createIdempotent", "crank"],
      ["createIdempotent", "finishWithdrawal"],
    ]);
    // A payout that never came, noted and cleared with both token accounts to create.
    const missed = await scene({
      kamino: { collateral: 1_000_000n, debt: 5_000_000n },
      phoenix: { collateral: 9_000_000n },
      withdrawal: { amount: 3_000_000n, slot: 49_000n },
      closed: ["usdc", "wrapped", "jlp"],
    });
    expect((await run(missed)).outcome.code).toBe(EXIT.done);
    expect(landed(missed)[0]).toEqual(["createIdempotent", "createIdempotent", "finishWithdrawal"]);
  });

  it("waits while the crank cannot pay it, and stops at the limit", async () => {
    const s = await recorded();
    s.chain.world.queue = [{ trader: TRADER, amount: 3_000_000n, state: ACTIVE }];
    s.chain.world.budget = 0n;
    const { outcome } = await run(s, { wait: 0 });
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason:
        "Phoenix's queue holds the autopilot's withdrawal of 3.000000 USDC, and its crank cannot pay it yet. Waited 0 s; run again later, and close-all resumes from what the chain shows",
    });
    expect(s.chain.landed).toEqual([]);
    expect(s.chain.account(s.opened.address).withdrawal).not.toBeNull();
  });

  it("lets positions close while finish_withdrawal fails, then gives up on it", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 5_000_000n },
      phoenix: { collateral: 9_000_000n, positions: [{ assetId: 0, baseLots: 10n }] },
      withdrawal: { amount: 3_000_000n, slot: 49_000n },
    });
    s.chain.broken = "finishWithdrawal";
    const { outcome } = await run(s);
    expect(outcome.code).toBe(EXIT.failed);
    expect(landed(s)).toEqual([["reducePosition"]]);
    expect(s.chain.position(0).baseLots).toBe(0n);
    expect(s.chain.account(s.opened.address).withdrawal).not.toBeNull();
  });

  it("notes a payout that never came, waits out the window, and clears the record", async () => {
    const s = await recorded();
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(count(s, "finishWithdrawal")).toBe(2);
    expect(lines).toContain(
      "    - finish_withdrawal: note that the autopilot's payout of 3.000000 USDC is not in the account; its record clears 150 slots later",
    );
    expect(lines).toContain(
      "    - finish_withdrawal: clear the record of the autopilot's payout of 3.000000 USDC, which never came",
    );
    expect(
      lines.some((line) =>
        line.startsWith(
          "… the autopilot's payout of 3.000000 USDC is not in the account: finish_withdrawal clears its record",
        ),
      ),
    ).toBe(true);
    expectEmptied(s);
  });

  it("finishes from another of the account's token accounts where the crank paid, then closes that one too", async () => {
    const s = await recorded();
    const decoy = KEY(77);
    s.chain.token(decoy, s.opened.address, PHOENIX_USDC_MINT, 3_000_000n);
    expect((await run(s)).outcome.code).toBe(EXIT.done);
    expect(landed(s)[0]).toEqual(["finishWithdrawal"]);
    expect(s.chain.stored(decoy)).toBeUndefined();
    expectEmptied(s);
    // The payout repaid 3 of the debt; the margin, all of it withdrawn, repaid the rest.
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(9_000_000n - 2_000_000n);
  });
});

describe("the debt", () => {
  const owing = (wallet: bigint | null) =>
    scene({
      kamino: { collateral: 1_000_000n, debt: 10_000_000n },
      phoenix: false,
      balances: { usdc: 4_000_000n },
      wallet: { usdc: wallet },
    });

  it("asks the owner to top up the account from the wallet, and repays all of it", async () => {
    const s = await owing(50_000_000n);
    const { outcome, questions } = await run(s, {}, [true]);
    expect(outcome.code).toBe(EXIT.done);
    expect(questions).toEqual([
      "The account holds 4.000000 USDC of its debt of 10.000000 USDC. Send 6.001001 USDC from your wallet, which holds 50.000000 USDC, to repay all of it?",
    ]);
    expect(landed(s)[0]).toEqual(["transferChecked", "repay"]);
    expect(s.chain.obligation()).toBeNull();
    // The allowance for interest that did not accrue comes back with the rest.
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(50_000_000n - 6_000_000n);
    expectEmptied(s);
  });

  it("with --top-up, repays without asking", async () => {
    const s = await owing(50_000_000n);
    const { outcome, questions } = await run(s, { topUp: true });
    expect(outcome.code).toBe(EXIT.done);
    expect(questions).toEqual([]);
    expect(s.chain.obligation()).toBeNull();
  });

  it("refused a top-up, repays what the account holds and stops", async () => {
    const s = await owing(50_000_000n);
    const { outcome } = await run(s, {}, [false]);
    expect(outcome.code).toBe(EXIT.owner);
    expect(outcome.reason).toBe(
      `the account owes 6.000000 USDC and holds nothing to repay it with: send 6.000601 USDC to its token account ${s.opened.usdc}, or run again with --top-up`,
    );
    expect(landed(s)).toEqual([["repay"]]);
    expect(s.chain.obligation()).toEqual({ collateral: 1_000_000n, debt: 6_000_000n });
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(50_000_000n);
  });

  it("repays all of it from the account's USDC without asking, when that covers the debt", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 10_000_000n },
      phoenix: false,
      balances: { usdc: 10_000_500n },
      wallet: { usdc: 50_000_000n },
    });
    const { outcome, questions } = await run(s, {}, []);
    expect(outcome.code).toBe(EXIT.done);
    expect(questions).toEqual([]);
    expect(landed(s)[0]).toEqual(["repay"]);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(50_000_500n);
    expectEmptied(s);
  });

  it("asks for a top-up once repaying all of it from the account's USDC fails", async () => {
    const s = await scene({
      kamino: { collateral: 1_000_000n, debt: 10_000_000n },
      phoenix: false,
      balances: { usdc: 10_000_500n },
      wallet: { usdc: 50_000_000n },
    });
    s.chain.unseenInterest = 1n;
    const { outcome, questions, lines } = await run(s, {}, [true]);
    expect(outcome.code).toBe(EXIT.done);
    expect(questions).toEqual([
      "The account holds 10.000500 USDC of its debt of 10.000000 USDC. Send 0.000501 USDC from your wallet, which holds 50.000000 USDC, to repay all of it?",
    ]);
    expect(lines.filter((line) => line.startsWith("· Not now"))).toHaveLength(1);
    expect(landed(s)[0]).toEqual(["transferChecked", "repay"]);
    expect(s.chain.obligation()).toBeNull();
  });

  it("stops when the wallet cannot make up the shortfall, sending nothing", async () => {
    for (const wallet of [6_001_000n, null]) {
      const s = await owing(wallet);
      const { outcome } = await run(s, { topUp: true });
      expect(outcome.code).toBe(EXIT.owner);
      expect(outcome.reason).toContain("short of the 6.001001 USDC more");
      expect(s.chain.landed).toEqual([]);
    }
  });
});

describe("what the account no longer has", () => {
  it("creates the token accounts the owner closed, in the transaction that needs them", async () => {
    const s = await scene({
      kamino: null,
      phoenix: { collateral: 2_000_000n },
      closed: ["usdc", "wrapped", "jlp"],
    });
    expect((await run(s)).outcome.code).toBe(EXIT.done);
    expect(landed(s)[0]).toEqual(["createIdempotent", "createIdempotent", "withdrawMargin"]);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(2_000_000n);
    expectEmptied(s);
  });
});

describe("positions", () => {
  it("closes the other markets while one fills nothing, then stops for the owner", async () => {
    const s = await scene({
      kamino: false,
      phoenix: {
        collateral: 2_000_000n,
        markets: [0, 1],
        positions: [
          { assetId: 0, baseLots: 300n },
          { assetId: 1, baseLots: 5n },
        ],
      },
    });
    const empty = s.chain.markets.get(0);
    const stale = s.chain.markets.get(1);
    if (empty === undefined || stale === undefined) {
      throw new Error("no market");
    }
    empty.bid = null;
    stale.indexSlot = s.chain.slot - 51n;
    const { outcome, lines } = await run(s, {}, [], () => {
      stale.indexSlot = null;
    });
    expect(lines).toContain(
      "… the index price of asset 1 is not fresh: its reduction waits for one; 3 reductions in a row of the position in asset 0 filled nothing: the book holds no bid within 100 basis points of the index price: looking again in 5 s",
    );
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason:
        "3 reductions in a row of the position in asset 0 filled nothing: the book holds no bid within 100 basis points of the index price. Run again later, or with a wider --slippage",
    });
    expect(landed(s)).toEqual([
      ["reducePosition"],
      ["reducePosition"],
      ["reducePosition"],
      ["reducePosition"],
    ]);
    expect(s.chain.position(0).baseLots).toBe(300n);
    expect(s.chain.position(1).baseLots).toBe(0n);
  });

  it("stops after three reductions that fill nothing, telling the owner to widen the slippage", async () => {
    const s = await scene({
      kamino: false,
      phoenix: { collateral: 2_000_000n, positions: [{ assetId: 0, baseLots: 300n }] },
    });
    const market = s.chain.markets.get(0);
    if (market === undefined) {
      throw new Error("no market");
    }
    market.bid = null;
    const { outcome } = await run(s);
    expect(landed(s)).toEqual([["reducePosition"], ["reducePosition"], ["reducePosition"]]);
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason:
        "3 reductions in a row of the position in asset 0 filled nothing: the book holds no bid within 100 basis points of the index price. Run again later, or with a wider --slippage",
    });
    expect(s.chain.position(0).baseLots).toBe(300n);
  });

  it("waits for a fresh index price, and reduces once there is one", async () => {
    const s = await scene({
      kamino: false,
      phoenix: { collateral: 2_000_000n, positions: [{ assetId: 0, baseLots: 300n }] },
    });
    const market = s.chain.markets.get(0);
    if (market === undefined) {
      throw new Error("no market");
    }
    market.indexSlot = s.chain.slot - 51n;
    const { outcome, lines } = await run(s, {}, [], () => {
      market.indexSlot = null;
    });
    expect(outcome.code).toBe(EXIT.done);
    expect(lines).toContain(
      "… the index price of asset 0 is not fresh: its reduction waits for one: looking again in 5 s",
    );
    expect(s.chain.position(0).baseLots).toBe(0n);
  });

  it("stops when the index stays stale longer than it may wait", async () => {
    const s = await scene({
      kamino: false,
      phoenix: { collateral: 2_000_000n, positions: [{ assetId: 0, baseLots: 300n }] },
    });
    const market = s.chain.markets.get(0);
    if (market === undefined) {
      throw new Error("no market");
    }
    market.index = 0n;
    const { outcome } = await run(s, { wait: 1_000 });
    expect(outcome.code).toBe(EXIT.owner);
    expect(outcome.reason).toContain("the index price of asset 0 is not fresh");
  });
});

describe("a crossed book (T-87)", () => {
  const long = (positions = [{ assetId: 0, baseLots: 300n }], markets = [0]) =>
    scene({ kamino: false, phoenix: { collateral: 2_000_000n, markets, positions } });
  const CRANK =
    "    - Phoenix's uncross crank on asset 0: match up to 32 of the crossed orders on its book, which leave the reduction of the position short of compute; anyone may send it, and it moves nothing of the account's";
  /** The simulations of positions' units: the reads' views aside. */
  const tried = ({ chain }: Scene) =>
    chain.simulated
      .map((names) => names.filter((name) => name !== "computeBudget"))
      .filter((names) => names.some((name) => name === "reducePosition" || name === "uncross"));

  it.each<Exhaustion>(["budget", "meter", "truncated"])(
    "cranks the book until the reduction fits, the reduction out of compute by %s",
    async (exhaustion) => {
      const s = await long();
      s.chain.exhaustion = exhaustion;
      // 200 crossed orders: a reduction fits once no more than 113 are left, after 3 cranks.
      s.chain.cross(0, 200);
      const { outcome, lines } = await run(s);
      expect(outcome.code).toBe(EXIT.done);
      expect(landed(s).slice(0, 5)).toEqual([
        ["uncross"],
        ["uncross"],
        ["uncross"],
        ["reducePosition"],
        ["withdrawMargin"],
      ]);
      expect(tried(s).slice(0, 7)).toEqual([
        ["reducePosition"],
        ["uncross"],
        ["reducePosition"],
        ["uncross"],
        ["reducePosition"],
        ["uncross"],
        ["reducePosition"],
      ]);
      expect(s.chain.crossed(0)).toBe(200 - 3 * 32);
      expect(s.chain.position(0).baseLots).toBe(0n);
      expect(lines.filter((line) => line === CRANK)).toHaveLength(3);
      expect(s.chain.balance(s.opened.ownerUsdc)).toBe(2_000_000n);
    },
  );

  it("sends reductions that fit alone but not together one at a time, cranking nothing", async () => {
    const s = await long(
      [
        { assetId: 0, baseLots: 300n },
        { assetId: 1, baseLots: -7n },
      ],
      [0, 1],
    );
    // 60 crossed orders on each book: 760,000 units a reduction, 1,520,000 the two.
    s.chain.cross(0, 60);
    s.chain.cross(1, 60);
    expect((await run(s)).outcome.code).toBe(EXIT.done);
    expect(landed(s).slice(0, 3)).toEqual([
      ["reducePosition"],
      ["reducePosition"],
      ["withdrawMargin"],
    ]);
    expect(count(s, "uncross")).toBe(0);
    expect(tried(s).slice(0, 3)).toEqual([
      ["reducePosition", "reducePosition"],
      ["reducePosition"],
      ["reducePosition"],
    ]);
  });

  it("sends the reduction that fits, then cranks the book of the one that does not", async () => {
    const s = await long(
      [
        { assetId: 0, baseLots: -7n },
        { assetId: 1, baseLots: 300n },
      ],
      [0, 1],
    );
    s.chain.cross(1, 200);
    expect((await run(s)).outcome.code).toBe(EXIT.done);
    expect(landed(s).slice(0, 6)).toEqual([
      ["reducePosition"],
      ["uncross"],
      ["uncross"],
      ["uncross"],
      ["reducePosition"],
      ["withdrawMargin"],
    ]);
    expect(s.chain.crossed(0)).toBe(0);
    expect(s.chain.crossed(1)).toBe(200 - 3 * 32);
  });

  it(`stops for the owner after ${MAX_UNCROSS} cranks in a row that leave the reduction short`, async () => {
    const s = await long();
    s.chain.cross(0, 10_000);
    const { outcome } = await run(s);
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason: `the reduction of the position in asset 0 ran out of compute before each of ${MAX_UNCROSS} uncross cranks in a row on its book, each matching up to 32 crossed orders: the book holds more of them than close-all clears in one run, or the reduction runs out for another reason. Run again later`,
    });
    expect(landed(s)).toEqual(Array.from({ length: MAX_UNCROSS }, () => ["uncross"]));
    expect(s.chain.crossed(0)).toBe(10_000 - MAX_UNCROSS * 32);
    expect(s.chain.position(0).baseLots).toBe(300n);
  });

  it("counts the cranks again from none after a reduction lands", async () => {
    const s = await long();
    const market = s.chain.markets.get(0);
    if (market === undefined) {
      throw new Error("no market");
    }
    // A reduction fills 100 of the 300 lots; the book crosses again after the first.
    market.depth = 100n;
    s.chain.cross(0, 300);
    let again = true;
    s.chain.beforeLanding = () => {
      if (again && count(s, "reducePosition") === 1) {
        again = false;
        s.chain.cross(0, 500);
      }
    };
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    // 6 cranks, then 13: more than 16 in all, and fewer in a row.
    expect(count(s, "uncross")).toBe(6 + 13);
    expect(count(s, "reducePosition")).toBe(3);
    // The reduction simulated on the book of 108 ran out on the chain on the book of 500.
    expect(lines.filter((line) => line.startsWith("× It failed on the chain: "))).toHaveLength(1);
    expect(s.chain.position(0).baseLots).toBe(0n);
  });

  it("gives up when Eternal refuses the crank, saying the crank's failure", async () => {
    const s = await long();
    s.chain.cross(0, 200);
    s.chain.refuseUncross = true;
    const { outcome, lines } = await run(s);
    expect(outcome).toEqual({
      code: EXIT.failed,
      reason: `the step's simulation failed ${MAX_FAILURES} times in a row: {"InstructionError":[1,{"Custom":6001}]}`,
    });
    expect(lines.filter((line) => line === CRANK)).toHaveLength(MAX_FAILURES);
    expect(s.chain.landed).toEqual([]);
  });

  it("does not try lighter a try that must leave an account holding something", async () => {
    const s = await long();
    s.chain.cross(0, 200);
    const [step] = plan(await reading(s)).steps;
    if (step === undefined) {
      throw new Error("no step");
    }
    const expecting = {
      ...step,
      tries: step.tries.map((attempt) => ({
        ...attempt,
        expect: { account: s.opened.usdc, atLeast: 0n },
      })),
    };
    const before = s.chain.simulated.length;
    const choice = await choose(new Chain(s.chain.rpc()), s.signer.address, [expecting]);
    expect(choice.kind).toBe("failed");
    expect(choice.kind === "failed" && choice.simulated.error).toEqual({
      InstructionError: [1, "ComputationalBudgetExceeded"],
    });
    expect(s.chain.simulated.length).toBe(before + 1);
  });
});

describe("failures", () => {
  it("gives up after a step fails in simulation three times, with the program's logs", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 2_000_000n } });
    s.chain.broken = "withdrawMargin";
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.failed);
    expect(outcome.reason).toMatch(/^the step's simulation failed 3 times in a row: /);
    expect(lines.filter((line) => line.startsWith("× A step would fail: "))).toHaveLength(
      MAX_FAILURES,
    );
    expect(lines).toContain("    - withdraw_margin: 2.000000 USDC from Phoenix, paid at once");
    expect(lines.some((line) => line.startsWith("      Program ") && line.includes("failed"))).toBe(
      true,
    );
    expect(s.chain.landed).toEqual([]);
  });

  it("gives up after three transactions expire unlanded", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 2_000_000n } });
    s.chain.landing = "drop";
    const { outcome, lines } = await run(s);
    expect(outcome).toEqual({ code: EXIT.failed, reason: "3 transactions in a row did not land" });
    expect(
      lines.filter((line) =>
        line.startsWith("× Its blockhash expired before it landed: nothing happened"),
      ),
    ).toHaveLength(3);
    expect(s.chain.trader().collateral).toBe(2_000_000n);
  });

  it("stops for SOL when the wallet cannot pay the rent of a token account it must create", async () => {
    const s = await scene({
      kamino: false,
      phoenix: { collateral: 2_000_000n },
      closed: ["usdc", "wrapped"],
      wallet: { lamports: 1_000_000n },
    });
    const { outcome } = await run(s);
    expect(outcome).toEqual({
      code: EXIT.owner,
      reason: `your wallet ${s.signer.address} has too little SOL for the rent of the token accounts the next transaction creates, which comes back when close-all closes them, or for its own rent ({"InstructionError":[1,{"Custom":1}]}): send it some SOL, and run again`,
    });
    expect(s.chain.landed).toEqual([]);
  });

  it("reads again after a transaction fails on the chain, and goes on", async () => {
    const s = await scene({ kamino: false, phoenix: { collateral: 2_000_000n } });
    s.chain.beforeLanding = () => {
      s.chain.broken = "withdrawMargin";
    };
    const { outcome, lines } = await run(s, {}, [], () => {
      s.chain.broken = null;
      s.chain.beforeLanding = null;
    });
    expect(outcome.code).toBe(EXIT.done);
    expect(lines.filter((line) => line.startsWith("× It failed on the chain: "))).toHaveLength(1);
    expect(s.chain.balance(s.opened.ownerUsdc)).toBe(2_000_000n);
  });
});

describe("what stays", () => {
  it("leaves other tokens, wrapped SOL, frozen accounts and another's close authority, and says so", async () => {
    const s = await scene({ kamino: false, phoenix: false, closed: ["usdc", "wrapped", "jlp"] });
    const { address: at } = s.opened;
    s.chain.token(KEY(80), at, KEY(90), 5n);
    s.chain.token(KEY(81), at, NATIVE_MINT, 0n, { native: 1_000_000n });
    s.chain.token(KEY(82), at, USDC_MINT, 7n, { state: FROZEN });
    s.chain.token(KEY(83), at, JLP_MINT, 9n, { closeAuthority: KEY(99) });
    const { outcome, lines } = await run(s);
    expect(outcome.code).toBe(EXIT.done);
    expect(landed(s)).toEqual([["createIdempotent", "withdrawTokens"]]);
    expect(s.chain.balance(s.opened.ownerJlp)).toBe(9n);
    expect(lines).toEqual(
      expect.arrayContaining([
        `  - 5 base units of the mint ${KEY(90)} stay in ${KEY(80)}: not a token of the venues, so close-all leaves it where it is`,
        `  - 0 base units of the mint ${NATIVE_MINT} (wrapped SOL) stay in ${KEY(81)}: not a token of the venues, so close-all leaves it where it is`,
        `  - ${KEY(82)} is frozen by its mint's authority: 0.000007 USDC stay in it`,
        `  - ${KEY(83)} stays open: its close authority is ${KEY(99)}, who alone may close it, and whose rent it holds`,
      ]),
    );
  });
});

describe("the priority fee", () => {
  it("bids what recent blocks paid, no more than the cap", async () => {
    const s = await scene({ kamino: false, phoenix: false, extraLamports: 5_000n });
    s.chain.fees = [1_000_000, 1_000_000, 1_000_000, 1_000_000];
    expect((await run(s, { maxPriorityPrice: 7_000n })).outcome.code).toBe(EXIT.done);
    expect(s.chain.prices).toEqual([7_000n]);

    const cheap = await scene({ kamino: false, phoenix: false, extraLamports: 5_000n });
    cheap.chain.fees = [10, 20, 30, 40];
    await run(cheap);
    expect(cheap.chain.prices).toEqual([30n]);
  });
});
