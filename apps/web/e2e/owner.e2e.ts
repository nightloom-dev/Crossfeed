/**
 * What the account's owner does: adds and withdraws funds, borrows and repays, changes the
 * autopilot's mode. The chain and the wallet are the test's own (`chain.ts`, `owner.ts`): no
 * check reaches a network, and nothing is really signed.
 */
import type { Page } from "@playwright/test";
import {
  type Address,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import {
  associatedTokenAddress,
  BALLAST_PROGRAM_ADDRESS,
  INSTRUCTION_TAG,
  JLP_MINT,
  PHOENIX_ETERNAL_ADDRESS,
  PHOENIX_ORDERBOOKS,
  USDC_MINT,
} from "../../../packages/sdk/src/index.js";
import {
  accountVector,
  type Chain,
  OWNER,
  ownerChain,
  STRANGER,
  type Stored,
  tokens,
} from "./chain.js";
import {
  connectWallet,
  ONBOARDER,
  placed,
  type Served,
  serve,
  sign,
  signaturesAsked,
} from "./owner.js";
import { expect, expectAccessible, open, PHONE, serveRates, test } from "./support.js";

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

  await page.getByRole("button", { name: /^Withdraw 100\sUSDC$/u }).click();
  await expect(status(page)).toHaveText("Waiting for signature");
  // 5,000 lamports for the signature, and 2,000 micro-lamports for each of 133,000 units.
  await expect(
    page.getByText(
      /^To change anything, reject the request in your wallet\. Network fee: 0\.0000053\sSOL, under \$0\.01\.$/u,
    ),
  ).toBeVisible();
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
  await page.getByRole("button", { name: /^Withdraw 25\s/u }).click();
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
  await page.getByRole("button", { name: /^Borrow 500\s/u }).click();
  await expect(page.getByText(/the Kamino debt would be too close to liquidation/u)).toBeVisible();
  expect(await signaturesAsked(page)).toBe(0);
  expect(served.sent).toEqual([]);
});

test("the owner adds collateral from the wallet", async ({ page }) => {
  const served = await asOwner(page, "deposit");
  await page.getByRole("radio", { name: "Kamino collateral" }).check();
  await expect(page.getByText("In your wallet: 500 JLP")).toBeVisible();
  await expect(page.getByText("Enter an amount to see what changes.")).toBeVisible();
  await amount(page).fill("120.5");
  await expect(page.getByRole("row", { name: "Kamino debt load 34% 33%" })).toBeVisible();
  await expect(page.getByText("Risk goes down")).toBeVisible();
  await page.getByRole("button", { name: /^Add 120\.5\sJLP$/u }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "Funds added" })).toBeVisible();
  await expect(page.getByText("120.5 JLP is now here: Kamino collateral.")).toBeVisible();
  expect(served.sent).toHaveLength(1);
});

/**
 * An account after "Close everything": klend closed the obligation with the last of the
 * collateral. Once a transaction is sent, the obligation is there again.
 */
async function closedObligation(page: Page) {
  const closed = await ownerChain(0n, false);
  const accounts = closed.accounts as Map<Address, Stored>;
  accounts.delete(closed.obligation.address);
  const served = await serve(page, closed);
  served.afterSend = () => accounts.set(closed.obligation.address, closed.obligation.stored);
  await connectWallet(page, OWNER);
  return { closed, served };
}

/** The Ballast instruction tags of the transaction `wire`, in order. */
function tags(wire: string): number[] {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (!("instructions" in message)) {
    return [];
  }
  return message.instructions
    .filter((one) => message.staticAccounts[one.programAddressIndex] === BALLAST_PROGRAM_ADDRESS)
    .map((one) => one.data?.[0] ?? -1);
}

test("after Close everything, adding collateral opens the Kamino position again first", async ({
  page,
}) => {
  const { closed, served } = await closedObligation(page);
  await open(page, `/account/${closed.account}/deposit`);
  await page.getByRole("radio", { name: "Kamino collateral" }).check();
  await expect(page.getByText(/^Kamino closed the account’s position/u)).toBeVisible();
  await amount(page).fill("10");
  await page.getByRole("button", { name: /^Add 10\sJLP$/u }).click();
  await sign(page);
  await sign(page);
  await expect(page.getByRole("heading", { name: "Funds added" })).toBeVisible();
  expect(served.sent.map(tags)).toEqual([
    [INSTRUCTION_TAG.openKamino],
    [INSTRUCTION_TAG.depositCollateral],
  ]);
});

