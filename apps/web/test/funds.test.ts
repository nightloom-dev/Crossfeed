/** Adding funds: the amount the owner types, and what the model's account becomes. */
import {
  DEFAULT_SETTINGS,
  jlpBasket,
  lending,
  OPENING,
  OPENING_PRICES,
  open,
  perAsset,
  trading,
} from "@ballast/sdk/risk";
import { describe, expect, it, vi } from "vitest";

// The app's RPC is on the page's own origin.
vi.stubGlobal("location", { origin: "http://localhost" });
const {
  amountText,
  collateralUnits,
  deposited,
  loaned,
  loanLimits,
  parseAmount,
  repayment,
  settledMode,
  withdrawLimits,
  withdrawn,
} = await import("../src/funds.js");
const { wouldQueue } = await import("../src/screens/Withdraw.js");

describe("parseAmount", () => {
  const MAX = 2_500_000n;
  it.each([
    ["1", { amount: 1_000_000n }],
    ["0,5", { amount: 500_000n }],
    [" 2.5 ", { amount: 2_500_000n }],
    [".000001", { amount: 1n }],
    ["1 000", { problem: "tooMuch" }],
    ["2.500001", { problem: "tooMuch" }],
    ["0.0000001", { problem: "tooPrecise" }],
    ["0", { problem: "positive" }],
    ["", { problem: "notNumber" }],
    [".", { problem: "notNumber" }],
    ["1e3", { problem: "notNumber" }],
    ["-1", { problem: "notNumber" }],
  ] as const)("%j", (text, result) => {
    expect(parseAmount(text, MAX)).toEqual(result);
  });

  it("reads back the whole of what a wallet holds", () => {
    for (const amount of [1n, 1_000_000n, 2_500_000n, 123_456_789_012n]) {
      expect(parseAmount(amountText(amount), amount)).toEqual({ amount });
    }
    expect(amountText(1_500_000n)).toBe("1.5");
    expect(amountText(7n)).toBe("0.000007");
  });
});

describe("deposited", () => {
  const model = open(OPENING, jlpBasket(OPENING_PRICES), OPENING_PRICES);
  it("adds JLP to Kamino in the model's billionths, and USDC to Phoenix as it is", () => {
    expect(deposited(model, "kamino", 1_000_000n).jlp - model.jlp).toBe(1_000_000_000n);
    expect(deposited(model, "phoenix", 1_000_000n).margin - model.margin).toBe(1_000_000n);
    expect(deposited(model, "phoenix", 1n).debt).toBe(model.debt);
  });

  it("takes margin from the account's free USDC when told", () => {
    const held = { ...model, idle: 5_000_000n };
    expect(deposited(held, "phoenix", 2_000_000n).idle).toBe(5_000_000n);
    const moved = deposited(held, "phoenix", 2_000_000n, true);
    expect(moved.idle).toBe(3_000_000n);
    expect(moved.margin - held.margin).toBe(2_000_000n);
  });
});

describe("settledMode", () => {
  const funds = (pending: unknown) =>
    ({
      settings: { mode: "protect" },
      reading: { account: { pending: pending === null ? null : { settings: { mode: pending } } } },
    }) as Parameters<typeof settledMode>[0];
  it("is the pending change's mode while one waits, and the mode in force otherwise", () => {
    expect(settledMode(funds(null))).toBe("protect");
    expect(settledMode(funds("off"))).toBe("off");
    // A mode a newer program wrote has no name here.
    expect(settledMode(funds(7))).toBe("protect");
  });
});

