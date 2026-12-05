/**
 * Before a live run on mainnet: is everything in place? Reads only, signs nothing.
 *
 *   SOLANA_RPC_URL=… node dist/main.js [--owner <wallet>] [--keeper <url>] [--program <id>]
 *
 * The RPC's address may carry a provider's key, so only its host is printed.
 */
import { parseArgs } from "node:util";
import { Chain } from "@ballast/close-all";
import {
  BALLAST_PROGRAM_ADDRESS,
  decodeBboView,
  decodeKaminoReserve,
  decodeOrderbookHeader,
  EVENT_AUTHORITY_ADDRESS,
  fetchPhoenixMarkets,
  findEventAuthorityAddress,
  findOwnerAccounts,
  JLP_MINT,
  JLP_RESERVE_ADDRESS,
  PHOENIX_HAWKEYE_ADDRESS,
  PHOENIX_ORDERBOOKS,
  phoenixSplinesAddress,
  phoenixTraderAddress,
  phoenixTraderCanDeposit,
  readTokenBalances,
  sfToMicroUsd,
  USDC_MINT,
  USDC_RESERVE_ADDRESS,
  viewBboInstruction,
} from "@ballast/sdk";
import {
  type Address,
  address,
  createSolanaRpc,
  getBase64Encoder,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { programDataAddress, readProgramData, UPGRADEABLE_LOADER } from "./loader.js";
import { amount, type Finding, fail, info, ok, render, usd, warn } from "./report.js";

/** The address the SDK carries until the deploy key replaces it. */
const PLACEHOLDER = "Ba11ast1111111111111111111111111111111111111";
const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";
/** What the live run needs at least (runbook, step 8): rent, fees and one lot of each hedge. */
const MIN_SOL = 50_000_000n;
const MIN_JLP_MICRO_USD = 200_000_000n;

type Solana = Rpc<SolanaRpcApi>;
const bytes = (data: readonly [string, string]) => getBase64Encoder().encode(data[0]) as Uint8Array;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function checkRpc(rpc: Solana, url: string): Promise<Finding> {
  const started = performance.now();
  const slot = await rpc.getSlot().send();
  const ms = Math.round(performance.now() - started);
  const host = new URL(url).host;
  const detail = `${host} at slot ${slot}, ${ms} ms`;
  return url === PUBLIC_RPC
    ? warn("RPC", `${detail}: the public endpoint limits requests; set SOLANA_RPC_URL`)
    : ok("RPC", detail);
}

async function checkProgram(rpc: Solana, program: Address): Promise<Finding[]> {
  const found: Finding[] = [];
  if (program === PLACEHOLDER) {
    found.push(
      fail(
        "Program address",
        "still the SDK's placeholder: set the deployed address (docs/ops/mainnet-launch.md, step 2)",
      ),
    );
  }
  const { value } = await rpc.getAccountInfo(program, { encoding: "base64" }).send();
  if (value === null) {
    return [...found, fail("Program", `nothing at ${program}`)];
  }
  if (value.owner !== UPGRADEABLE_LOADER || !value.executable) {
    return [
      ...found,
      fail("Program", `${program} is not an upgradeable program (owner ${value.owner})`),
    ];
  }
  const dataAddress = programDataAddress(bytes(value.data));
  const data =
    dataAddress === null
      ? null
      : (await rpc.getAccountInfo(dataAddress, { encoding: "base64" }).send()).value;
  const read = data === null ? null : readProgramData(bytes(data.data));
  if (read === null) {
    return [...found, fail("Program", "its program data could not be read")];
  }
  found.push(
    ok(
      "Program",
      `${program}, ${read.size.toLocaleString("en-US")} bytes, deployed in slot ${read.slot}`,
    ),
  );
  found.push(
    read.authority === null
      ? warn("Upgrade authority", "none: the program is final and can never be fixed")
      : info("Upgrade authority", `${read.authority}: one key can upgrade the program (T-59)`),
  );
  const authority = await findEventAuthorityAddress(program);
  found.push(
    authority === EVENT_AUTHORITY_ADDRESS
      ? ok("Event authority", authority)
      : fail(
          "Event authority",
          `the SDK has ${EVENT_AUTHORITY_ADDRESS}, the program's is ${authority}`,
        ),
  );
  return found;
}

async function checkKamino(
  rpc: Solana,
): Promise<{ findings: Finding[]; jlpPriceMicro: bigint | null }> {
  const { value } = await rpc
    .getMultipleAccounts([JLP_RESERVE_ADDRESS, USDC_RESERVE_ADDRESS], { encoding: "base64" })
    .send();
  const [jlpAccount, usdcAccount] = value;
  if (jlpAccount == null || usdcAccount == null) {
    return {
      findings: [fail("Kamino", "the JLP market's reserves are missing")],
      jlpPriceMicro: null,
    };
  }
  const jlp = decodeKaminoReserve(bytes(jlpAccount.data));
  const usdc = decodeKaminoReserve(bytes(usdcAccount.data));
  const jlpPriceMicro = sfToMicroUsd(jlp.marketPriceSf, "down");
  const lendable = usdc.availableAmount;
  return {
    jlpPriceMicro,
    findings: [
      ok(
        "Kamino JLP",
        `price ${usd(jlpPriceMicro)}, borrow up to ${jlp.loanToValuePct}%, liquidated at ${jlp.liquidationThresholdPct}%`,
      ),
      lendable >= 1_000_000_000n
        ? ok("Kamino USDC", `${amount(lendable, usdc.mintDecimals)} USDC can be borrowed now`)
        : warn(
            "Kamino USDC",
            `only ${amount(lendable, usdc.mintDecimals)} USDC can be borrowed now`,
          ),
    ],
  };
}

async function checkPhoenix(rpc: Solana, payer: Address | null): Promise<Finding[]> {
  const found: Finding[] = [];
  try {
    const markets = await fetchPhoenixMarkets();
    const prices = ["SOL", "BTC", "ETH"].map((symbol) => {
      const market = markets.get(symbol);
      return market === undefined ? `${symbol} missing` : `${symbol} ${usd(market.markPrice)}`;
    });
    found.push(
      prices.some((p) => p.endsWith("missing"))
        ? fail("Phoenix API", prices.join(", "))
        : ok("Phoenix API", prices.join(", ")),
    );
  } catch (error) {
    found.push(
      warn(
        "Phoenix API",
        `no answer (${message(error)}): the site reads Phoenix from the chain instead`,
      ),
    );
  }
  const books = Object.entries(PHOENIX_ORDERBOOKS);
  const { value } = await rpc
    .getMultipleAccounts(
      books.map(([, book]) => book),
      { encoding: "base64" },
    )
    .send();
  const chain = new Chain(rpc);
  for (const [i, [asset, book]] of books.entries()) {
    const account = value[i];
    if (account == null) {
      found.push(fail(`Phoenix ${asset.toUpperCase()}`, `no order book at ${book}`));
      continue;
    }
    const header = decodeOrderbookHeader(bytes(account.data));
    if (payer === null) {
      found.push(ok(`Phoenix ${header.symbol}`, "order book on chain"));
      continue;
    }
    // Hawkeye's best bid and offer, simulated with the owner as the payer: nothing is sent.
    const splines = await phoenixSplinesAddress(book);
    const simulated = await chain.simulate(payer, [
      viewBboInstruction({ orderbook: book, splines }),
    ]);
    if (!simulated.ok || simulated.returnData?.programId !== PHOENIX_HAWKEYE_ADDRESS) {
      found.push(
        warn(
          `Phoenix ${header.symbol}`,
          "its best bid and offer could not be read: the owner pays the simulation and needs SOL",
        ),
      );
      continue;
    }
    const bbo = decodeBboView(simulated.returnData.data, true);
    const crossed = bbo.bestBid !== null && bbo.bestAsk !== null && bbo.bestBid >= bbo.bestAsk;
    found.push(
      crossed
        ? warn(
            `Phoenix ${header.symbol}`,
            "the book is crossed: the strategy's opening uncrosses it first, at a cost",
          )
        : bbo.bestBid === null || bbo.bestAsk === null
          ? warn(`Phoenix ${header.symbol}`, "one side of the book is empty")
          : ok(`Phoenix ${header.symbol}`, "order book on chain, not crossed"),
    );
  }
  return found;
}

async function checkKeeper(url: string): Promise<Finding> {
  try {
    const response = await fetch(new URL("/health", url), { signal: AbortSignal.timeout(5_000) });
    return response.ok
      ? ok("Keeper", `${new URL(url).host} answers /health`)
      : fail("Keeper", `${new URL(url).host} answers /health with ${response.status}`);
  } catch (error) {
    return fail("Keeper", `no answer from ${new URL(url).host} (${message(error)})`);
  }
}

async function checkOwner(
  rpc: Solana,
  owner: Address,
  program: Address,
  jlpPriceMicro: bigint | null,
): Promise<Finding[]> {
  const found: Finding[] = [];
  const lamports = (await rpc.getBalance(owner).send()).value;
  const sol = `${amount(lamports, 9)} SOL`;
  found.push(
    lamports >= MIN_SOL
      ? ok("Owner SOL", sol)
      : fail("Owner SOL", `${sol}: needs ${amount(MIN_SOL, 9)} for rent and fees`),
  );
  const [jlp = 0n, usdc = 0n] = await readTokenBalances(rpc, owner, [JLP_MINT, USDC_MINT]);
  const jlpValue = jlpPriceMicro === null ? null : (jlp * jlpPriceMicro) / 1_000_000n;
  const jlpText = `${amount(jlp, 6)} JLP${jlpValue === null ? "" : ` (${usd(jlpValue)})`}`;
  found.push(
    jlpValue === null
      ? info("Owner JLP", jlpText)
      : jlpValue >= MIN_JLP_MICRO_USD
        ? ok("Owner JLP", jlpText)
        : warn("Owner JLP", `${jlpText}: one lot of each hedge needs about $200–300 of JLP`),
  );
  found.push(info("Owner USDC", `${amount(usdc, 6)} USDC in the wallet`));
  const accounts = await findOwnerAccounts(rpc, owner, { programAddress: program });
  if (accounts.length === 0) {
    found.push(info("Accounts", "none yet: the site creates the first"));
    return found;
  }
  for (const account of accounts) {
    const trader = await phoenixTraderAddress(account);
    const { value } = await rpc.getAccountInfo(trader, { encoding: "base64" }).send();
    found.push(
      value === null
        ? warn(
            `Account ${account.slice(0, 4)}…`,
            "no Phoenix trader yet: finish the account's creation on the site",
          )
        : phoenixTraderCanDeposit(bytes(value.data))
          ? ok(`Account ${account.slice(0, 4)}…`, "Phoenix trader registered and active")
          : fail(
              `Account ${account.slice(0, 4)}…`,
              "Phoenix has not activated its trader yet: deposits to Phoenix fail",
            ),
    );
  }
  return found;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { owner: { type: "string" }, keeper: { type: "string" }, program: { type: "string" } },
  });
  // biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
  const url = process.env["SOLANA_RPC_URL"] ?? PUBLIC_RPC;
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    // Not even its host is printed: what is wrong with it may be the key.
    console.error("SOLANA_RPC_URL is not a URL.");
    return 2;
  }
  const rpc = createSolanaRpc(url);
  const program = address(values.program ?? BALLAST_PROGRAM_ADDRESS);
  const owner = values.owner === undefined ? null : address(values.owner);
  const findings: Finding[] = [];
  const step = async (label: string, run: () => Promise<Finding | Finding[]>) => {
    try {
      findings.push(...[await run()].flat());
    } catch (error) {
      findings.push(fail(label, message(error)));
    }
  };
  await step("RPC", () => checkRpc(rpc, url));
  await step("Program", () => checkProgram(rpc, program));
  let jlpPrice: bigint | null = null;
  await step("Kamino", async () => {
    const kamino = await checkKamino(rpc);
    jlpPrice = kamino.jlpPriceMicro;
    return kamino.findings;
  });
  await step("Phoenix", () => checkPhoenix(rpc, owner));
  if (values.keeper === undefined) {
    findings.push(warn("Keeper", "not checked: pass --keeper <url>"));
  } else {
    const keeper = values.keeper;
    await step("Keeper", () => checkKeeper(keeper));
  }
  if (owner === null) {
    findings.push(warn("Owner", "not checked: pass --owner <wallet>"));
  } else {
    await step("Owner", () => checkOwner(rpc, owner, program, jlpPrice));
  }
  const { text, code } = render(findings);
  // An error's text may quote the RPC's URL, and with it the key: only its host is printed.
  console.log(text.split(url).join(host));
  return code;
}

process.exitCode = await main();