test("after Close everything, opening the strategy opens the Kamino position again first", async ({
  page,
}) => {
  const { closed, served } = await closedObligation(page);
  await open(page, `/account/${closed.account}/strategy`);
  await amount(page).fill("400");
  await expect(page.getByText(/it needs 6 signatures/u)).toBeVisible();
  await page.getByRole("button", { name: "Open Hedged JLP", exact: true }).first().click();
  const step = page.locator(".card-strategy-step");
  await expect(step.getByRole("heading", { name: "Open the Kamino position again" })).toBeVisible();
  await step.getByRole("button", { name: /^Sign step \d$/u }).click();
  await sign(page);
  await expect(step.getByRole("heading", { name: /^Add 400\sJLP to Kamino/u })).toBeVisible();
  expect(served.sent.map(tags)).toEqual([[INSTRUCTION_TAG.openKamino]]);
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
  // Only the rise narrows, to where the autopilot trims the hedge: said as that, not liquidation.
  await expect(page.getByText(/^Headroom on a rise shrinks: past \+\d+%/u)).toBeVisible();
  await page.getByRole("button", { name: /^Borrow 500\s/u }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "Loan taken" })).toBeVisible();
  expect(served.sent).toHaveLength(1);
  // What it was borrowed for, a button away: margin from the account's free USDC.
  await page.getByRole("button", { name: /^Add 500\sUSDC to Phoenix margin$/u }).click();
  await expect(page).toHaveURL(/\/deposit\?amount=500&from=free$/u);
  await expect(page.getByRole("radio", { name: /^Phoenix margin/u })).toBeChecked();
  await expect(amount(page)).toHaveValue("500");
});

test("turning the autopilot off is previewed, signed, and waits for its delay", async ({
  page,
}) => {
  const served = await asOwner(page, "autopilot");
  await page.getByRole("radio", { name: /^Off/u }).check();
  await expect(page.getByText("Mode “Protect” → “Off”")).toBeVisible();
  await expect(page.getByText(/protection gets weaker/u)).toBeVisible();
  // The verdict names the liquidation the mode leaves to the owner.
  await expect(
    page.getByText(/^With the autopilot off, Phoenix liquidates the hedge if crypto rises \d+%\./u),
  ).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Switch off the autopilot" }).click();
  await expect(page.getByText(/Network fee: 0\.\d+\sSOL, under \$0\.01\./u)).toBeVisible();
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
    // The button names the amount: "Withdraw 100 USDC".
    const withdraw = page.getByRole("button", { name: /^Withdraw(\s|$)/u });
    await expect(withdraw).not.toHaveAttribute(...unavailable);

    await goStale(page, served);
    await expect(withdraw).toHaveAttribute(...unavailable);
    await expect(withdraw).toHaveAccessibleDescription("Data is out of date");
    await withdraw.click({ force: true });
    expect(await signaturesAsked(page)).toBe(0);

    // Free USDC backs nothing. Another source starts with an empty amount.
    await page.getByRole("radio", { name: "Free USDC in the account" }).check();
    await amount(page).fill("1");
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
    await amount(page).fill("1");
    await expect(page.getByRole("button", { name: /^Repay(\s|$)/u })).not.toHaveAttribute(
      ...unavailable,
    );
  });
});

test("on a phone the form fits the screen's width, wallet and all", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await asOwner(page, "loan");
  // Whole percents would show 34% twice: tenths show what borrowing $100 does.
  await amount(page).fill("100");
  // A row a line: before → after, and the rows that don't change folded into one.
  const load = page.locator(".change-list .change", { hasText: "Debt load" });
  await expect(load).toContainText(/33\.6%\s→\s.*34\.5%/u);
  await expect(page.locator(".change-list .change.is-same")).toContainText("Unchanged");
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(PHONE.width);
  await expectAccessible(page);
});

