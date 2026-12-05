/**
 * Plan 0.4: the TypeScript clients against the program's SBF build on the mainnet fork,
 * through the fork's JSON-RPC (ADR 0018). The SDK builds and the owner signs every step an
 * owner takes; the keeper, run as its CLI runs it, sends the remedy a rally calls for;
 * close-all, run as its CLI runs it, takes everything back to the owner's wallet.
 *
 * The amounts are the fork's own scenario (`FAR_FROM_THE_CAP` in
 * `fork/tests/deployed/autopilot.rs`): 10,000 JLP on Kamino, $2,000 borrowed against it and
 * put on Phoenix, a $10,000 short of SOL, and a 10% rally on SOL that takes Phoenix below
 * the band's minimum while Kamino can lend more: the rule tops up.
 *
 * The fork's cheats do only what no transaction can: SOL and tokens for the wallets, the
 * clock, the prices, and Phoenix's onboarding of the trader account.
 */
import { readFile } from "node:fs/promises";
import { Chain, EXIT as CLOSE_ALL_EXIT, freshIndexPrice, reductionLimit } from "@ballast/close-all";
import { main as closeAll } from "@ballast/close-all/cli";
import { EXIT as KEEPER_EXIT, main as keeper } from "@ballast/keeper/cli";
import {
  associatedTokenAddress,
  borrowInstruction,
  createAccountInstruction,
  createTokenAccountInstruction,
  decodeAssetView,
  decodeBallastAccount,
  decodeBboView,
  decodeKaminoReserve,
  decodeMarginView,
  depositCollateralInstruction,
  depositMarginInstruction,
  findBallastAccountAddress,
  findKaminoObligations,
  findOwnerAccounts,
  INSTRUCTION_TAG,
  JLP_MINT,
  JLP_RESERVE_ADDRESS,
  type KaminoAccounts,
  type KaminoReserve,
  kaminoOwed,
  kaminoRedeemable,
  openKaminoInstruction,
  openPhoenixInstruction,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_ORDERBOOKS,
  PHOENIX_USDC_MINT,
  type PhoenixAccounts,
  type PhoenixMarketAccounts,
  type ProtectedEvent,
  phoenixSplinesAddress,
  phoenixTraderAddress,
  phoenixTraderCanDeposit,
  placeOrderInstruction,
  readHistory,
  readTokenBalances,
  resolveKaminoAccounts,
  resolvePhoenixAccounts,
  transferInstruction,
  USDC_MINT,
  USDC_RESERVE_ADDRESS,
  viewAssetInstruction,
  viewBboInstruction,
  viewMarginInstruction,
} from "@ballast/sdk";
import { HEDGED_JLP, PHOENIX_ASSET_IDS } from "@ballast/sdk/risk";
import { type Address, getBase64Encoder, type Instruction, type Signature } from "@solana/kit";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import {
  cheat,
  expectLanded,
  type ForkRpc,
  forkRpc,
  land,
  Scratch,
  type Wallet,
} from "../src/fork.js";
import { missing } from "../src/node.js";

const url = inject("forkRpc");

/** A whole token of six decimals, JLP's and USDC's; a dollar of USDC. */
const TOKEN = 1_000_000n;
const SOL = 1_000_000_000;
/** The collateral: 10,000 JLP, about $36,000 on the snapshot. */
const COLLATERAL = 10_000n * TOKEN;
/** Borrowed, and all of it put on Phoenix as margin. */
const DEBT = 2_000n * TOKEN;
const MARGIN = DEBT;
/** The short of SOL, in micro-dollars at the mark price. */
const SHORT = 10_000n * TOKEN;
/** USDC the owner keeps in the wallet: close-all tops up the repayment from it. */
const WALLET_USDC = 5_000n * TOKEN;
/** The rally on SOL, in percent of its price, that calls for a top-up (`SOL_RALLY`). */
const SOL_RALLY = 110;
/** How long the keeper may take to see the rally and land its remedy. */
const KEEPER_WITHIN = 60_000;

