/**
 * What the account's owner does (docs/ux/flows.md): adds and withdraws funds, borrows and
 * repays, changes the autopilot's mode. The chain and the wallet are the test's own
 * (`chain.ts`, `owner.ts`): no check reaches a network, and nothing is really signed.
 */
import type { Page } from "@playwright/test";
import {
  type Address,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import {
  BALLAST_PROGRAM_ADDRESS,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_ORDERBOOKS,
} from "../../../packages/sdk/src/index.js";
import { accountVector, type Chain, OWNER, ownerChain, STRANGER, type Stored } from "./chain.js";
import {
  connectWallet,
  ONBOARDER,
  placed,
  type Served,
  serve,
  sign,
  signaturesAsked,
} from "./owner.js";
import { expect, expectAccessible, open, PHONE, test } from "./support.js";

test.use({ chain: "served" });

let chain: Chain;
test.beforeAll(async () => {
  chain = await ownerChain();
});

/** Opens `page` of the account as its owner. */
async function asOwner(page: Page, at: string, owner: Address = OWNER): Promise<Served> {
  const served = await serve(page, chain);
  await connectWallet(page, owner);
  await open(page, `/account/${chain.account}/${at}`);
  return served;
}

const amount = (page: Page) => page.getByLabel(/^Amount/u);
const status = (page: Page) => page.locator(".tx-status");

test("the owner withdraws margin: a preview, the fee before the signature, then the funds", async ({
  page,
}) => {
  const served = await asOwner(page, "withdraw");
  await page.getByRole("radio", { name: "Phoenix margin" }).check();
  await amount(page).fill("100");
  // $1,260 of margin over $140 of maintenance, then $1,160 over it.
  await expect(page.getByRole("row", { name: "Phoenix margin level 900% 829%" })).toBeVisible();
  // Headroom is beyond the search before and after: the venue's level gives the verdict.
  await expect(page.getByText("Risk goes up")).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(status(page)).toHaveText("Waiting for signature");
  // 5,000 lamports for the signature, and 2,000 micro-lamports for each of 133,000 units.
  await expect(page.getByText("Network fee for this transaction: 0.000005266 SOL.")).toBeVisible();
  expect(served.sent).toEqual([]);

  await sign(page);
  await expect(page.getByRole("heading", { name: "Funds withdrawn" })).toBeVisible();
  expect(served.sent).toHaveLength(1);
});

test("a signature the owner refuses changes nothing, and the form stays as it was", async ({
  page,
}) => {
  const served = await asOwner(page, "withdraw");
  await amount(page).fill("25");
  await page.getByRole("button", { name: "Withdraw", exact: true }).click();
  await sign(page, false);
  await expect(page.getByText("Signature cancelled. Nothing changed.")).toBeVisible();
  await expect(amount(page)).toHaveValue("25");
  expect(served.sent).toEqual([]);
});

test("what the program would refuse is said before the wallet is asked", async ({ page }) => {
  const served = await asOwner(page, "loan");
  // `AboveBorrowCap`, from the third instruction.
  served.refusal = { InstructionError: [2, { Custom: 0xba110600 }] };
  await amount(page).fill("500");
  await page.getByRole("button", { name: "Borrow", exact: true }).click();
  await expect(page.getByText(/the Kamino debt would be too close to liquidation/u)).toBeVisible();
  expect(await signaturesAsked(page)).toBe(0);
  expect(served.sent).toEqual([]);
});

test("the owner adds collateral from the wallet", async ({ page }) => {
  const served = await asOwner(page, "deposit");
  await page.getByRole("radio", { name: "Kamino collateral" }).check();
  await expect(page.getByText("Available: 500 JLP")).toBeVisible();
  await expect(page.getByText("Enter an amount to see what changes.")).toBeVisible();
  await amount(page).fill("120.5");
  await expect(page.getByRole("row", { name: "Kamino debt load 34% 33%" })).toBeVisible();
  await expect(page.getByText("Risk goes down")).toBeVisible();
  await page.getByRole("button", { name: "Add funds", exact: true }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "Funds added" })).toBeVisible();
  await expect(page.getByText("120.5 JLP is now here: Kamino collateral.")).toBeVisible();
  expect(served.sent).toHaveLength(1);
});

