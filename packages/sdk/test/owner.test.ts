/**
 * The owner instructions of ADR 0008, before the program's vectors exist: account counts
 * and group sizes from the ADR and the adapters' documented orders, argument encoding, and
 * the venue addresses the program pins.
 */
import { readFileSync } from "node:fs";
import {
  AccountRole,
  type Address,
  address,
  type Blockhash,
  getAddressDecoder,
  type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  ALL,
  BALLAST_PROGRAM_ADDRESS,
  borrowInstruction,
  cancelOrdersInstruction,
  claimMarginInstruction,
  closeTokenAccountInstruction,
  compile,
  consumeWithdrawQueueInstruction,
  createTokenAccountInstruction,
  depositCollateralInstruction,
  depositMarginInstruction,
  EVENT_AUTHORITY_ADDRESS,
  findBallastAccountAddress,
  finishWithdrawalInstruction,
  INSTRUCTION_TAG,
  JLP_MARKET_ADDRESS,
  type KaminoReserve,
  type KaminoReserveAccounts,
  KLEND_PROGRAM_ADDRESS,
  kaminoCollateralGroup,
  kaminoDebtGroup,
  kaminoObligationAddress,
  kaminoOpenGroup,
  kaminoProgramsGroup,
  kaminoRefreshGroup,
  openKaminoInstruction,
  openPhoenixInstruction,
  PHOENIX_ACTIVE_TRADER_BUFFER,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_GLOBAL_TRADER_INDEX,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PERP_ASSET_MAP,
  PHOENIX_USDC_MINT,
  PHOENIX_WITHDRAW_QUEUE,
  phoenixDepositGroup,
  phoenixEmberGroup,
  phoenixMarketGroup,
  phoenixSplinesAddress,
  phoenixTraderAddress,
  phoenixViewsGroup,
  phoenixWithdrawGroup,
  placeOrderInstruction,
  reducePositionInstruction,
  repayInstruction,
  repayLendingInstruction,
  resolveKaminoAccounts,
  resolvePhoenixAccounts,
  returnExcessInstruction,
  SYSTEM_PROGRAM_ADDRESS,
  sfToMicroUsd,
  TOKEN_PROGRAM_ADDRESS,
  topUpTradingInstruction,
  transferInstruction,
  uncrossCrankInstruction,
  withdrawCollateralInstruction,
  withdrawLamportsInstruction,
  withdrawMarginInstruction,
  withdrawTokensInstruction,
} from "../src/index.js";
import { toJson } from "./helpers.js";