describe("withdrawLimits", () => {
  const jlp = jlpBasket(OPENING_PRICES);
  const model = { ...open(OPENING, jlp, OPENING_PRICES), idle: 3_000_000n };
  const settings = DEFAULT_SETTINGS;
  const limits = (account: typeof model, unclaimed = 0n) =>
    withdrawLimits({
      reading: { model: account, positions: { jlp, prices: OPENING_PRICES } },
      settings,
      unclaimed,
    } as unknown as Parameters<typeof withdrawLimits>[0]);

  it("lets out all the free USDC, with what Phoenix paid and the account has not claimed", () => {
    expect(limits(model).free).toBe(3_000_000n);
    expect(limits(model, 500_000n).free).toBe(3_500_000n);
  });

  it("keeps the collateral the debt needs, and lets all of it go without debt", () => {
    const held = model.jlp / 1_000n;
    const { kamino } = limits(model);
    expect(kamino).toBeGreaterThan(0n);
    expect(kamino).toBeLessThan(held);
    // One base unit more is over the trigger or the borrow cap.
    const over = lending(withdrawn(model, "kamino", kamino + 1n), jlp, OPENING_PRICES);
    expect(
      over.debt * 10_000n > over.liquidationDebt * BigInt(settings.lending.trigger) ||
        over.debt * 10_000n > over.collateral * BigInt(settings.lending.borrowCapLtv),
    ).toBe(true);
    expect(limits({ ...model, debt: 0n }).kamino).toBe(held);
  });

  it("keeps the margin the hedge needs, and lets all of it go without positions", () => {
    const { phoenix } = limits(model);
    expect(phoenix).toBeLessThan(model.margin);
    const left = trading(withdrawn(model, "phoenix", phoenix), OPENING_PRICES);
    expect(left.equity * 10_000n).toBeGreaterThanOrEqual(
      left.maintenance * BigInt(settings.trading.min),
    );
    const flat = { ...model, positions: perAsset(() => ({ size: 0n, entry: 0n })) };
    expect(limits(flat).phoenix).toBe(model.margin);
  });
});

describe("collateralUnits", () => {
  it("is what redeems for no more than the amount", () => {
    const reserve = { totalSupplySf: 1_050n << 60n, collateralMintTotalSupply: 1_000n };
    expect(collateralUnits(reserve, 105n)).toBe(100n);
    expect(collateralUnits(reserve, 104n)).toBe(99n);
    expect(collateralUnits({ totalSupplySf: 0n, collateralMintTotalSupply: 0n }, 7n)).toBe(7n);
  });
});

describe("wouldQueue", () => {
  it("is only SPL Token's refusal for want of funds", () => {
    expect(
      wouldQueue({ kind: "chain", code: '{"InstructionError":[3,{"Custom":1}]}', short: "1" }),
    ).toBe(true);
    expect(
      wouldQueue({ kind: "chain", code: '{"InstructionError":[3,{"Custom":17}]}', short: "17" }),
    ).toBe(false);
    expect(wouldQueue({ kind: "rpc" })).toBe(false);
    expect(wouldQueue(undefined)).toBe(false);
  });
});

describe("the Kamino loan", () => {
  const jlp = jlpBasket(OPENING_PRICES);
  const model = { ...open(OPENING, jlp, OPENING_PRICES), idle: 3_000_000n };
  const settings = DEFAULT_SETTINGS;
  const limits = (account: typeof model, wallet: bigint) =>
    loanLimits({
      reading: { model: account, positions: { jlp, prices: OPENING_PRICES } },
      settings,
      available: { kamino: 0n, phoenix: wallet },
    } as unknown as Parameters<typeof loanLimits>[0]);

  it("lends up to the program's check: one micro-dollar more is over the trigger or the cap", () => {
    const { borrow } = limits(model, 0n);
    expect(borrow).toBeGreaterThan(0n);
    const over = lending(loaned(model, "borrow", borrow + 1n), jlp, OPENING_PRICES);
    expect(
      over.debt * 10_000n > over.liquidationDebt * BigInt(settings.lending.trigger) ||
        over.debt * 10_000n > over.collateral * BigInt(settings.lending.borrowCapLtv),
    ).toBe(true);
    // What is borrowed stays in the account, at no venue.
    expect(loaned(model, "borrow", borrow).idle - model.idle).toBe(borrow);
  });

  it("repays no more than the debt, nor than its source holds", () => {
    expect(limits(model, 1_000_000n)).toMatchObject({
      repayFromWallet: 1_000_000n,
      repayFromFree: 3_000_000n,
    });
    expect(limits(model, model.debt * 2n).repayFromWallet).toBe(model.debt);
    expect(limits({ ...model, debt: 0n }, 1_000_000n).repayFromWallet).toBe(0n);
  });

  it("repays all of the debt by name only when the source holds a little over it", () => {
    expect(repayment(1_000_000n, 1_000_000n, 2_000_000n)).toEqual({
      sent: 1_001_001n,
      whole: true,
    });
    expect(repayment(1_000_000n, 1_000_000n, 1_000_000n)).toEqual({
      sent: 1_000_000n,
      whole: false,
    });
    expect(repayment(400_000n, 1_000_000n, 2_000_000n)).toEqual({ sent: 400_000n, whole: false });
  });
});
