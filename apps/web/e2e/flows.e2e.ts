/**
 * What a visitor without a wallet does: from the home page to the example and the crash test,
 * by pointer and by keyboard, and what the app says when the chain does not answer.
 */
import { gzipSync } from "node:zlib";
import { BALLAST_PROGRAM_ADDRESS } from "../../../packages/sdk/src/index.js";
import { expect, open, PHONE, test } from "./support.js";

const ADDRESS = "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG";

test("the home page leads to the example account, and its sections to each other", async ({
  page,
}) => {
  await open(page, "/");
  await page.getByRole("button", { name: "See an example account" }).click();
  await expect(page).toHaveURL(/\/account\/example$/u);
  await expect(page).toHaveTitle("Overview · Example account — Crossfeed");
  // A new screen takes focus to its heading: a screen reader says where it is.
  await expect(page.locator("#screen-title")).toBeFocused();

  const nav = page.getByRole("navigation", { name: "Account sections" }).first();
  for (const [section, title] of [
    ["Autopilot", "Autopilot"],
    ["History", "History"],
    ["Overview", "Overview"],
  ] as const) {
    await nav.getByRole("link", { name: section }).click();
    await expect(page.locator("#screen-title")).toHaveText(title);
    await expect(nav.getByRole("link", { name: section })).toHaveAttribute("aria-current", "page");
  }
  await page.goBack();
  await expect(page.locator("#screen-title")).toHaveText("History");

  // The example's way forward: an account of one's own, after a wallet.
  await nav.getByRole("link", { name: "Overview" }).click();
  await page.getByRole("button", { name: "Create your account" }).click();
  await expect(page).toHaveURL(/\/connect$/u);
});

test("the autopilot's card leads to its actions in the history, each with why", async ({
  page,
}) => {
  await open(page, "/account/example");
  await page.getByRole("link", { name: "What it has done" }).click();
  await expect(page).toHaveURL(/\/account\/example\/history\?show=autopilot$/u);
  await expect(page.getByRole("radio", { name: "Autopilot" })).toBeChecked();
  const items = page.locator(".history-item");
  await expect(items).toHaveCount(3);
  for (const item of await items.all()) {
    await expect(item).toContainText("Why:");
  }
  await page.getByRole("radio", { name: "All" }).check();
  expect(await items.count()).toBeGreaterThan(3);
});

test("the skip link comes first and leads past the header to the screen", async ({ page }) => {
  await open(page, "/account/example");
  await page.keyboard.press("Tab");
  const skip = page.locator(".skip-link");
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
});

test("on a phone the sections are in the bar at the bottom", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, "/account/example");
  const bar = page.locator(".nav-bottom");
  await expect(bar).toBeInViewport();
  // A visitor's three sections leave room for the way back to the wallet check and the help,
  // kept in the top bar on a wide screen.
  await expect(bar.getByRole("link")).toHaveText([
    "Overview",
    "Autopilot",
    "History",
    "Check",
    "Help",
  ]);
  await expect(page.locator(".nav-top")).toBeHidden();
  await bar.getByRole("link", { name: "Autopilot" }).click();
  await expect(page.locator("#screen-title")).toHaveText("Autopilot");
});

test("the wallet check has a screen of its own, which the menu leads to", async ({ page }) => {
  await open(page, "/crash-test");
  await page
    .getByRole("navigation", { name: "Site sections" })
    .first()
    .getByRole("link", { name: "Wallet check" })
    .click();
  await expect(page).toHaveURL(/\/check$/u);
  await expect(page.locator("#screen-title")).toHaveText("Wallet check");
  const field = page.getByLabel("Wallet address");
  await field.fill("not an address");
  await field.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(/doesn’t look like a Solana address/u);
  await page.getByRole("link", { name: "Check an example wallet" }).click();
  await expect(page).toHaveURL(/\/check\/example$/u);
});