const OWNER = address("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
const { address: ACCOUNT } = await findBallastAccountAddress(OWNER, 0);
const KEY = (n: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(n));

function reserve(mint: Address, farms: { collateral?: Address; debt?: Address }): KaminoReserve {
  return {
    lastUpdate: { slot: 1n, stale: false, priceStatus: 63 },
    lendingMarket: JLP_MARKET_ADDRESS,
    farmCollateral: farms.collateral ?? null,
    farmDebt: farms.debt ?? null,
    liquidityMint: mint,
    liquiditySupplyVault: KEY(2),
    liquidityFeeVault: KEY(3),
    liquidityTokenProgram: address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    availableAmount: 0n,
    marketPriceSf: 0n,
    mintDecimals: 6,
    totalSupplySf: 0n,
    cumulativeBorrowRateBsf: 1n << 60n,
    collateralMint: KEY(4),
    collateralMintTotalSupply: 0n,
    collateralSupplyVault: KEY(5),
    loanToValuePct: 84,
    liquidationThresholdPct: 85,
    borrowFactorPct: 100n,
    oracles: [null, null, null, KEY(6)],
  };
}

const JLP_MINT = address("27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4");
const USDC = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const kamino = await resolveKaminoAccounts({
  account: ACCOUNT,
  collateralReserve: reserve(JLP_MINT, { collateral: KEY(7) }),
  debtReserve: reserve(USDC, {}),
});
const phoenix = await resolvePhoenixAccounts({ account: ACCOUNT });
const market = { orderbook: KEY(8), splines: KEY(9) };
const who = { owner: OWNER, account: ACCOUNT };

function expectEnvelope(ix: Instruction, tag: number, ownerWritable = false): void {
  const accounts = ix.accounts ?? [];
  expect(ix.programAddress).toBe(BALLAST_PROGRAM_ADDRESS);
  expect(ix.data?.[0]).toBe(tag);
  expect(accounts[0]).toEqual({
    address: OWNER,
    role: ownerWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
  });
  expect(accounts[1]).toEqual({ address: ACCOUNT, role: AccountRole.WRITABLE });
  expect(accounts.slice(-2).map((a) => a.address)).toEqual([
    EVENT_AUTHORITY_ADDRESS,
    BALLAST_PROGRAM_ADDRESS,
  ]);
}

describe("account groups (ADR 0008, group sizes)", () => {
  it.each([
    ["Kamino Programs", kaminoProgramsGroup(), 4],
    ["Kamino Refresh", kaminoRefreshGroup(kamino), 12],
    ["Kamino Collateral", kaminoCollateralGroup(kamino), 8],
    ["Kamino Debt", kaminoDebtGroup(kamino), 7],
    ["Kamino Open", kaminoOpenGroup(kamino), 12],
    ["Phoenix Ember", phoenixEmberGroup(phoenix), 8],
    ["Phoenix Deposit", phoenixDepositGroup(phoenix), 9],
    ["Phoenix Withdraw", phoenixWithdrawGroup(phoenix), 11],
    ["Phoenix Market", phoenixMarketGroup(phoenix, market), 9],
    ["Phoenix Views", phoenixViewsGroup(phoenix), 7],
  ])("%s has its size", (_name, group, size) => {
    expect(group).toHaveLength(size);
  });

  it("cranks Phoenix's withdraw queue with the twelve accounts Phoenix takes, the account's own among them", () => {
    const crank = consumeWithdrawQueueInstruction(ACCOUNT, phoenix);
    expect(crank.programAddress).toBe(PHOENIX_ETERNAL_ADDRESS);
    expect([...(crank.data ?? [])]).toEqual([228, 40, 211, 139, 39, 212, 116, 113]);
    expect(crank.accounts).toHaveLength(12);
    // As the fork sends it: the queue, the token program, the trader's authority, where
    // Phoenix pays, the trader.
    expect(crank.accounts?.slice(7)).toEqual([
      { address: PHOENIX_WITHDRAW_QUEUE, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: ACCOUNT, role: AccountRole.READONLY },
      { address: phoenix.phoenixUsdcTokenAccount, role: AccountRole.WRITABLE },
      { address: phoenix.traderAccount, role: AccountRole.WRITABLE },
    ]);
  });

  it("uncrosses a market's book with the bytes and the eight accounts the fork pins", () => {
    const crank = uncrossCrankInstruction(market);
    expect(crank.programAddress).toBe(PHOENIX_ETERNAL_ADDRESS);
    // `the_uncross_crank_is_what_the_keeper_and_the_cli_send` in `fork/src/phoenix/trading.rs`:
    // Phoenix's discriminant, then how many crossed orders to match.
    expect([...(crank.data ?? [])]).toEqual([
      196, 121, 94, 253, 139, 42, 252, 147, 32, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(crank.accounts).toEqual([
      { address: PHOENIX_ETERNAL_ADDRESS, role: AccountRole.READONLY },
      { address: PHOENIX_LOG_AUTHORITY, role: AccountRole.READONLY },
      { address: PHOENIX_GLOBAL_CONFIG, role: AccountRole.WRITABLE },
      { address: PHOENIX_PERP_ASSET_MAP, role: AccountRole.WRITABLE },
      { address: PHOENIX_GLOBAL_TRADER_INDEX, role: AccountRole.WRITABLE },
      { address: PHOENIX_ACTIVE_TRADER_BUFFER, role: AccountRole.WRITABLE },
      { address: market.orderbook, role: AccountRole.WRITABLE },
      { address: market.splines, role: AccountRole.WRITABLE },
    ]);
    expect([...(uncrossCrankInstruction(market, 5n).data ?? [])].slice(8)).toEqual([
      5, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it("passes the klend program, read-only, for a farm the reserve lacks and an oracle it does not read", () => {
    const debt = kaminoDebtGroup(kamino);
    expect(debt.slice(5)).toEqual([
      { address: KLEND_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: KLEND_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ]);
    const refresh = kaminoRefreshGroup(kamino);
    expect(refresh.slice(3, 7).map((a) => a.address)).toEqual([
      KLEND_PROGRAM_ADDRESS,
      KLEND_PROGRAM_ADDRESS,
      KLEND_PROGRAM_ADDRESS,
      KEY(6),
    ]);
    expect(
      kaminoCollateralGroup(kamino)
        .slice(6)
        .map((a) => a.role),
    ).toEqual([AccountRole.WRITABLE, AccountRole.WRITABLE]);
  });
});

describe("owner instructions", () => {
  const T = INSTRUCTION_TAG;
  it.each([
    ["open_kamino", openKaminoInstruction({ ...who, kamino }), T.openKamino, 2 + 4 + 12 + 2, true],
    [
      "deposit_collateral",
      depositCollateralInstruction({ ...who, kamino, amount: 5n }),
      T.depositCollateral,
      28,
      false,
    ],
    [
      "withdraw_collateral",
      withdrawCollateralInstruction({ ...who, kamino, collateralAmount: ALL }),
      T.withdrawCollateral,
      28,
      false,
    ],
    ["borrow", borrowInstruction({ ...who, kamino, amount: 5n }), T.borrow, 27, false],
    ["repay", repayInstruction({ ...who, kamino, amount: ALL }), T.repay, 27, false],
    [
      "deposit_margin",
      depositMarginInstruction({ ...who, phoenix, amount: 5n }),
      T.depositMargin,
      19,
      false,
    ],
    [
      "withdraw_margin",
      withdrawMarginInstruction({ ...who, phoenix, amount: 5n }),
      T.withdrawMargin,
      22,
      false,
    ],
    ["claim_margin", claimMarginInstruction({ ...who, phoenix }), T.claimMargin, 2 + 8 + 2, false],
    [
      "place_order",
      placeOrderInstruction({
        ...who,
        phoenix,
        market,
        order: { side: "buy", baseLots: 1n, priceLimit: 2n },
      }),
      T.placeOrder,
      14,
      false,
    ],
    [
      "reduce_position",
      reducePositionInstruction({
        ...who,
        phoenix,
        market,
        order: { side: "sell", baseLots: 1n, priceLimit: 2n },
      }),
      T.reducePosition,
      2 + 9 + 2,
      false,
    ],
    [
      "cancel_orders",
      cancelOrdersInstruction({ ...who, phoenix, market }),
      T.cancelOrders,
      2 + 9 + 2,
      false,
    ],
    [
      "withdraw_tokens",
      withdrawTokensInstruction({ ...who, source: KEY(1), destination: KEY(2), amount: ALL }),
      T.withdrawTokens,
      2 + 3 + 2,
      false,
    ],
    [
      "close_token_account",
      closeTokenAccountInstruction({ ...who, tokenAccount: KEY(1) }),
      T.closeTokenAccount,
      2 + 2 + 2,
      true,
    ],
    ["withdraw_lamports", withdrawLamportsInstruction(who), T.withdrawLamports, 4, true],
  ] as const)(
    "%s: tag, owner, account, event accounts and %#",
    (_name, ix, tag, count, ownerWritable) => {
      expectEnvelope(ix, tag, ownerWritable);
      expect(ix.accounts).toHaveLength(count);
    },
  );

  it("encodes amounts as little-endian u64, with u64::MAX for all", () => {
    expect(toJson(repayInstruction({ ...who, kamino, amount: ALL }).data)).toBe(
      "23ffffffffffffffff",
    );
    expect(toJson(borrowInstruction({ ...who, kamino, amount: 1_000_000n }).data)).toBe(
      "2240420f0000000000",
    );
    expect(() => borrowInstruction({ ...who, kamino, amount: -1n })).toThrow(RangeError);
    expect(() => borrowInstruction({ ...who, kamino, amount: ALL + 1n })).toThrow(RangeError);
  });

  it("encodes an order as side, base lots and price limit", () => {
    const ix = placeOrderInstruction({
      ...who,
      phoenix,
      market,
      order: { side: "sell", baseLots: 3n, priceLimit: 0x0102n },
    });
    expect(toJson(ix.data)).toBe("2b0103000000000000000201000000000000");
  });

  it("pins one to three markets, filling unused slots with the program's address", () => {
    const ix = openPhoenixInstruction({ ...who, traderAccount: KEY(1), markets: [market] });
    expect(ix.accounts?.slice(2, 9).map((a) => a.address)).toEqual([
      KEY(1),
      market.orderbook,
      market.splines,
      BALLAST_PROGRAM_ADDRESS,
      BALLAST_PROGRAM_ADDRESS,
      BALLAST_PROGRAM_ADDRESS,
      BALLAST_PROGRAM_ADDRESS,
    ]);
    expect(() => openPhoenixInstruction({ ...who, traderAccount: KEY(1), markets: [] })).toThrow();
  });
});

describe("the autopilot's remedies", () => {
  it("builds top_up_trading: Kamino's accounts as they stand, then Phoenix's, each once", () => {
    const ix = topUpTradingInstruction({ caller: OWNER, account: ACCOUNT, kamino, phoenix });
    expectEnvelope(ix, INSTRUCTION_TAG.topUpTrading);
    expect(toJson(ix.data)).toBe("41");
    // The reserves here lack oracles and a debt farm, and share the one oracle they have:
    // the klend program and that oracle keep every place the program reads them at.
    expect(ix.accounts).toHaveLength(42);
    const phoenixOnly = ix.accounts?.slice(25, 40).map((a) => a.address) ?? [];
    expect(new Set(phoenixOnly).size).toBe(15);
    expect(ix.accounts?.slice(2, 25).map((a) => a.address)).not.toContain(phoenixOnly[0]);
  });

  it("refuses a top-up whose borrow does not pay into the account Phoenix takes USDC from", () => {
    const elsewhere = { ...kamino, debt: { ...kamino.debt, tokenAccount: KEY(10) } };
    expect(() =>
      topUpTradingInstruction({ caller: OWNER, account: ACCOUNT, kamino: elsewhere, phoenix }),
    ).toThrow(RangeError);
  });

  it("builds both repayments over the same accounts, the withdraw queue writable", () => {
    const remedy = { caller: OWNER, account: ACCOUNT, kamino, phoenix };
    const repay = repayLendingInstruction(remedy);
    const excess = returnExcessInstruction(remedy);
    expect(toJson(repay.data)).toBe("42");
    expect(toJson(excess.data)).toBe("43");
    expect(repay.accounts).toHaveLength(42);
    expect(excess.accounts).toEqual(repay.accounts);
    expect(repay.accounts?.find((a) => a.address === PHOENIX_WITHDRAW_QUEUE)?.role).toBe(
      AccountRole.WRITABLE,
    );
  });

  it("finishes a withdrawal from the payout's account, the associated one unless told", () => {
    const remedy = { caller: OWNER, account: ACCOUNT, kamino, phoenix };
    const ix = finishWithdrawalInstruction(remedy);
    expect(toJson(ix.data)).toBe("45");
    expect(ix.accounts).toHaveLength(33);
    expect(ix.accounts?.[28]?.address).toBe(phoenix.phoenixUsdcTokenAccount);
    const elsewhere = finishWithdrawalInstruction({ ...remedy, payoutAccount: KEY(11) });
    expect(elsewhere.accounts?.[28]).toEqual({ address: KEY(11), role: AccountRole.WRITABLE });
    expect(elsewhere.accounts?.at(-3)).toEqual({
      address: PHOENIX_WITHDRAW_QUEUE,
      role: AccountRole.READONLY,
    });
  });
});

describe("a deposit from the owner's wallet", () => {
  const MAX_TRANSACTION = 1_232;
  /** A reserve with every oracle and its farm, each another account: the longest lists. */
  const full = (side: KaminoReserveAccounts, from: number): KaminoReserveAccounts => ({
    ...side,
    reserve: { ...side.reserve, oracles: [KEY(from), KEY(from + 1), KEY(from + 2), KEY(from + 3)] },
    farm: KEY(from + 4),
    farmUserState: KEY(from + 5),
  });
  const longest = {
    ...kamino,
    collateral: full(kamino.collateral, 20),
    debt: full(kamino.debt, 30),
  };
  const lifetime = {
    blockhash: "11111111111111111111111111111111" as Blockhash,
    lastValidBlockHeight: 1n,
  };
  const fromWallet = (mint: Address, tokenAccount: Address) => [
    createTokenAccountInstruction({ payer: OWNER, owner: ACCOUNT, mint, tokenAccount }),
    transferInstruction({
      source: KEY(40),
      mint,
      destination: tokenAccount,
      owner: OWNER,
      amount: 1_000_000n,
      decimals: 6,
    }),
  ];

  it("encodes the token account's creation and the transfer as their programs read them", () => {
    const [create, transfer] = fromWallet(JLP_MINT, longest.collateral.tokenAccount);
    expect(toJson(create?.data)).toBe("01");
    expect(create?.accounts?.map((a) => a.address)).toEqual([
      OWNER,
      longest.collateral.tokenAccount,
      ACCOUNT,
      JLP_MINT,
      SYSTEM_PROGRAM_ADDRESS,
      TOKEN_PROGRAM_ADDRESS,
    ]);
    expect(toJson(transfer?.data)).toBe("0c40420f000000000006");
    expect(transfer?.accounts?.[3]).toEqual({ address: OWNER, role: AccountRole.READONLY_SIGNER });
  });

  it("fits one transaction with the deposit of collateral, with a priority fee too", () => {
    const wire = compile({
      payer: OWNER,
      lifetime,
      units: 400_000,
      price: 1n,
      instructions: [
        ...fromWallet(JLP_MINT, longest.collateral.tokenAccount),
        depositCollateralInstruction({ ...who, kamino: longest, amount: 1_000_000n }),
      ],
    });
    expect(wire.length).toBeLessThanOrEqual(MAX_TRANSACTION);
  });

  it("fits one transaction with the deposit of margin", () => {
    const wire = compile({
      payer: OWNER,
      lifetime,
      units: 400_000,
      price: 1n,
      instructions: [
        ...fromWallet(USDC, phoenix.usdcTokenAccount),
        createTokenAccountInstruction({
          payer: OWNER,
          owner: ACCOUNT,
          mint: PHOENIX_USDC_MINT,
          tokenAccount: phoenix.phoenixUsdcTokenAccount,
        }),
        depositMarginInstruction({ ...who, phoenix, amount: 1_000_000n }),
      ],
    });
    expect(wire.length).toBeLessThanOrEqual(MAX_TRANSACTION);
  });

  // The way back (`apps/web/src/funds.ts`): the owner's token account if it is missing, the
  // venue's withdrawal, then the tokens out of the account.
  const toWallet = (mint: Address, source: Address, amount: bigint) => [
    createTokenAccountInstruction({ payer: OWNER, owner: OWNER, mint, tokenAccount: KEY(41) }),
    withdrawTokensInstruction({ ...who, source, destination: KEY(41), amount }),
  ];
  it.each([
    [
      "the withdrawal of collateral",
      () => {
        const [create, out] = toWallet(JLP_MINT, longest.collateral.tokenAccount, ALL);
        return [
          create,
          withdrawCollateralInstruction({ ...who, kamino: longest, collateralAmount: ALL }),
          out,
        ];
      },
    ],
    [
      "the withdrawal of margin",
      () => {
        const [create, out] = toWallet(USDC, phoenix.usdcTokenAccount, 1_000_000n);
        return [create, withdrawMarginInstruction({ ...who, phoenix, amount: 1_000_000n }), out];
      },
    ],
    [
      "the withdrawal of a payout Phoenix made from its queue",
      () => {
        const [create, out] = toWallet(USDC, phoenix.usdcTokenAccount, ALL);
        return [create, claimMarginInstruction({ ...who, phoenix }), out];
      },
    ],
    // The loan by hand. A borrow and a deposit of margin together do not fit: the web sends two.
    [
      "a borrow into the account",
      () => [
        createTokenAccountInstruction({
          payer: OWNER,
          owner: ACCOUNT,
          mint: USDC,
          tokenAccount: longest.debt.tokenAccount,
        }),
        borrowInstruction({ ...who, kamino: longest, amount: 1_000_000n }),
      ],
    ],
    [
      "a repayment from the wallet",
      () => [
        ...fromWallet(USDC, longest.debt.tokenAccount),
        repayInstruction({ ...who, kamino: longest, amount: ALL }),
      ],
    ],
  ] as const)("fits one transaction with %s", (_, instructions) => {
    const wire = compile({
      payer: OWNER,
      lifetime,
      units: 400_000,
      price: 1n,
      instructions: instructions().filter((one) => one !== undefined),
    });
    expect(wire.length).toBeLessThanOrEqual(MAX_TRANSACTION);
  });
});

describe("venue addresses", () => {
  const accounts = JSON.parse(
    readFileSync(
      new URL("../../../programs/ballast/vectors/accounts.json", import.meta.url),
      "utf8",
    ),
  ) as {
    readonly accounts: readonly {
      readonly account: {
        readonly trading: {
          readonly config: { readonly markets: readonly { orderbook: Address; splines: string }[] };
        } | null;
      };
    }[];
  };
  const markets = accounts.accounts.flatMap((a) =>
    a.account.trading !== null && typeof a.account.trading.config === "object"
      ? a.account.trading.config.markets
      : [],
  );

  it.each(markets)("derives the splines of $orderbook as Phoenix does", async (m) => {
    expect(await phoenixSplinesAddress(m.orderbook)).toBe(m.splines);
  });

  // The program's vectors pin the trader account and the obligation Phoenix and klend derive
  // for the account of OWNER, index 0, with both venues open.
  it("derives the trader account and the obligation the program pins", async () => {
    expect(await phoenixTraderAddress(ACCOUNT)).toBe(
      "AowKq24e2wrB9gghzXrroawvdoreTWkxcyP9k3hgGM1R",
    );
    expect(await kaminoObligationAddress(ACCOUNT, JLP_MARKET_ADDRESS)).toBe(
      "GpuMjnvYqebyuYwE13JvEnYgKA1QXXtJN69F7B6f1vvH",
    );
  });
});

describe("sfToMicroUsd", () => {
  const SF = 1n << 60n;
  it.each([
    [0n, "down", 0n],
    [SF, "down", 1_000_000n],
    [SF + 1n, "down", 1_000_000n],
    [SF + 1n, "up", 1_000_001n],
    [SF / 2n, "up", 500_000n],
    [(SF * 3n) / 7n, "down", 428_571n],
    [(SF * 3n) / 7n, "up", 428_572n],
  ] as const)("%s sf rounded %s is %s micro-dollars", (sf, rounding, micros) => {
    expect(sfToMicroUsd(sf, rounding)).toBe(micros);
  });

  it("refuses a value past 64-bit micro-dollars", () => {
    expect(() => sfToMicroUsd(1n << 110n, "down")).toThrow(RangeError);
  });
});