test("another wallet only looks: the forms are the owner's alone", async ({ page }) => {
  await asOwner(page, "deposit", STRANGER);
  await expect(page.getByRole("heading", { name: "View only" })).toBeVisible();
  await expect(page.getByText("Connect the owner’s wallet to act on it.")).toBeVisible();
  await expect(amount(page)).toHaveCount(0);
  // Nothing to switch between, and a way back.
  await expect(page.getByRole("navigation", { name: "Add or withdraw" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back to overview" })).toBeVisible();
});

test("the overview says what the autopilot does now, why, and what it changes", async ({
  page,
}) => {
  // Calm: margin is at the autopilot's target.
  await serve(page, chain);
  await open(page, `/account/${chain.account}`);
  const autopilot = page.locator(".card-autopilot");
  await expect(
    autopilot.getByText("Nothing to do now: both venues are within its settings."),
  ).toBeVisible();

  // $700 of margin over $140 of maintenance is 500%, under the account's 600% minimum.
  await page.unrouteAll();
  await serveRates(page);
  await serve(page, await ownerChain(700_000_000n));
  // Not `open`: it waits for the spinners to go, and "the autopilot is acting" keeps one.
  await page.goto(`/account/${chain.account}`);
  // At the top of the overview: what it does, why, what it changes, and that nothing is asked.
  const attention = page.locator(".attention");
  await expect(
    attention.getByText("The autopilot is borrowing $560 on Kamino and adding it to Phoenix."),
  ).toBeVisible();
  await expect(
    attention.getByText("Phoenix margin level fell to 500%, below the 600% minimum."),
  ).toBeVisible();
  await expect(attention.getByText("This brings Phoenix margin level to 900%.")).toBeVisible();
  await expect(attention.getByText(/^You don’t need to do anything/u)).toBeVisible();
  await expectAccessible(page);
});

test("the overview's yield is at today's rates, each named with its venue", async ({ page }) => {
  await asOwner(page, "");
  const card = page.locator(".card-figure").filter({ hasText: "Yield at today’s rates" });
  await expect(card).toBeVisible();
  await expect(
    card.getByText(
      /^Rates now: JLP 21\.4% a year \(Jupiter\), the USDC loan 5\.2% \(Kamino\), funding on the shorts 10\.7% \(Phoenix\)\./u,
    ),
  ).toBeVisible();
  // The loan's rate in where the money is: Kamino's, not the example's.
  await expect(page.locator(".card-money").getByText("≈\u00a05.2% a year")).toBeVisible();
});

test("rates a venue didn't give leave the yield an example, and say so", async ({ page }) => {
  await serveRates(page, { jlpAprPct: null });
  await asOwner(page, "");
  await expect(
    page.getByText("Today’s rates couldn’t be read from Jupiter, Kamino and Phoenix."),
  ).toBeVisible();
  await expect(page.getByText("Yield at today’s rates")).toHaveCount(0);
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

  // Each step is asked at the step: its own name on the button, and a way to stop.
  const now = page.locator(".close-steps li[aria-current='step']");
  await expect(now).toContainText("Cancel orders and close Phoenix positions");
  await expect(now.getByText("Now")).toBeVisible();
  // The tool's own lines are there for whoever opens them.
  await page.getByRole("button", { name: "Technical details" }).click();
  const log = page.getByRole("log", { name: "Closing progress" });
  await expect(log).toContainText("The Crossfeed account");
  await expect(log).toContainText("The next transaction (positions)");
  await expect(log).toContainText("reduce_position: buy 7000 base lots");
  await expectAccessible(page);
  expect(await signaturesAsked(page)).toBe(0);

  served.afterSend = () => {
    closing.lots.clear();
  };
  await expect(page.getByText("Waiting for you: sign step 1.")).toBeVisible();
  await now.getByRole("button", { name: "Sign step 1" }).click();
  await sign(page);
  await expect(log).toContainText("Landed");
  expect(served.sent).toHaveLength(1);

  // The chain is read again, and the next step is the margin's: the owner stops there.
  await expect(now).toContainText("Withdraw margin from Phoenix");
  await expect(page.locator(".close-steps li.is-done")).toContainText("Done");
  await now.getByRole("button", { name: "Stop here" }).click();
  await expect(page.getByText("Closing stopped", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Closing stopped before step 2, “Withdraw margin from Phoenix”.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByText(/the account is no longer hedged/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue closing" })).toBeVisible();
  expect(await signaturesAsked(page)).toBe(1);
  expect(served.sent).toHaveLength(1);
});

test("an account left with only tokens of its own closes them too: the step is on the list, with its button", async ({
  page,
}) => {
  // No position and no loan, as after an earlier run: 0.7 JLP and a few millionths of a USDC
  // in the account's own token accounts. The estimate lists no step for them; the tool has one.
  const leftovers = await ownerChain(0n, false, 25n);
  const accounts = leftovers.accounts as Map<Address, Stored>;
  const [jlp, usdc] = await Promise.all([
    associatedTokenAddress(leftovers.account, JLP_MINT),
    associatedTokenAddress(leftovers.account, USDC_MINT),
  ]);
  accounts.set(jlp, tokens(700_000n, JLP_MINT, leftovers.account));
  const served = await serve(page, leftovers);
  served.afterSend = () => {
    accounts.delete(jlp);
    accounts.delete(usdc);
  };
  await connectWallet(page, OWNER);
  await open(page, `/account/${leftovers.account}/close`);
  await page.getByRole("button", { name: "Start closing" }).click();

  // The tool's last phase is a step of the list, numbered after the others, and asked there.
  const now = page.locator(".close-steps li[aria-current='step']");
  await expect(now).toContainText("Send remaining balances to your wallet");
  await expect(page.locator(".close-steps li")).toHaveCount(4);
  await expect(page.getByText("Waiting for you: sign step 4.")).toBeVisible();
  await now.getByRole("button", { name: "Sign step 4" }).click();
  await sign(page);

  await expect(page.getByRole("heading", { name: "Everything is closed" })).toBeVisible();
  await expect(
    page.locator(".close-steps li").nth(3).locator('a[href^="https://solscan.io/tx/"]'),
  ).toBeVisible();
  expect(served.sent).toHaveLength(1);
  expect(await signaturesAsked(page)).toBe(1);
});

test("a transaction of a phase with no step on the list is asked about in the run's card", async ({
  page,
}) => {
  // The autopilot's withdrawal waits: closing finishes it first, and the list has no step for it.
  const withdrawing = await ownerChain();
  (withdrawing.accounts as Map<Address, Stored>).set(
    withdrawing.account,
    accountVector("a withdrawal the autopilot asked for"),
  );
  const served = await serve(page, withdrawing);
  await connectWallet(page, OWNER);
  await open(page, `/account/${withdrawing.account}/close`);
  await page.getByRole("button", { name: "Start closing" }).click();

  const run = page.locator(".card-close-run");
  await expect(run.getByText("The next transaction is ready. Sign it?")).toBeVisible();
  await expect(page.locator(".close-steps li[aria-current='step']")).toHaveCount(0);
  const yes = run.getByRole("button", { name: "Yes, continue" });
  await expect(yes).toBeFocused();
  await expectAccessible(page);
  await yes.click();
  await expect(run.getByText("Confirm the next transaction in your wallet.")).toBeVisible();
  await sign(page);
  await page.getByRole("button", { name: "Technical details" }).click();
  await expect(page.getByRole("log", { name: "Closing progress" })).toContainText(
    "The next transaction (autopilot)",
  );
  await expect(page.getByRole("log", { name: "Closing progress" })).toContainText("Landed");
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
    await page.getByRole("button", { name: "Edit settings" }).click();
    return served;
  }
  const margin = (page: Page) => page.getByRole("group", { name: "Phoenix margin band" });
  /** A value's "before → after" in the preview beside the form, where it is a pair, not a row. */
  const changed = (page: Page, name: string) =>
    page
      .locator(".settings-outcome .change")
      .filter({ has: page.getByRole("term").filter({ hasText: name }) })
      .getByRole("definition");

  test("a stricter threshold is previewed, signed, and in force at once", async ({ page }) => {
    const served = await editing(page);
    await expect(margin(page).getByLabel("Minimum, %")).toHaveValue("600");
    await margin(page).getByLabel("Minimum, %").fill("700");
    // The value that changes is a pair of the preview beside the form, its effect said under it.
    await expect(changed(page, "Phoenix margin minimum")).toHaveText("Before600% → After700%");
    await expect(
      page.getByText(/top up Phoenix sooner: below 700% instead of 600%/u),
    ).toBeVisible();
    await expect(page.getByText(/right away: protection gets stricter/u)).toBeVisible();
    await expectAccessible(page);
    const card = page.locator(".card-settings-edit");
    // What the change does and its button stay beside the form.
    await page.getByRole("button", { name: "Save the new thresholds" }).click();
    await sign(page);
    await expect(card.getByText(/^Takes effect right away/u)).toBeVisible();
    expect(served.sent).toHaveLength(1);
  });

  test("a weaker one waits for the delay, and a value the rule refuses is said in words", async ({
    page,
  }) => {
    await editing(page);
    const minimum = margin(page).getByLabel("Minimum, %");
    await expect(minimum).toHaveAccessibleDescription("Default: 600%");
    await minimum.fill("500");
    await expect(changed(page, "Phoenix margin minimum")).toHaveText("Before600% → After500%");
    const card = page.locator(".card-settings-edit");
    await expect(page.getByText(/^Takes effect in .+: protection gets weaker/u)).toBeVisible();

    const sign = page.getByRole("button", { name: "Save the new thresholds" });
    await minimum.fill("950");
    // The button stays where it was, unavailable, and says why; the reason is under the band,
    // with the two values that clash marked, and only those.
    await expect(sign).toHaveAttribute("aria-disabled", "true");
    await expect(sign).toHaveAccessibleDescription("Fix the marked values first.");
    await expect(
      margin(page).getByText("The minimum (950%) must be below the target (900%)."),
    ).toBeVisible();
    await expect(margin(page).getByLabel("Target, %")).toHaveAttribute("aria-invalid", "true");
    await expect(margin(page).getByLabel("Maximum, %")).not.toHaveAttribute("aria-invalid");
    await minimum.fill("90");
    await expect(page.getByText(/The minimum must be above 100%/u)).toBeVisible();
    await minimum.fill("six");
    await expect(page.getByText("Enter a number with at most two decimal places.")).toBeVisible();
    await expect(minimum).toHaveAttribute("aria-invalid", "true");
    await minimum.fill("");
    await expect(page.getByText("Enter a number.", { exact: true })).toBeVisible();
    await expect(sign).toHaveAttribute("aria-disabled", "true");
    // The defaults are a button away.
    await card.getByRole("button", { name: "Reset to Hedged JLP defaults" }).click();
    await expect(minimum).toHaveValue("600");
    await expect(minimum).not.toHaveAttribute("aria-invalid");
  });
});

test("USDC added before opening doesn't read as the strategy running", async ({ page }) => {
  // Both venues open, nothing in them but 40 USDC of free USDC.
  const funded = await ownerChain(0n, false, 40_000_000n);
  await serve(page, funded);
  await connectWallet(page, OWNER);
  await open(page, `/account/${funded.account}/strategy`);
  await expect(amount(page)).toBeVisible();
  await expect(page.getByText("Hedged JLP is already running on this account")).toHaveCount(0);
});

test("the owner opens the hedged JLP strategy: what it will be, then a step a signature", async ({
  page,
}) => {
  // An account with both venues open and nothing in them; the wallet holds 500 JLP.
  const empty = await ownerChain(0n, false);
  const served = await serve(page, empty);
  await connectWallet(page, OWNER);
  await open(page, `/account/${empty.account}`);
  await page.getByRole("button", { name: "Open Hedged JLP" }).click();
  await amount(page).fill("400");

  // The account as it would be, and what the template cannot do on this account.
  // What's inside, each part in dollars: collateral, loan, margin and a short per asset.
  const inside = page.locator(".card", {
    has: page.getByRole("heading", { name: "What’s inside" }),
  });
  await expect(inside.getByText(/^400\sJLP · \$[\d,]+$/u)).toBeVisible();
  await expect(inside.getByText(/^[\d.]+\sSOL · \$[\d,]+$/u)).toBeVisible();
  await expect(
    page.getByText("No BTC short: Phoenix markets are fixed when an account is created", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByText(/it needs 5 signatures/u)).toBeVisible();
  await expect(page.getByText(/^On past prices this strategy at 1× earned/u)).toBeVisible();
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
  // "At a glance" by the amount and the end of the preview open it alike.
  await page.getByRole("button", { name: "Open Hedged JLP", exact: true }).first().click();
  const step = page.locator(".card-strategy-step");
  const signIt = async () => {
    await step.getByRole("button", { name: /^Sign step \d$/u }).click();
    await sign(page);
  };
  for (const name of [
    /^Add 400\sJLP to Kamino as collateral$/u,
    /^Borrow [\d,.]+\sUSDC on Kamino$/u,
    /^Add [\d,.]+\sUSDC to Phoenix as margin$/u,
  ]) {
    await expect(step.getByRole("heading", { name })).toBeVisible();
    await signIt();
  }
  // A step confirmed whole moves on at once: no "Continue" between signatures.
  await expect(page.getByText("Step 3 is confirmed on chain.")).toBeVisible();
  await expect(
    step.getByRole("heading", { name: /^Short [\d,.]+\sSOL on Phoenix$/u }),
  ).toBeVisible();
  await signIt();
  await expect(step.getByText(/did not fill the whole order within the slippage/u)).toBeVisible();
  await signIt();
  await expect(
    step.getByRole("heading", { name: /^Short [\d,.]+\sETH on Phoenix$/u }),
  ).toBeVisible();
  // ETH's book is crossed deeper than the order's transaction pays to match (T-87): the
  // wallet is not asked, and the step offers Phoenix's uncross crank, a transaction of its own.
  served.refusal = { InstructionError: [2, "ComputationalBudgetExceeded"] };
  await step.getByRole("button", { name: /^Sign step \d$/u }).click();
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

  await expect(page.getByRole("heading", { name: "Strategy opened" })).toBeVisible();
  // Each transaction that landed, named by its step: the first is the collateral's.
  await expect(page.locator(".tx-list li").first()).toContainText(
    /^Add 400\sJLP to Kamino as collateral · /u,
  );
  expect(await page.locator(".tx-list li").count()).toBeGreaterThanOrEqual(5);
  // Six steps and the crank.
  expect(served.sent).toHaveLength(7);
  // Both shorts are whole: the second SOL order asked only for what the first left.
  expect(orders).toBe(3);
  expect([...empty.lots.keys()].sort()).toEqual([0, 2]);
});

test("the overview shows how much of JLP's crypto the hedge covers, and the owner grows it back", async ({
  page,
}) => {
  // 4,000 JLP against a 70 SOL short: ETH is unhedged, BTC has no market on this account.
  const drifted = await ownerChain();
  const served = await serve(page, drifted);
  await connectWallet(page, OWNER);
  await open(page, `/account/${drifted.account}`);
  const card = page.locator(".card-hedge");
  // The SOL short beyond SOL's share covers no ETH or BTC: 73%, not 80%.
  await expect(card.getByText("73%", { exact: true })).toBeVisible();
  // The banner says the drift: the card doesn't say it again.
  await expect(card.getByText(/part of its crypto is unhedged/u)).toHaveCount(0);
  // Each asset apart: BTC has no market here, ETH no short.
  await expect(card.getByText(/in JLP, no market on this account$/u)).toBeVisible();
  await expect(card.getByText(/^no short, .* in JLP · 0%$/u)).toBeVisible();
  // At the top, the one thing that waits for the owner: the drift, and both ways to fix it.
  const attention = page.locator(".attention");
  await expect(attention.getByText("The hedge covers 73% of JLP’s crypto")).toBeVisible();
  await expect(attention.getByRole("link", { name: "Rebalance hedge" })).toBeVisible();
  await expect(attention.getByRole("link", { name: /^Add [\d,]+ JLP$/u })).toHaveAttribute(
    "href",
    /\/deposit\?amount=\d+$/u,
  );
  await expect(card.getByRole("link")).toHaveCount(0);
  await attention.getByRole("link", { name: "Rebalance hedge" }).click();

  await expect(page.getByRole("heading", { name: "Rebalance hedge", level: 1 })).toBeVisible();
  await expect(
    page.getByText(
      /^The hedge now covers 73% of JLP’s crypto\. With the new shorts it covers 85%\.$/u,
    ),
  ).toBeVisible();
  // What signing changes, before the signature, as on every form that signs.
  const preview = page.locator(".preview");
  // The verdict says what it gains first: BTC, with no market here, stays out of the share.
  await expect(
    preview.getByText("Price risk goes down: the hedge covers 85% of JLP’s crypto, up from 73%."),
  ).toBeVisible();
  await expect(preview.getByRole("table").getByText("ETH short")).toBeVisible();
  await expect(preview.getByRole("table").getByText("Phoenix margin level")).toBeVisible();
  await expectAccessible(page);
  served.afterSend = (wire) => {
    for (const order of placed(wire, drifted)) {
      drifted.lots.set(order.assetId, (drifted.lots.get(order.assetId) ?? 0n) - order.baseLots);
    }
  };
  // One short: the button says what it signs, with no steps around it.
  await page.getByRole("button", { name: /^Short [\d,.]+\sETH on Phoenix$/u }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "The hedge is rebalanced" })).toBeVisible();
  await expect(page.locator(".tx-list li")).toHaveCount(1);
  // One order, on ETH's market only: the SOL short is left as it is.
  expect(served.sent).toHaveLength(1);
  expect([...drifted.lots.entries()].filter(([, lots]) => lots !== 0n)).toHaveLength(2);
});

test("checking a wallet that owns an account leads to the account, which holds its money", async ({
  page,
}) => {
  const chain = await ownerChain();
  await serve(page, chain);
  await open(page, `/check/${OWNER}`);
  await expect(
    page.getByRole("heading", { name: "This wallet owns a Crossfeed account" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open its Crossfeed account" }).click();
  await expect(page).toHaveURL(new RegExp(`/account/${chain.account}$`, "u"));
});

test("an opening stopped before its shorts goes on from there, without paying twice", async ({
  page,
}) => {
  // 4,000 JLP on Kamino, a loan and margin, no short: the tab closed after step 3.
  const stopped = await ownerChain();
  stopped.lots.clear();
  const served = await serve(page, stopped);
  served.afterSend = (wire) => {
    for (const order of placed(wire, stopped)) {
      stopped.lots.set(order.assetId, (stopped.lots.get(order.assetId) ?? 0n) - order.baseLots);
    }
  };
  await connectWallet(page, OWNER);
  await open(page, `/account/${stopped.account}/strategy`);
  await expect(page.getByRole("heading", { name: "Finish opening the strategy" })).toBeVisible();
  await page.getByRole("button", { name: "Continue opening" }).click();
  const step = page.locator(".card-strategy-step");
  // The collateral is there: its step passes without the wallet.
  await expect(step.getByRole("heading", { name: /^Add 4,000\sJLP to Kamino/u })).toBeVisible();
  await step.getByRole("button", { name: /^Sign step \d$/u }).click();
  await expect(step.getByRole("heading", { name: /^Borrow / })).toBeVisible();
  expect(await signaturesAsked(page)).toBe(0);
  expect(served.sent).toHaveLength(0);
});

test("rebalancing two missing shorts asks for both, even once the first leaves the list", async ({
  page,
}) => {
  // 4,000 JLP and no short at all: SOL and ETH are both missing, BTC has no market here.
  const bare = await ownerChain();
  bare.lots.clear();
  const served = await serve(page, bare);
  served.afterSend = (wire) => {
    for (const order of placed(wire, bare)) {
      bare.lots.set(order.assetId, (bare.lots.get(order.assetId) ?? 0n) - order.baseLots);
    }
  };
  await connectWallet(page, OWNER);
  await open(page, `/account/${bare.account}/hedge`);
  const step = page.locator(".card-strategy-step");
  await expect(
    step.getByRole("heading", { name: /^Short [\d,.]+\sSOL on Phoenix$/u }),
  ).toBeVisible();
  await step.getByRole("button", { name: "Sign step 1" }).click();
  await sign(page);
  // The SOL short is whole and leaves what the reading lacks; the steps stay as they were.
  await expect(
    step.getByRole("heading", { name: /^Short [\d,.]+\sETH on Phoenix$/u }),
  ).toBeVisible();
  await step.getByRole("button", { name: "Sign step 2" }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "The hedge is rebalanced" })).toBeVisible();
  expect(served.sent).toHaveLength(2);
  expect([...bare.lots.entries()].filter(([, lots]) => lots !== 0n)).toHaveLength(2);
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
  await expect(
    page.getByText(
      /^A Phoenix trading account for margin and shorts, with the SOL, ETH and BTC markets/u,
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Your wallet asks to sign 3 times, once for each step"),
  ).toBeVisible();
  await expect(
    page.getByText("Network fee for this step: 0.000005 SOL, under $0.01"),
  ).toBeVisible();
  await expectAccessible(page);
  served.afterSend = created;
  await page.getByRole("button", { name: "Create account" }).click();
  await sign(page);

  // Phoenix's registration: its API builds it, the owner signs, the API sends it.
  await expect(page.getByRole("heading", { name: "Register on Phoenix" })).toBeVisible();
  await expect(
    page.getByText("Your wallet asks to sign 2 times, once for each step"),
  ).toBeVisible();
  // The owner pays for Phoenix's signature too.
  await expect(page.getByText("Network fee for this step: 0.00001 SOL, under $0.01")).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await expect(status(page)).toHaveText("Waiting for signature");
  expect(served.registered).toEqual([]);
  await sign(page);

  // Pinning Phoenix and the strategies' markets.
  await expect(page.getByRole("heading", { name: "Phoenix markets" })).toBeVisible();
  await expect(page.getByText("Your wallet asks to sign 1 time, for this step")).toBeVisible();
  served.afterSend = pinned;
  await page.getByRole("button", { name: "Pin the markets" }).click();
  await sign(page);
  await expect(page.getByRole("heading", { name: "Your account is ready" })).toBeVisible();
  await page.getByRole("button", { name: "Open Hedged JLP" }).click();
  await expect(page).toHaveURL(new RegExp(`/account/${fresh.account}/strategy$`, "u"));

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
  await expect(page.getByText(/send us the code below/u)).toBeVisible();
  await expect(page.locator(".problem-report code")).toHaveText("phoenix-answer");
  await expect(
    page.locator("#main").getByRole("link", { name: "Report a problem" }),
  ).toHaveAttribute("href", /issues\/new\?title=Transaction\+failed%3A\+phoenix-answer/u);
  await expect(page.getByRole("button", { name: "Register", exact: true })).toHaveCount(0);
  expect(await signaturesAsked(page)).toBe(0);
  expect(served.registered).toEqual([]);
});

test.describe("Phoenix's API, asked before the first signature", () => {
  test.use({ expectedErrors: /status of (403|503)/u });

  for (const [status, heading] of [
    [403, "Phoenix isn’t available in your region"],
    [503, "Phoenix isn’t answering"],
  ] as const) {
    test(`answering ${status} stops the creation before anything is paid`, async ({ page }) => {
      const { fresh } = await beforeCreation();
      await serve(page, fresh);
      await page.route("https://perp-api.phoenix.trade/v1/exchange/build-register-ixs", (route) =>
        route.fulfill({ status, body: "", headers: { "access-control-allow-origin": "*" } }),
      );
      await connectWallet(page, OWNER);
      await page.goto("/new");
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      await expect(page.getByRole("button", { name: "Create account" })).toHaveCount(0);
      expect(await signaturesAsked(page)).toBe(0);
    });
  }
});

test("an account left without Phoenix says so on its overview, and its owner finishes it", async ({
  page,
}) => {
  const { fresh, created } = await beforeCreation();
  created();
  await serve(page, fresh);
  await connectWallet(page, OWNER);
  await open(page, `/account/${fresh.account}`);
  await expect(page.getByRole("heading", { name: "The account isn’t finished" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add funds" })).toHaveCount(0);
  await page.getByRole("button", { name: "Finish creating the account" }).click();
  await expect(page.getByRole("heading", { name: "Register on Phoenix" })).toBeVisible();
  // Connecting again leads there too, not to an account that looks empty.
  await open(page, "/connect");
  await expect(page).toHaveURL(/\/new$/u);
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