test("an amount above what is available is refused in the form, in words", async ({ page }) => {
  await asOwner(page, "deposit");
  await page.getByRole("radio", { name: "Kamino collateral" }).check();
  await amount(page).fill("501");
  await expect(page.getByRole("alert")).toContainText("More than is available");
  await page.getByRole("button", { name: "Max" }).click();
  await expect(amount(page)).toHaveValue("500");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the owner borrows against the collateral, then the loan is taken", async ({ page }) => {
  const served = await asOwner(page, "loan");
  await expect(page.getByText(/\$4,000/u).first()).toBeVisible();
  await amount(page).fill("500");
  await expect(page.getByText("Risk goes up")).toBeVisible();
  await page.getByRole("button", { name: "Borrow", exact: true }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "Loan taken" })).toBeVisible();
  expect(served.sent).toHaveLength(1);
});

test("turning the autopilot off is previewed, signed, and waits for its delay", async ({
  page,
}) => {
  const served = await asOwner(page, "autopilot");
  await page.getByRole("radio", { name: /^Off/u }).check();
  await expect(page.getByText("Mode “Protect” → “Off”")).toBeVisible();
  await expect(page.getByText(/protection gets weaker/u)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(page.getByText(/Network fee for this transaction: 0\.\d+\sSOL\./u)).toBeVisible();
  await sign(page);
  await expect(page.getByText(/^Takes effect in .+: protection gets weaker/u)).toBeVisible();
  expect(served.sent).toHaveLength(1);
});

test.describe("on data that is out of date", () => {
  test.use({ expectedErrors: /reading the account|Failed to load resource/u });

  /** The next reading, half a minute later, fails. */
  async function goStale(page: Page, served: Served): Promise<void> {
    served.down = true;
    await page.clock.fastForward(31_000);
    await expect(page.getByText("Data is out of date").first()).toBeVisible();
  }
  const unavailable = ["aria-disabled", "true"] as const;

  test("a withdrawal from a venue is unavailable, with the reason; free USDC may leave", async ({
    page,
  }) => {
    await page.clock.install();
    const served = await asOwner(page, "withdraw");
    await page.getByRole("radio", { name: "Phoenix margin" }).check();
    await amount(page).fill("100");
    const withdraw = page.getByRole("button", { name: "Withdraw", exact: true });
    await expect(withdraw).not.toHaveAttribute(...unavailable);

    await goStale(page, served);
    await expect(withdraw).toHaveAttribute(...unavailable);
    await expect(withdraw).toHaveAccessibleDescription("Data is out of date");
    await withdraw.click({ force: true });
    expect(await signaturesAsked(page)).toBe(0);

    // Free USDC backs nothing.
    await page.getByRole("radio", { name: "Free USDC in the account" }).check();
    await expect(withdraw).not.toHaveAttribute(...unavailable);
  });

  test("borrowing is unavailable, and repaying stays", async ({ page }) => {
    await page.clock.install();
    const served = await asOwner(page, "loan");
    await goStale(page, served);
    await expect(page.getByRole("button", { name: "Borrow", exact: true })).toHaveAttribute(
      ...unavailable,
    );
    await page.getByRole("radio", { name: "Repay from wallet" }).check();
    await expect(page.getByRole("button", { name: "Repay", exact: true })).not.toHaveAttribute(
      ...unavailable,
    );
  });
});

test("on a phone the form fits the screen's width, wallet and all", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await asOwner(page, "loan");
  // Whole percents would show 34% twice: tenths show what borrowing $100 does.
  await amount(page).fill("100");
  await expect(page.getByText("Before 33.6%")).toBeVisible();
  await expect(page.getByText("After 34.5%")).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(PHONE.width);
  await expectAccessible(page);
});

test("another wallet only looks: the forms are the owner's alone", async ({ page }) => {
  await asOwner(page, "deposit", STRANGER);
  await expect(page.getByRole("heading", { name: "View only" })).toBeVisible();
  await expect(page.getByText("Only the owner can act.")).toBeVisible();
  await expect(amount(page)).toHaveCount(0);
});