const MARKETS = [PHOENIX_ORDERBOOKS.sol, PHOENIX_ORDERBOOKS.btc, PHOENIX_ORDERBOOKS.eth];
const SOL_ID = PHOENIX_ASSET_IDS.sol;

const base64 = getBase64Encoder();

const title =
  url === null
    ? `the clients on the fork: skipped, as this machine lacks ${missing().join(", and ")}`
    : "the clients on the fork";

describe.skipIf(url === null)(title, () => {
  // Set by the steps in order: each step needs the ones before it.
  let rpc: ForkRpc;
  let node: string;
  let chain: Chain;
  let scratch: Scratch;
  let owner: Wallet;
  let account: Address;
  let reserves: { readonly jlp: KaminoReserve; readonly usdc: KaminoReserve };
  let kamino: KaminoAccounts;
  let trader: Address;
  let phoenix: PhoenixAccounts;
  let markets: PhoenixMarketAccounts[];
  let shortLots: bigint;

  beforeAll(async () => {
    node = url as string;
    rpc = forkRpc(node);
    chain = new Chain(rpc);
    scratch = new Scratch();
    owner = await scratch.wallet("owner");
    account = (await findBallastAccountAddress(owner.address, 0)).address;
  });

  afterAll(() => {
    scratch?.remove();
  });

  /** Hawkeye's answer to a view, read by simulation as the site and close-all read it. */
  async function view(instructions: readonly Instruction[]) {
    const simulated = await chain.simulate(owner.address, instructions);
    expect(simulated.ok, simulated.logs.join("\n")).toBe(true);
    const returned = simulated.returnData;
    if (returned === null || returned.programId !== PHOENIX_HAWKEYE_ADDRESS) {
      throw new Error(`Hawkeye returned nothing: ${simulated.logs.join("\n")}`);
    }
    return { data: returned.data, slot: simulated.slot };
  }

  const margin = async () =>
    decodeMarginView((await view([viewMarginInstruction(trader)])).data, true);
  const solPosition = async () =>
    decodeAssetView((await view([viewAssetInstruction(trader, SOL_ID)])).data, SOL_ID, true);

  /** The account's obligation, and what it holds and owes now, in base units. */
  async function obligation() {
    const found = await findKaminoObligations(rpc, account);
    expect(found.map(({ address }) => address)).toEqual([kamino.obligation]);
    const [{ obligation: read }] = found as [(typeof found)[number]];
    const fresh = await readReserves();
    return {
      read,
      jlp: read.deposits.reduce((sum, d) => sum + kaminoRedeemable(fresh.jlp, d.amount), 0n),
      owed: read.borrows.reduce((sum, b) => sum + kaminoOwed(b, fresh.usdc), 0n),
    };
  }

  async function readReserves() {
    const { value } = await rpc
      .getMultipleAccounts([JLP_RESERVE_ADDRESS, USDC_RESERVE_ADDRESS], { encoding: "base64" })
      .send();
    const [jlp, usdc] = value.map((stored) => {
      if (stored === null || stored === undefined) {
        throw new Error("a reserve is missing from the snapshot");
      }
      return decodeKaminoReserve(base64.encode(stored.data[0]) as Uint8Array);
    }) as [KaminoReserve, KaminoReserve];
    return { jlp, usdc };
  }

  it("funds the owner's wallet", async () => {
    await cheat(node, "fork_airdrop", [owner.address, 10 * SOL]);
    const jlpAccount = await cheat(node, "fork_setTokenBalance", [
      owner.address,
      JLP_MINT,
      Number(COLLATERAL),
    ]);
    await cheat(node, "fork_setTokenBalance", [owner.address, USDC_MINT, Number(WALLET_USDC)]);

    expect(jlpAccount).toBe(await associatedTokenAddress(owner.address, JLP_MINT));
    expect((await rpc.getBalance(owner.address, { commitment: "confirmed" }).send()).value).toBe(
      BigInt(10 * SOL),
    );
    expect(await readTokenBalances(rpc, owner.address, [JLP_MINT, USDC_MINT])).toEqual([
      COLLATERAL,
      WALLET_USDC,
    ]);
  });

  it("creates the account and opens Kamino, in one transaction as the site does", async () => {
    reserves = await readReserves();
    kamino = await resolveKaminoAccounts({
      account,
      collateralReserve: reserves.jlp,
      debtReserve: reserves.usdc,
    });
    await land(rpc, owner, [
      createAccountInstruction({
        owner: owner.address,
        account,
        index: 0,
        settings: HEDGED_JLP.settings,
      }),
      openKaminoInstruction({ owner: owner.address, account, kamino }),
    ]);

    expect(await findOwnerAccounts(rpc, owner.address)).toEqual([account]);
  });

  it("opens Phoenix on the trader account Phoenix onboarded for the account", async () => {
    trader = (await cheat(node, "fork_onboardTrader", [account])) as Address;
    expect(trader).toBe(await phoenixTraderAddress(account));
    const { value: stored } = await rpc
      .getAccountInfo(trader, { encoding: "base64", commitment: "confirmed" })
      .send();
    expect(stored).not.toBeNull();
    expect(phoenixTraderCanDeposit(base64.encode(stored?.data[0] ?? "") as Uint8Array)).toBe(true);

    markets = await Promise.all(
      MARKETS.map(async (orderbook) => ({
        orderbook,
        splines: await phoenixSplinesAddress(orderbook),
      })),
    );
    phoenix = await resolvePhoenixAccounts({ account, traderAccount: trader });
    await land(rpc, owner, [
      openPhoenixInstruction({ owner: owner.address, account, traderAccount: trader, markets }),
    ]);
  });

  it("deposits the JLP, borrows USDC and puts it on Phoenix as margin", async () => {
    const who = { owner: owner.address, account };
    const { mintDecimals } = reserves.jlp;
    await land(rpc, owner, [
      createTokenAccountInstruction({
        payer: owner.address,
        owner: account,
        mint: JLP_MINT,
        tokenAccount: kamino.collateral.tokenAccount,
      }),
      transferInstruction({
        source: await associatedTokenAddress(owner.address, JLP_MINT),
        mint: JLP_MINT,
        destination: kamino.collateral.tokenAccount,
        owner: owner.address,
        amount: COLLATERAL,
        decimals: mintDecimals,
      }),
      depositCollateralInstruction({ ...who, kamino, amount: COLLATERAL }),
    ]);
    await land(rpc, owner, [
      createTokenAccountInstruction({
        payer: owner.address,
        owner: account,
        mint: USDC_MINT,
        tokenAccount: kamino.debt.tokenAccount,
      }),
      borrowInstruction({ ...who, kamino, amount: DEBT }),
    ]);
    // The margin comes from what the account holds: the loan is in its USDC account.
    expect(phoenix.usdcTokenAccount).toBe(kamino.debt.tokenAccount);
    await land(rpc, owner, [
      createTokenAccountInstruction({
        payer: owner.address,
        owner: account,
        mint: PHOENIX_USDC_MINT,
        tokenAccount: phoenix.phoenixUsdcTokenAccount,
      }),
      depositMarginInstruction({ ...who, phoenix, amount: MARGIN }),
    ]);

    expect((await margin()).collateral).toBe(MARGIN);
  });

  it("shorts SOL at no worse than the index less the account's slippage", async () => {
    const [sol] = markets as [PhoenixMarketAccounts];
    const bbo = await view([viewBboInstruction(sol)]);
    const index = freshIndexPrice(decodeBboView(bbo.data, true), bbo.slot);
    if (index === null) {
      throw new Error("SOL's index price is not fresh");
    }
    const limit = reductionLimit("sell", index, HEDGED_JLP.settings.maxSlippage);
    const order = (baseLots: bigint) =>
      placeOrderInstruction({
        owner: owner.address,
        account,
        phoenix,
        market: sol,
        order: { side: "sell", baseLots, priceLimit: limit },
      });

    // A base lot's worth: what one lot sold shows at the mark, in a simulation.
    const probe = decodeAssetView(
      (await view([order(1n), viewAssetInstruction(trader, SOL_ID)])).data,
      SOL_ID,
      true,
    );
    expect(probe.baseLots).toBe(-1n);
    const lot = -probe.positionValue;
    shortLots = SHORT / lot;
    await land(rpc, owner, [order(shortLots)]);

    const position = await solPosition();
    expect(position.baseLots).toBe(-shortLots);
    // Worth the short asked for at the mark, which each landing restamps: within the
    // account's slippage.
    const drift = (SHORT * BigInt(HEDGED_JLP.settings.maxSlippage)) / 10_000n + lot;
    expect(-position.positionValue).toBeGreaterThan(SHORT - drift);
    expect(-position.positionValue).toBeLessThan(SHORT + drift);
  });

  it("reads back what was deposited, borrowed and shorted", async () => {
    const [stored] = (
      await rpc
        .getMultipleAccounts([account], { encoding: "base64", commitment: "confirmed" })
        .send()
    ).value;
    const read = decodeBallastAccount(base64.encode(stored?.data[0] ?? "") as Uint8Array);
    expect(read.owner).toBe(owner.address);
    expect(read.index).toBe(0);
    expect(read.settings).toEqual(HEDGED_JLP.settings);
    expect(read.pending).toBeNull();
    expect(read.withdrawal).toBeNull();
    expect(read.lending).toEqual({
      venue: "kamino",
      configVersion: 1,
      config: {
        lendingMarket: kamino.market,
        obligation: kamino.obligation,
        collateralReserve: JLP_RESERVE_ADDRESS,
        debtReserve: USDC_RESERVE_ADDRESS,
      },
    });
    expect(read.trading).toEqual({
      venue: "phoenix",
      configVersion: 1,
      config: {
        traderAccount: trader,
        markets: markets.map((market, i) => ({ ...market, assetId: i })),
      },
    });

    const lent = await obligation();
    expect(lent.read.owner).toBe(account);
    expect(lent.read.deposits.map(({ reserve }) => reserve)).toEqual([JLP_RESERVE_ADDRESS]);
    expect(lent.read.borrows.map(({ reserve }) => reserve)).toEqual([USDC_RESERVE_ADDRESS]);
    // Kamino's collateral token rounds a deposit down by a base unit at most.
    expect(lent.jlp).toBeLessThanOrEqual(COLLATERAL);
    expect(lent.jlp).toBeGreaterThanOrEqual(COLLATERAL - 1n);
    // Interest accrues from the borrow's slot: a few slots of it on $2,000 is under a cent.
    expect(lent.owed).toBeGreaterThanOrEqual(DEBT);
    expect(lent.owed).toBeLessThan(DEBT + 10_000n);

    const trading = await margin();
    expect(trading.positionCount).toBe(1);
    expect(trading.isLiquidatable).toBe(false);
    // The taker's fee on the short is all that left the margin.
    expect(trading.collateral).toBeLessThan(MARGIN);
    expect(trading.collateral).toBeGreaterThan(MARGIN - SHORT / 100n);
    expect((await solPosition()).baseLots).toBe(-shortLots);

    expect(await readTokenBalances(rpc, owner.address, [JLP_MINT, USDC_MINT])).toEqual([
      0n,
      WALLET_USDC,
    ]);
    // Nothing idle: the whole loan went to Phoenix.
    expect(await readTokenBalances(rpc, account, [USDC_MINT, JLP_MINT])).toEqual([0n, 0n]);

    // The account's history, as the site reads it: every step's event, in order.
    const history = await readHistory(rpc, account, { limit: 20 });
    const names = history.transactions
      .toReversed()
      .flatMap(({ events }) => events.map((event) => event.name));
    expect(names).toEqual([
      "SettingsChanged",
      "VenueOpened",
      "VenueOpened",
      "FundsMoved",
      "FundsMoved",
      "FundsMoved",
      "OrderSent",
    ]);
    // No event missed: the account counts every one it emitted.
    expect(read.eventCount).toBe(BigInt(names.length));
  });

  it("the keeper tops up the trading venue after a rally on SOL", async () => {
    const key = await scratch.wallet("keeper");
    await cheat(node, "fork_airdrop", [key.address, 10 * SOL]);
    const config = {
      table: { markets: MARKETS },
      // As short as the keeper allows: the scenario waits on them in real time.
      intervals: { check: 5, due: 1, pending: 1, discover: 30, resend: 1, tick: 0.1 },
      http: { host: "127.0.0.1", port: 0 },
    };
    const configFile = scratch.write("keeper.json", JSON.stringify(config));
    const lines: string[] = [];
    const io = (stop: AbortSignal, listening?: (at: { readonly port: number }) => void) => ({
      env: { KEEPER_CONFIG: configFile, KEEPER_RPC_URLS: node, KEEPER_KEYPAIR: key.file },
      readFile: (file: string) => readFile(file, "utf8"),
      write: (line: string) => {
        lines.push(line);
      },
      now: () => Date.now(),
      sleep,
      stop,
      ...(listening === undefined ? {} : { listening }),
    });
    const logged = () => lines.map((line) => JSON.parse(line) as LogLine);

    // `keeper table`, then its address in the configuration, as an operator does.
    const made = await keeper(["table"], io(new AbortController().signal));
    expect(made, lines.join("\n")).toBe(KEEPER_EXIT.ok);
    const table = logged().find(({ message }) =>
      message.startsWith("the lookup table is ready"),
    )?.lookupTable;
    expect(typeof table, lines.join("\n")).toBe("string");
    scratch.write("keeper.json", JSON.stringify({ ...config, lookupTable: table }));

    const stop = new AbortController();
    let port: number | undefined;
    const running = keeper(
      ["run"],
      io(stop.signal, (at) => {
        port = at.port;
      }),
    );
    try {
      const status = async () => {
        if (port === undefined) {
          return undefined;
        }
        const response = await fetch(`http://127.0.0.1:${port}/accounts/${account}`);
        return response.status === 200
          ? ((await response.json()) as { outcome: string; detail: Record<string, string> })
          : undefined;
      };
      const inBand = (s: Awaited<ReturnType<typeof status>>) => s?.outcome === "inBand";
      // In band before the rally: the keeper follows the account and leaves it.
      await until(status, inBand, 30_000, lines);
      // A price moves no money: what the account holds now is what the top-up starts from.
      const before = { margin: await margin(), owed: (await obligation()).owed };

      await cheat(node, "fork_scalePrice", ["phoenix", "SOL", SOL_RALLY]);
      // The log, not the status: the keeper asks the program again as soon as its remedy
      // lands, and the status says "inBand" again within a tick.
      const remedies = () => logged().filter(({ message }) => message === "landed");
      const [landed] = await until(remedies, (found) => found.length > 0, KEEPER_WITHIN, lines);
      expect(landed?.account).toBe(account);
      expect(landed?.what).toBe("topUpTrading");
      const signature = landed?.signature as Signature;
      await expectLanded(rpc, signature);
      // Sent with the table `keeper table` made, which held the accounts it loaded.
      const sent = await rpc
        .getTransaction(signature, {
          commitment: "confirmed",
          encoding: "json",
          maxSupportedTransactionVersion: 0,
        })
        .send();
      const message = sent?.transaction.message;
      const lookups =
        message !== undefined && "addressTableLookups" in message
          ? message.addressTableLookups
          : [];
      expect(lookups.map(({ accountKey }) => accountKey)).toEqual([table]);
      const loaded = sent?.meta?.loadedAddresses;
      expect((loaded?.writable.length ?? 0) + (loaded?.readonly.length ?? 0)).toBeGreaterThan(0);

      // The program's own account of it: the keeper called the top-up, which borrowed and
      // deposited the same amount.
      const { transactions } = await readHistory(rpc, account, { limit: 1 });
      expect(transactions[0]?.signature).toBe(signature);
      const protectedEvent = transactions[0]?.events.find(
        (event): event is ProtectedEvent => event.name === "Protected",
      );
      expect(protectedEvent?.remedy).toBe(INSTRUCTION_TAG.topUpTrading);
      expect(protectedEvent?.caller).toBe(key.address);
      const amount = protectedEvent?.amount ?? 0n;
      expect(amount).toBeGreaterThan(0n);
      const after = { margin: await margin(), owed: (await obligation()).owed };
      expect(after.margin.collateral - before.margin.collateral).toBe(amount);
      expect(after.owed - before.owed).toBeGreaterThanOrEqual(amount);
      expect(after.owed - before.owed).toBeLessThan(amount + 10_000n);

      // Back in band, and nothing more to send.
      await until(status, inBand, 30_000, lines);
      expect(remedies()).toHaveLength(1);
    } finally {
      stop.abort();
      expect(await running, lines.join("\n")).toBe(KEEPER_EXIT.ok);
    }
  });

  it("close-all takes everything back to the owner's wallet", async () => {
    const lent = await obligation();
    const trading = await margin();
    const lines: string[] = [];
    const code = await closeAll(
      [
        "run",
        "--keypair",
        owner.file,
        "--url",
        node,
        "--yes",
        // The rally cost more than the margin holds: the owner's USDC repays the rest.
        "--top-up",
        "--wait",
        "3600",
      ],
      {
        readFile: (file) => readFile(file, "utf8"),
        write: (line) => {
          lines.push(line);
        },
        ask: () => Promise.resolve(false),
        // Waiting is the fork's clock moving: Phoenix's queue and windows are in slots.
        sleep: async (ms) => {
          await cheat(node, "fork_warp", [Math.max(1, Math.ceil(ms / 1_000))]);
        },
      },
    );
    expect(code, lines.join("\n")).toBe(CLOSE_ALL_EXIT.done);

    // Nothing is left on Kamino: klend closed the obligation, or it holds nothing.
    const left = await findKaminoObligations(rpc, account);
    for (const { obligation: read } of left) {
      expect(read.deposits).toEqual([]);
      expect(read.borrows).toEqual([]);
    }
    // Nor on Phoenix.
    const after = await margin();
    expect(after.positionCount).toBe(0);
    expect(after.collateral).toBe(0n);
    expect((await solPosition()).baseLots).toBe(0n);
    // Nor in the account's token accounts: close-all closed them.
    expect(await chain.tokenAccounts(account)).toEqual([]);

    // The owner has the JLP back, and the USDC the account was worth, less what closing the
    // short cost: its fee and its slippage, at most the account's.
    const [jlp, usdc] = await readTokenBalances(rpc, owner.address, [JLP_MINT, USDC_MINT]);
    expect(jlp).toBe(lent.jlp);
    const worth = WALLET_USDC + trading.effectiveCollateral - lent.owed;
    const closing = (SHORT * BigInt(HEDGED_JLP.settings.maxSlippage + 10)) / 10_000n;
    expect(usdc).toBeLessThanOrEqual(worth);
    expect(usdc).toBeGreaterThan(worth - closing);
  });
});

/** A line of the keeper's JSON log: the fields the scenario reads. */
interface LogLine {
  readonly message: string;
  readonly account?: string;
  readonly what?: string;
  readonly signature?: string;
  readonly lookupTable?: string;
}

/** Resolves after `ms`, or at once when `signal` aborts, as the keeper's `Io` asks. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Asks `read` every 200 ms until `done` holds of its answer, for `within` ms at most. */
async function until<T>(
  read: () => T | Promise<T>,
  done: (value: T) => boolean,
  within: number,
  log: readonly string[],
): Promise<T> {
  const deadline = Date.now() + within;
  for (;;) {
    const value = await read();
    if (done(value)) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `not within ${within / 1_000} s; last ${JSON.stringify(value)}\n${log.join("\n")}`,
      );
    }
    await sleep(200);
  }
}
