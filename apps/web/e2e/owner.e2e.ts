/**
 * What the account's owner does (docs/ux/flows.md): adds and withdraws funds, borrows and
 * repays, changes the autopilot's mode. The chain and the wallet are the test's own
 * (`chain.ts`, `owner.ts`): no check reaches a network, and nothing is really signed.
 */
import type { Page } from "@playwright/test";
import type { Address } from "@solana/kit";
import { type Chain, OWNER, ownerChain, STRANGER } from "./chain.js";
import { connectWallet, type Served, serve, sign, signaturesAsked } from "./owner.js";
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
