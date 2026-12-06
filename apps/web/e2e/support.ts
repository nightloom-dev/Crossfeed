/**
 * What the browser checks share: the places a visitor without a wallet can open, opening
 * one, unfolding what is folded, and axe against WCAG A and AA.
 *
 * Every test fails on an error in the page or its console, and on a request to the chain
 * it did not expect: the example reads nothing, and the tests never reach a real RPC.
 */
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";
import { USDC_RESERVE_ADDRESS } from "../../../packages/sdk/src/index.js";

export { expect };

/** Phoenix's funding on each market a test reads, in percent a year. */
export const FUNDING = [
  { symbol: "SOL", annualized_funding_rate: 10.7 },
  { symbol: "ETH", annualized_funding_rate: 10.7 },
  { symbol: "BTC", annualized_funding_rate: 10.7 },
];

/** A phone, the narrowest screen there is (and a 1280 px window at 400%), a tablet, a desktop. */
export const PHONE = { width: 320, height: 640 };
export const TABLET = { width: 768, height: 1024 };
export const DESKTOP = { width: 1280, height: 800 };

/** The system's theme, which the app follows. */
export const THEMES = ["light", "dark"] as const;

/** Every screen that shows without a wallet and without the chain. */
export const PLACES = [
  ["home", "/"],
  ["the example's check", "/check/example"],
  ["the example account", "/account/example"],
  ["the example's autopilot", "/account/example/autopilot"],
  ["the example's history", "/account/example/history"],
  ["closing the example", "/account/example/close"],
  ["the crash test", "/crash-test"],
  ["connecting a wallet", "/connect"],
  ["the help", "/help"],
] as const;

/**
 * Today's rates, as the venues' public APIs answer them (`src/rates.ts`); Phoenix's funding
 * unless a test serves Phoenix's API itself. No test reaches the real APIs.
 */
export async function serveRates(
  page: Page,
  jupiter: unknown = { jlpAprPct: "21.40" },
): Promise<void> {
  const headers = { "access-control-allow-origin": "*" };
  await page.route("https://perps-api.jup.ag/**", (route) =>
    route.fulfill({ json: jupiter, headers }),
  );
  await page.route("https://api.kamino.finance/**", (route) =>
    route.fulfill({ json: [{ reserve: USDC_RESERVE_ADDRESS, borrowApy: "0.052" }], headers }),
  );
  await page.route("https://perp-api.phoenix.trade/v1/markets/stats/latest", (route) =>
    route.fulfill({ json: { markets: FUNDING }, headers }),
  );
}

/** Loads the page afresh at `path` and waits until its screen has read what it shows. */
export async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("#screen-title")).toBeVisible();
  await expect(page.locator("main .spinner")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/**
 * Moves the pointer off the page and waits until nothing moves, so that nothing is
 * checked halfway through a transition or under a hover.
 */
export async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY,
      ),
  );
}

/** Opens every card and disclosure that is folded on the screen. */
export async function unfold(page: Page): Promise<void> {
  const folded = page.locator('main [aria-expanded="false"]');
  // Opening one may show another inside it; a toggle that never opens fails below.
  for (let round = 0; round < 20 && (await folded.count()) > 0; round++) {
    await folded.first().dispatchEvent("click");
  }
  await expect(folded).toHaveCount(0);
  await settle(page);
}

/** The WCAG 2.0, 2.1 and 2.2 rules of levels A and AA (docs/ux/accessibility.md). */
const WCAG_A_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Runs axe on the page as it is now; a failure spells out each violation and where. */
export async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_A_AA).analyze();
  expect(
    violations.map((violation) =>
      [
        `${violation.id} (${violation.impact ?? "unrated"}): ${violation.help}`,
        ...violation.nodes.map(
          (node) =>
            `  at ${node.target.join(" ")}\n    ${(node.failureSummary ?? "").replaceAll("\n", "\n    ")}`,
        ),
      ].join("\n"),
    ),
  ).toEqual([]);
}

export const test = base.extend<{
  /**
   * What `/rpc` answers: nothing is asked of it, unless a test says the chain is `down` or
   * answers it itself (`served`, `owner.ts`).
   */
  chain: "unasked" | "down" | "served";
  /** Errors in the console that the test brings about itself. */
  expectedErrors: RegExp | null;
  noChain: undefined;
  quietConsole: undefined;
}>({
  chain: ["unasked", { option: true }],
  expectedErrors: [null, { option: true }],
  noChain: [
    async ({ page, chain }, use) => {
      const asked: string[] = [];
      await serveRates(page);
      await page.route("**/rpc", async (route) => {
        asked.push(route.request().postData() ?? "");
        await route.fulfill({ status: 503, body: "" });
      });
      await use(undefined);
      if (chain === "unasked") {
        expect(asked, "requests to the chain").toEqual([]);
      }
    },
    { auto: true },
  ],
  quietConsole: [
    async ({ page, chain, expectedErrors }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error" && expectedErrors?.test(message.text()) !== true) {
          errors.push(message.text());
        }
      });
      await use(undefined);
      // A chain that is down is reported to the console, as it should be.
      if (chain !== "down") {
        expect(errors, "errors in the page").toEqual([]);
      }
    },
    { auto: true },
  ],
});
