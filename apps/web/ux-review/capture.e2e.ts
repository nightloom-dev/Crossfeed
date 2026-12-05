/**
 * The UX review's pictures (`ux-review/README.md`): every screen of the web app but the home
 * page (the landing, out of the review: it is to be redesigned on its own), as a visitor
 * without a wallet and as the account's owner on the test's chain, on a desktop and a phone,
 * in the light theme and some in the dark, cut into tiles a reviewer can read. Beside each,
 * what the screen says, what axe finds, layout problems and errors in the console.
 *
 * It checks nothing: a screen that fails to open is written down as a finding, and the
 * capture goes on. `ux-review/run.sh` runs it; the pictures go to `UX_SHOTS`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { layoutProblems } from "@ballast/ui/checks/layout";
import { type Page, test } from "@playwright/test";
import type { Address } from "@solana/kit";
import { type Chain, OWNER, ownerChain, STRANGER } from "../e2e/chain.js";
import { connectWallet, serve, sign } from "../e2e/owner.js";
import { settle, unfold } from "../e2e/support.js";

// biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
const OUT = process.env["UX_SHOTS"] ?? join(import.meta.dirname, "shots", "latest");
mkdirSync(OUT, { recursive: true });

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

type Theme = "light" | "dark";
interface Context {
  readonly page: Page;
  /** The account the owner's screens are of, on a chain set up by `chain`. */
  account: string;
}
interface Screen {
  /** The file names' stem. */
  readonly id: string;
  /** What the screen shows, in the index. */
  readonly what: string;
  /** The chain the screen reads: none, the owner's, or one the screen sets up itself. */
  readonly chain?: () => Promise<Chain>;
  /** The wallet connected before the app starts. */
  readonly wallet?: Address;
  /** Opens the screen and brings it to the state shown. */
  readonly go: (context: Context) => Promise<void>;
  /** Also in the dark theme on a desktop. */
  readonly dark?: boolean;
  /** Also with everything folded opened. */
  readonly unfold?: boolean;
}