test("the overview says what the autopilot does now, why, and what it changes", async ({
  page,
}) => {
  // Calm: margin is at the autopilot's target.
  await serve(page, chain);
  await open(page, `/account/${chain.account}`);
  const autopilot = page.locator(".card-autopilot");
  await expect(autopilot.getByText("The autopilot has nothing to do now.")).toBeVisible();

  // $700 of margin over $140 of maintenance is 500%, under the account's 600% minimum.
  await page.unrouteAll();
  await serve(page, await ownerChain(700_000_000n));
  // Not `open`: it waits for the spinners to go, and "the autopilot is acting" keeps one.
  await page.goto(`/account/${chain.account}`);
  await expect(
    autopilot.getByText("The autopilot is borrowing $560.00 on Kamino and adding it to Phoenix."),
  ).toBeVisible();
  await expect(
    autopilot.getByText("Phoenix margin level fell to 500%, below the 600% minimum."),
  ).toBeVisible();
  await expect(autopilot.getByText("Phoenix margin level: 500% → 900%")).toBeVisible();
  await expectAccessible(page);
});

test("the owner closes everything step by step: the command line tool's run, asked about before each signature", async ({
  page,
}) => {
  // A chain of this check's own: it closes the position.
  const closing = await ownerChain();
  const served = await serve(page, closing);
  await connectWallet(page, OWNER);
  await open(page, `/account/${closing.account}/close`);
  await page.getByRole("button", { name: "Start closing" }).click();

  const log = page.getByRole("log", { name: "Closing progress" });
  const ask = page.getByRole("group", { name: "Sign and send it?" });
  // Positions first: the whole short, bought back, read from Hawkeye's views.
  await expect(log).toContainText("The Crossfeed account");
  await expect(log).toContainText("The next transaction (positions)");
  await expect(log).toContainText("reduce_position: buy 7000 base lots");
  await expect(ask).toBeVisible();
  await expectAccessible(page);
  expect(await signaturesAsked(page)).toBe(0);

  served.afterSend = () => {
    closing.lots.clear();
  };
  await ask.getByRole("button", { name: "Yes" }).click();
  await sign(page);
  await expect(log).toContainText("Landed");
  expect(served.sent).toHaveLength(1);

  // The chain is read again, and the next step is the margin's: the owner says no.
  await expect(log).toContainText("The next transaction (margin)");
  await expect(log).toContainText("withdraw_margin");
  await ask.getByRole("button", { name: "No, stop" }).click();
  await expect(page.getByText("Closing stopped")).toBeVisible();
  await expect(page.getByText(/stopped before the transaction, as you answered/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue closing" })).toBeVisible();
  expect(await signaturesAsked(page)).toBe(1);
  expect(served.sent).toHaveLength(1);
});

test("closing is the owner's: another wallet sees the estimate and why it cannot start", async ({
  page,
}) => {
  await asOwner(page, "close", STRANGER);
  const start = page.getByRole("button", { name: "Start closing" });
  await expect(start).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByText("Only the account’s owner can close it.")).toBeVisible();
});

test.describe("the autopilot's thresholds", () => {
  /** Opens the form with the values in force. */
  async function editing(page: Page): Promise<Served> {
    const served = await asOwner(page, "autopilot");
    await page.getByRole("button", { name: "Change the settings" }).click();
    return served;
  }
  const margin = (page: Page) => page.getByRole("group", { name: "Phoenix margin band" });

  test("a stricter threshold is previewed, signed, and in force at once", async ({ page }) => {
    const served = await editing(page);
    await expect(margin(page).getByLabel("Minimum, %")).toHaveValue("600");
    await margin(page).getByLabel("Minimum, %").fill("700");
    await expect(page.getByText("Phoenix margin band: Minimum: 600% → 700%")).toBeVisible();
    await expect(page.getByText(/right away: protection gets stricter/u)).toBeVisible();
    await expectAccessible(page);
    const card = page.locator(".card-settings-edit");
    await card.getByRole("button", { name: "Sign in wallet" }).click();
    await sign(page);
    await expect(card.getByText(/^Takes effect right away/u)).toBeVisible();
    expect(served.sent).toHaveLength(1);
  });

  test("a weaker one waits for the delay, and a value the rule refuses is said in words", async ({
    page,
  }) => {
    await editing(page);
    const minimum = margin(page).getByLabel("Minimum, %");
    await minimum.fill("500");
    await expect(page.getByText("Phoenix margin band: Minimum: 600% → 500%")).toBeVisible();
    const card = page.locator(".card-settings-edit");
    await expect(card.getByText(/^Takes effect in .+: protection gets weaker/u)).toBeVisible();

    const sign = card.getByRole("button", { name: "Sign in wallet" });
    await minimum.fill("950");
    await expect(
      page.getByText("The minimum must be below the target, and the target below the maximum."),
    ).toBeVisible();
    await expect(sign).toHaveCount(0);
    await minimum.fill("90");
    await expect(page.getByText(/The minimum must be above 100%/u)).toBeVisible();
    await minimum.fill("six");
    await expect(page.getByText("Enter a number with at most two decimal places.")).toBeVisible();
    await expect(minimum).toHaveAttribute("aria-invalid", "true");
    await expect(sign).toHaveCount(0);
  });
});

test("the owner opens the hedged JLP strategy: what it will be, then a step a signature", async ({
  page,
}) => {
  // An account with both venues open and nothing in them; the wallet holds 500 JLP.
  const empty = await ownerChain(0n, false);
  const served = await serve(page, empty);
  await connectWallet(page, OWNER);
  await open(page, `/account/${empty.account}`);
  await page.getByRole("button", { name: "Open a strategy" }).click();
  await amount(page).fill("400");

  // The account as it would be, and what the template cannot do on this account.
  await expect(page.getByText(/^Kamino loan: \$[\d,.]+$/u)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Shorts on Phoenix" })).toBeVisible();
  await expect(
    page.getByText("The account does not pin Phoenix’s BTC market", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText(/it needs 5 signatures/u)).toBeVisible();
  await expect(page.getByText(/^On past prices this strategy at 1× made/u)).toBeVisible();
  await expectAccessible(page);

  // Phoenix fills the first order by half, then everything it is asked.
  let orders = 0;
  served.afterSend = (wire) => {
    for (const order of placed(wire, empty)) {
      orders += 1;
      const filled = orders === 1 ? order.baseLots / 2n : order.baseLots;
      empty.lots.set(order.assetId, (empty.lots.get(order.assetId) ?? 0n) - filled);
    }
  };
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const step = page.locator(".card-strategy-step");
  const signIt = async () => {
    await step.getByRole("button", { name: "Sign in wallet" }).click();
    await sign(page);
  };
  for (const name of [
    /^Add 400\sJLP to Kamino as collateral$/u,
    /^Borrow \$[\d,.]+ on Kamino$/u,
    /^Add \$[\d,.]+ to Phoenix as margin$/u,
  ]) {
    await expect(step.getByRole("heading", { name })).toBeVisible();
    await signIt();
    await step.getByRole("button", { name: "Continue" }).click();
  }
  await expect(
    step.getByRole("heading", { name: /^Short [\d,.]+\sSOL on Phoenix$/u }),
  ).toBeVisible();
  await signIt();
  await expect(step.getByText(/did not fill the whole order within the slippage/u)).toBeVisible();
  await signIt();
  await step.getByRole("button", { name: "Continue" }).click();
  await expect(
    step.getByRole("heading", { name: /^Short [\d,.]+\sETH on Phoenix$/u }),
  ).toBeVisible();
  // ETH's book is crossed deeper than the order's transaction pays to match (T-87): the
  // wallet is not asked, and the step offers Phoenix's uncross crank, a transaction of its own.
  served.refusal = { InstructionError: [2, "ComputationalBudgetExceeded"] };
  await step.getByRole("button", { name: "Sign in wallet" }).click();
  await expect(step.getByText(/holds orders at old prices/u)).toBeVisible();
  expect(await signaturesAsked(page)).toBe(5);
  await expectAccessible(page);
  served.refusal = null;
  await step.getByRole("button", { name: "Clear old orders" }).click();
  await sign(page);
  await expect(step.getByText(/holds orders at old prices/u)).toHaveCount(0);
  const crank = read(served.sent.at(-1) ?? "");
  expect(crank.programs).toContain(PHOENIX_ETERNAL_ADDRESS);
  expect(crank.programs).not.toContain(BALLAST_PROGRAM_ADDRESS);
  await signIt();
  await step.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Strategy opened" })).toBeVisible();
  // Six steps and the crank.
  expect(served.sent).toHaveLength(7);
  // Both shorts are whole: the second SOL order asked only for what the first left.
  expect(orders).toBe(3);
  expect([...empty.lots.keys()].sort()).toEqual([0, 2]);
});

/** The transaction `wire` as the chain reads it: who signs it, and the accounts it names. */
function read(wire: string) {
  const { messageBytes, signatures } = getTransactionDecoder().decode(
    getBase64Encoder().encode(wire),
  );
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  return {
    signers: Object.keys(signatures),
    accounts: message.staticAccounts,
    programs:
      "instructions" in message
        ? message.instructions.map((one) => message.staticAccounts[one.programAddressIndex])
        : [],
  };
}

/** A chain where {@link OWNER} has no account yet, and the account as each step leaves it. */
async function beforeCreation() {
  const fresh = await ownerChain(0n, false);
  const accounts = fresh.accounts as Map<Address, Stored>;
  const opened = accounts.get(fresh.account) as Stored;
  accounts.delete(fresh.account);
  return {
    fresh,
    created: () => accounts.set(fresh.account, accountVector("the account create_account leaves")),
    pinned: () => accounts.set(fresh.account, opened),
  };
}

test("the owner creates an account a step a signature: the account, Phoenix's registration, its markets", async ({
  page,
}) => {
  const { fresh, created, pinned } = await beforeCreation();
  const served = await serve(page, fresh);
  await connectWallet(page, OWNER);
  await open(page, "/new");

  // The account and Kamino.
  await expect(page.getByText("A Phoenix trading account for margin and positions.")).toBeVisible();
  await expect(page.getByText("3 signatures needed")).toBeVisible();
  await expect(page.getByText("Network fees: 0.000005 SOL")).toBeVisible();
  await expectAccessible(page);
  served.afterSend = created;
  await page.getByRole("button", { name: "Create account" }).click();
  await sign(page);

  // Phoenix's registration: its API builds it, the owner signs, the API sends it.
  await expect(page.getByRole("heading", { name: "Register on Phoenix" })).toBeVisible();
  await expect(page.getByText("2 signatures needed")).toBeVisible();
  // The owner pays for Phoenix's signature too.
  await expect(page.getByText("Network fees: 0.00001 SOL")).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await expect(status(page)).toHaveText("Waiting for signature");
  expect(served.registered).toEqual([]);
  await sign(page);

  // Pinning Phoenix and the strategies' markets.
  await expect(page.getByRole("heading", { name: "Open Phoenix" })).toBeVisible();
  await expect(page.getByText("1 signature needed")).toBeVisible();
  served.afterSend = pinned;
  await page.getByRole("button", { name: "Open Phoenix" }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "Your account is ready" })).toBeVisible();
  await page.getByRole("button", { name: "Go to the account" }).click();
  await expect(page).toHaveURL(new RegExp(`/account/${fresh.account}$`, "u"));

  // The registration went to Phoenix alone, as Phoenix built it, for its signature too.
  expect(served.registered).toHaveLength(1);
  const registered = read(served.registered[0] ?? "");
  expect(registered.signers).toEqual([OWNER, ONBOARDER]);
  expect(registered.programs).toEqual([PHOENIX_ETERNAL_ADDRESS, PHOENIX_ETERNAL_ADDRESS]);
  // The chain got the account's creation and the pin, which names the three order books.
  expect(served.sent).toHaveLength(2);
  expect(read(served.sent[1] ?? "").accounts).toEqual(
    expect.arrayContaining(Object.values(PHOENIX_ORDERBOOKS)),
  );
});

test("a registration Phoenix's API built wrong is not signed", async ({ page }) => {
  const { fresh, created } = await beforeCreation();
  created();
  const served = await serve(page, fresh);
  // An instruction of another program, which the owner would sign as its payer.
  served.tamper = (answer) => {
    const [first] = answer.instructions;
    if (first !== undefined) {
      first.programId = "11111111111111111111111111111111";
    }
    return answer;
  };
  await connectWallet(page, OWNER);
  await open(page, "/new");
  await expect(
    page.getByRole("heading", { name: "Phoenix didn’t activate the account" }),
  ).toBeVisible();
  await expect(page.getByText(/contact support with code phoenix-answer/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "Register", exact: true })).toHaveCount(0);
  expect(await signaturesAsked(page)).toBe(0);
  expect(served.registered).toEqual([]);
});

test("an account without Phoenix is sent from the strategy to finish its creation", async ({
  page,
}) => {
  const { fresh, created } = await beforeCreation();
  created();
  await serve(page, fresh);
  await connectWallet(page, OWNER);
  await open(page, `/account/${fresh.account}/strategy`);
  await page.getByRole("button", { name: "Finish creating the account" }).click();
  await expect(page.getByRole("heading", { name: "Register on Phoenix" })).toBeVisible();
});