test("an address that is not one is refused before anything is read", async ({ page }) => {
  await open(page, "/");
  const field = page.getByLabel("Check your wallet");
  await field.fill("not an address");
  await field.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(/doesn’t look like a Solana address/u);
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page).toHaveURL(/\/$/u);
  // Typing again takes the error away.
  await field.fill("J");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test.describe("when the chain does not answer", () => {
  test.use({ chain: "down" });

  test("a wallet's check says so, says the funds are safe, and offers to try again", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByLabel("Check your wallet").fill(ADDRESS);
    await page.getByRole("button", { name: "Check", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/check/${ADDRESS}$`, "u"));
    await expect(page.getByText("Couldn’t reach Solana")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("This doesn’t affect your funds.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});

test("the crash test plays as it opens, pauses, and moves by the keyboard", async ({ page }) => {
  await open(page, "/crash-test");
  const slider = page.getByRole("slider");
  // It plays from the start as it opens: nothing to find first.
  const max = (await slider.getAttribute("max")) ?? "";
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(slider).not.toHaveValue("0");
  await expect(slider).not.toHaveValue(max);
  await page.getByRole("button", { name: "Pause" }).click();
  const paused = await slider.inputValue();
  await slider.focus();
  // Ten minutes an arrow, an hour a page.
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue(String(Math.min(Number(max), Number(paused) + 10)));
  await page.keyboard.press("PageDown");
  await expect(slider).toHaveValue(String(Math.max(0, Number(paused) - 50)));
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
});

test.describe("where less motion is asked for", () => {
  test.use({ reducedMotion: "reduce" });

  test("the crash test opens at its end, and plays when asked", async ({ page }) => {
    await open(page, "/crash-test");
    const slider = page.getByRole("slider");
    const max = (await slider.getAttribute("max")) ?? "";
    await expect(slider).toHaveValue(max);
    await page.getByRole("button", { name: "Play" }).click();
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(slider).not.toHaveValue(max);
  });
});

test("the crash test shows the plain account liquidated in the invented rise, and the guarded one not", async ({
  page,
}) => {
  await open(page, "/crash-test");
  const slider = page.getByRole("slider");
  await slider.fill(await slider.getAttribute("max").then((max) => max ?? "0"));
  const row = page.getByRole("row", { name: /Liquidations/u });
  await expect(row.getByRole("cell").nth(0)).toHaveText("1 liquidation");
  await expect(row.getByRole("cell").nth(1)).toHaveText("none");
  const verdict = page.locator(".crash-verdict");
  await expect(verdict).toContainText("Phoenix liquidated it");
  // Prices are back where they began: what each account is worth is what it kept.
  await expect(verdict.locator(".crash-verdict-value")).toHaveText([/\$16,153$/u, /\$20,000$/u]);
});

test("the home page says what the example keeps without Crossfeed and with it, and leads to the crash test", async ({
  page,
}) => {
  await open(page, "/");
  const facts = page.getByRole("table", {
    name: "The example portfolio without Crossfeed and with it",
  });
  await expect(
    facts.getByRole("row", { name: /Withstands a rise of/u }).getByRole("cell"),
  ).toHaveText(["14%", "62%"]);
  await expect(facts.getByRole("row", { name: /spike and back/u }).getByRole("cell")).toHaveText([
    "$16,153",
    "$20,000",
  ]);
  await page.getByRole("button", { name: "Watch the crash test" }).first().click();
  await expect(page).toHaveURL(/\/crash-test$/u);
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
});

test("the example's check is a hedge held by hand: the autopilot is what changes", async ({
  page,
}) => {
  await open(page, "/check/example");
  const short = page.getByRole("region", { name: "In short" });
  await expect(short).toContainText("Liquidation if crypto rises 14%");
  await expect(short).toContainText("No liquidation within 90% either way");
  const row = page.getByRole("row", { name: /Liquidation on a rise/u });
  await expect(row.getByRole("cell")).toHaveText(["+14%", "no liquidation up to beyond +90%"]);
});

test("the example's autopilot shows the mode in force and links the bot with the example", async ({
  page,
}) => {
  await open(page, "/account/example/autopilot");
  await expect(page.locator(".mode-list .is-current")).toContainText("Protect");
  await expect(page.getByRole("button")).toHaveCount(
    // The header's wallet button and the settings' disclosure: nothing here is signed.
    await page.locator(".site-header button, .card-settings button").count(),
  );
  const bot = page.getByRole("link", { name: "Open in Telegram" });
  await expect(bot).toHaveAttribute("href", /^https:\/\/t\.me\/\w+\?start=example$/u);
  await expect(bot).toHaveAttribute("rel", "noreferrer");
});

test("closing everything is an estimate with its steps, and says why it cannot start", async ({
  page,
}) => {
  await open(page, "/account/example");
  // On the example the header's button says it shows how, and the page leads on.
  await page.getByRole("link", { name: "How closing works" }).first().click();
  await expect(page.locator("#screen-title")).toHaveText("Close everything");
  await expect(page.getByText(/^≈\u00a0\$[\d,]+$/u)).toBeVisible();
  await expect(page.locator("main ol.close-steps > li")).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Start closing" })).toHaveCount(0);
  await expect(page.getByText("This is an example: there is nothing to close.")).toBeVisible();
  await page.getByRole("button", { name: "Create your account" }).click();
  await expect(page).toHaveURL(/\/connect$/u);
});

test("an address the app does not know says so, with the ways on", async ({ page }) => {
  await open(page, "/no/such/place");
  await expect(page.locator("#screen-title")).toHaveText("Page not found");
  await expect(page).toHaveTitle("Page not found — Crossfeed");
  await expect(page.getByRole("button", { name: "Wallet check" })).toBeVisible();

  await open(page, "/account/abc");
  await expect(page.locator("#screen-title")).toHaveText("This isn’t a Solana address");
  await expect(page.getByText("The link has “abc” where an address should be.")).toBeVisible();

  // The example has nothing to act on: an owner's screen of it is its overview.
  await open(page, "/account/example/deposit");
  await expect(page).toHaveURL(/\/account\/example$/u);
});

test.describe("the built page's content security policy", () => {
  // The check has the browser refuse two scripts, which it reports to the console.
  test.use({ expectedErrors: /Content Security Policy/u });

  test("allows scripts, styles and requests only from where the app needs them", async ({
    page,
  }) => {
    await open(page, "/");
    const policy = await page
      .locator('meta[http-equiv="Content-Security-Policy"]')
      .getAttribute("content");
    expect(policy?.split("; ")).toEqual([
      "default-src 'none'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self' https://perp-api.phoenix.trade https://perps-api.jup.ag https://api.kamino.finance",
      "base-uri 'none'",
      "form-action 'none'",
    ]);
    // The policy is in force: a script from elsewhere and an inline one are refused.
    const refused = await page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const seen: string[] = [];
          document.addEventListener("securitypolicyviolation", (event) => {
            seen.push(event.effectiveDirective);
            if (seen.length === 2) {
              resolve(seen);
            }
          });
          const outside = document.createElement("script");
          outside.src = "https://example.com/x.js";
          const inline = document.createElement("script");
          inline.textContent = "window.__inline = true";
          document.head.append(outside, inline);
        }),
    );
    expect(refused).toEqual(["script-src-elem", "script-src-elem"]);
    expect(await page.evaluate(() => "__inline" in window)).toBe(false);
  });
});

test("the first screen stays within its budget of code, and carries no Russian", async ({
  page,
}) => {
  const sizes = { script: 0, style: 0 };
  const cyrillic: string[] = [];
  page.on("response", async (response) => {
    const kind = response.request().resourceType();
    if (kind === "script" || kind === "stylesheet") {
      const body = await response.body();
      sizes[kind === "script" ? "script" : "style"] += gzipSync(body).length;
      // The site speaks English alone: the build leaves the catalog's Russian out
      // (`vite.config.ts`, `englishOnly`). The catalog is among what the home page fetches.
      if (/\p{Script=Cyrillic}/u.test(body.toString("utf8"))) {
        cyrillic.push(new URL(response.url()).pathname);
      }
    }
  });
  await open(page, "/");
  await page.waitForLoadState("networkidle");
  expect(cyrillic, "files with Cyrillic letters").toEqual([]);
  // Compressed, in kB: what a visitor's browser fetches before the home page works. The UI
  // text is part of it, in English alone, and so is the home page's field of lines
  // (`flowField.ts`, `flowPaint.ts`), the last 4 kB: the graphics card draws it, and the
  // price moves it by itself until a visitor takes it; and 3 kB read today's rates
  // (`rates.ts`) and say what an owner must do or meets: a drifted hedge, an unfinished
  // account, an opening to resume, a trade's cost; 1 kB more for a wrong wallet named while
  // closing, and results that take focus; 1 kB more for the home page's numbers and footer.
  expect(Math.round(sizes.script / 1_000)).toBeLessThanOrEqual(254);
  expect(Math.round(sizes.style / 1_000)).toBeLessThanOrEqual(20);
  expect(sizes.script).toBeGreaterThan(0);
});

test("the footer leads to the help: the program's address, its page on Solscan, the risks and the glossary", async ({
  page,
}) => {
  await open(page, "/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Help" }).click();
  await expect(page).toHaveURL(/\/help$/u);
  await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeFocused();
  await page.getByRole("navigation", { name: "Help sections" }).getByText("Risks").click();
  await expect(page.locator("#risks")).toBeInViewport();
  await expect(page.locator("#risks li")).toHaveCount(5);
  // The program's address in full, and a link to it on Solscan.
  await expect(
    page.locator("#program").getByText(BALLAST_PROGRAM_ADDRESS, { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "The program on Solscan" })).toHaveAttribute(
    "href",
    `https://solscan.io/account/${BALLAST_PROGRAM_ADDRESS}`,
  );
  // Every term of the glossary, each with its definition.
  const terms = page.locator("#glossary dt");
  expect(await terms.count()).toBeGreaterThan(20);
  await expect(page.locator("#glossary dd")).toHaveCount(await terms.count());
});