/** Opens `path` and waits for its screen to have read what it shows, or for 15 seconds. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.locator("#screen-title").waitFor({ timeout: 15_000 });
  await page
    .locator("main .spinner")
    .first()
    .waitFor({ state: "detached", timeout: 8_000 })
    .catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
}

const amount = (page: Page) => page.getByLabel(/^Amount/u);

const SCREENS: readonly Screen[] = [
  {
    id: "03-check-example",
    what: "Wallet check result for the example wallet (/check/example)",
    go: ({ page }) => open(page, "/check/example"),
    dark: true,
    unfold: true,
  },
  {
    id: "04-check-chain-down",
    what: "Wallet check of a real address while the RPC is down (error state)",
    go: async ({ page }) => {
      await page.goto(`/check/${STRANGER}`);
      await page.locator("#screen-title").waitFor({ timeout: 15_000 });
      await page.waitForTimeout(2_500);
    },
  },
  {
    id: "05-account-example",
    what: "The example account's overview (/account/example)",
    go: ({ page }) => open(page, "/account/example"),
    dark: true,
    unfold: true,
  },
  {
    id: "06-autopilot-example",
    what: "The example account's autopilot",
    go: ({ page }) => open(page, "/account/example/autopilot"),
    unfold: true,
  },
  {
    id: "07-history-example",
    what: "The example account's history",
    go: ({ page }) => open(page, "/account/example/history"),
    dark: true,
    unfold: true,
  },
  {
    id: "08-close-example",
    what: "Closing everything, on the example",
    go: ({ page }) => open(page, "/account/example/close"),
    unfold: true,
  },
  {
    id: "09-crash-test",
    what: "The crash test as opened",
    go: ({ page }) => open(page, "/crash-test"),
    dark: true,
  },
  {
    id: "10-crash-test-liquidated",
    what: "The crash test: the invented 25% rise, played to the end (plain account liquidated)",
    go: async ({ page }) => {
      await open(page, "/crash-test");
      await page.getByRole("radio", { name: "An invented 25% rise in 12 hours" }).check();
      const slider = page.getByRole("slider");
      await slider.fill((await slider.getAttribute("max")) ?? "0");
    },
  },
  {
    id: "11-connect",
    what: "Connecting a wallet, with no wallet installed",
    go: ({ page }) => open(page, "/connect"),
  },
  {
    id: "12-help",
    what: "The help page",
    go: ({ page }) => open(page, "/help"),
    unfold: true,
  },
  {
    id: "20-owner-overview",
    what: "The owner's own account overview, calm (margin at the autopilot's target)",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: ({ page, account }) => open(page, `/account/${account}`),
    dark: true,
    unfold: true,
  },
  {
    id: "21-owner-overview-acting",
    what: "The owner's overview while the autopilot acts (Phoenix margin fell below the minimum)",
    chain: () => ownerChain(700_000_000n),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await page.goto(`/account/${account}`);
      await page.locator("#screen-title").waitFor({ timeout: 15_000 });
      await page.waitForTimeout(2_000);
    },
    dark: true,
  },
  {
    id: "22-deposit-empty",
    what: "Adding funds, as opened",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: ({ page, account }) => open(page, `/account/${account}/deposit`),
  },
  {
    id: "23-deposit-filled",
    what: "Adding 120.5 JLP as Kamino collateral: the preview before signing",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await open(page, `/account/${account}/deposit`);
      await page.getByRole("radio", { name: "Kamino collateral" }).check();
      await amount(page).fill("120.5");
      await page.waitForTimeout(500);
    },
    dark: true,
  },
  {
    id: "24-deposit-too-much",
    what: "Adding more JLP than the wallet holds (validation error)",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await open(page, `/account/${account}/deposit`);
      await page.getByRole("radio", { name: "Kamino collateral" }).check();
      await amount(page).fill("501");
      await page.waitForTimeout(500);
    },
  },
  {
    id: "25-withdraw-filled",
    what: "Withdrawing $100 of Phoenix margin: the preview (risk goes up)",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await open(page, `/account/${account}/withdraw`);
      await page.getByRole("radio", { name: "Phoenix margin" }).check();
      await amount(page).fill("100");
      await page.waitForTimeout(500);
    },
  },
  {
    id: "26-withdraw-waiting-signature",
    what: "Withdrawing: the wallet is asked to sign (fee shown)",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await open(page, `/account/${account}/withdraw`);
      await page.getByRole("radio", { name: "Phoenix margin" }).check();
      await amount(page).fill("100");
      await page.getByRole("button", { name: "Withdraw", exact: true }).click();
      await page.locator(".tx-status").waitFor({ timeout: 10_000 });
      await page.waitForTimeout(500);
    },
  },
  {
    id: "27-withdraw-done",
    what: "Withdrawing: signed and confirmed (success)",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await open(page, `/account/${account}/withdraw`);
      await page.getByRole("radio", { name: "Phoenix margin" }).check();
      await amount(page).fill("100");
      await page.getByRole("button", { name: "Withdraw", exact: true }).click();
      await sign(page);
      await page.waitForTimeout(1_500);
    },
  },
  {
    id: "28-loan-filled",
    what: "Borrowing $500 on Kamino: the preview",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await open(page, `/account/${account}/loan`);
      await amount(page).fill("500");
      await page.waitForTimeout(500);
    },
  },
  {
    id: "29-autopilot-owner",
    what: "The autopilot, as its owner sees it (modes and thresholds they can change)",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: ({ page, account }) => open(page, `/account/${account}/autopilot`),
    dark: true,
    unfold: true,
  },
  {
    id: "30-strategy-preview",
    what: "Opening the hedged JLP strategy with 400 JLP: what it will be, before signing",
    chain: () => ownerChain(0n, false),
    wallet: OWNER,
    go: async ({ page, account }) => {
      await open(page, `/account/${account}`);
      await page.getByRole("button", { name: "Open a strategy" }).click();
      await amount(page).fill("400");
      await page.waitForTimeout(1_000);
    },
    unfold: true,
  },
  {
    id: "31-empty-account",
    what: "The owner's account with both venues open and nothing in them",
    chain: () => ownerChain(0n, false),
    wallet: OWNER,
    go: ({ page, account }) => open(page, `/account/${account}`),
  },
  {
    id: "32-close-owner",
    what: "Closing everything, as the owner (before starting)",
    chain: () => ownerChain(),
    wallet: OWNER,
    go: ({ page, account }) => open(page, `/account/${account}/close`),
    unfold: true,
  },
  {
    id: "33-create",
    what: "Creating an account (/new), a wallet with no account yet",
    chain: async () => {
      const fresh = await ownerChain(0n, false);
      (fresh.accounts as Map<Address, unknown>).delete(fresh.account);
      return fresh;
    },
    wallet: OWNER,
    go: ({ page }) => open(page, "/new"),
    dark: true,
  },
  {
    id: "34-stranger-deposit",
    what: "Another wallet opens the owner's 'add funds' (view only)",
    chain: () => ownerChain(),
    wallet: STRANGER,
    go: ({ page, account }) => open(page, `/account/${account}/deposit`),
  },
];

const VARIANTS = [
  { name: "desktop", viewport: DESKTOP, theme: "light" },
  { name: "phone", viewport: PHONE, theme: "light" },
  { name: "desktop-dark", viewport: DESKTOP, theme: "dark" },
] as const;

/**
 * The whole page a screen at a time, scrolled as a visitor scrolls it, so that what is fixed
 * (the bars) sits where they see it; the last tile is the page's bottom. Returns the files.
 */
async function tiles(page: Page, stem: string): Promise<string[]> {
  const { height, view } = await page.evaluate(() => ({
    height: document.documentElement.scrollHeight,
    view: window.innerHeight,
  }));
  const stops = new Set<number>();
  for (let y = 0; y < height; y += view) {
    stops.add(Math.max(0, Math.min(y, height - view)));
  }
  const files: string[] = [];
  let at = 1;
  for (const y of stops) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
    await page.waitForTimeout(120);
    const file = `${stem}.${at}.png`;
    await page.screenshot({ path: join(OUT, file), animations: "disabled" });
    files.push(file);
    at += 1;
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  return files;
}

/** What one picture of a screen found, written beside it as JSON; `index.ts` gathers them. */
interface Found {
  readonly id: string;
  readonly what: string;
  readonly variant: string;
  readonly state: "as opened" | "unfolded";
  readonly url: string;
  readonly files: readonly string[];
  readonly failed?: string;
  readonly text?: string;
  readonly axe?: readonly string[];
  readonly layout?: readonly string[];
  readonly console: readonly string[];
}

async function record(
  page: Page,
  screen: Screen,
  variant: string,
  state: Found["state"],
  errors: readonly string[],
): Promise<void> {
  const stem = `${screen.id}--${variant}${state === "unfolded" ? "--unfolded" : ""}`;
  await settle(page).catch(() => undefined);
  const files = await tiles(page, stem);
  const found: Found = {
    id: screen.id,
    what: screen.what,
    variant,
    state,
    url: new URL(page.url()).pathname,
    files,
    // The words once, on the desktop in the light theme.
    ...(variant === "desktop"
      ? {
          // biome-ignore lint/performance/useDomNodeTextContent: the words as rendered, line by line.
          text: await page.evaluate(() => document.body.innerText),
          axe: (await new AxeBuilder({ page }).analyze()).violations.map(
            (v) => `${v.id} (${v.impact ?? "?"}): ${v.help} — ${v.nodes.length} node(s)`,
          ),
        }
      : {}),
    layout: await page.evaluate(layoutProblems),
    console: [...errors],
  };
  writeFileSync(join(OUT, `${stem}.json`), JSON.stringify(found, null, 2));
}

for (const screen of SCREENS) {
  for (const variant of VARIANTS) {
    if (variant.theme === "dark" && screen.dark !== true) {
      continue;
    }
    test(`${screen.id} ${variant.name}`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize(variant.viewport);
      await page.emulateMedia({ colorScheme: variant.theme as Theme });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(`pageerror: ${String(error)}`));
      page.on("console", (message) => {
        if (message.type() === "error") {
          errors.push(message.text());
        }
      });
      const context: Context = { page, account: "" };
      if (screen.chain === undefined) {
        // No chain: the example reads nothing, and a real address finds the RPC down.
        await page.route("**/rpc", (route) => route.fulfill({ status: 503, body: "" }));
      } else {
        const chain = await screen.chain();
        context.account = chain.account;
        await serve(page, chain);
      }
      if (screen.wallet !== undefined) {
        await connectWallet(page, screen.wallet);
      }
      try {
        await screen.go(context);
      } catch (error) {
        const stem = `${screen.id}--${variant.name}`;
        const files = await tiles(page, stem).catch(() => []);
        const failed: Found = {
          id: screen.id,
          what: screen.what,
          variant: variant.name,
          state: "as opened",
          url: new URL(page.url()).pathname,
          files,
          failed: String(error).split("\n")[0] ?? "failed",
          console: errors,
        };
        writeFileSync(join(OUT, `${stem}.json`), JSON.stringify(failed, null, 2));
        return;
      }
      await record(page, screen, variant.name, "as opened", errors);
      if (screen.unfold === true && variant.name !== "desktop-dark") {
        const folded = await page.locator('main [aria-expanded="false"]').count();
        if (folded > 0) {
          await unfold(page).catch(() => undefined);
          await record(page, screen, variant.name, "unfolded", errors);
        }
      }
    });
  }
}
