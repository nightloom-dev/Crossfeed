/**
 * The states a session passes through, for the checks that look at each one: banners; a
 * mode change — its dialog, the signature awaited, the change pending; a suggestion — its
 * dialog and what became of it; "close everything" — the signature, the steps running, the
 * end; and a signature the wallet refuses. A walk calls `look` at every state it reaches.
 */
import type { Locale } from "@ballast/copy";
import type { Page } from "@playwright/test";
import { expect, open, pass, passUntil, settle, unfold, WALLET } from "./support.js";

/** Looks at the page as it is now, and fails the test on what it finds wrong. */
export type Look = (page: Page) => Promise<void>;

export interface Walk {
  readonly title: string;
  readonly walk: (page: Page, lang: Locale, look: Look) => Promise<void>;
}

export const WALKS: readonly Walk[] = [
  {
    title: "banners: out-of-date data and a venue with problems",
    async walk(page, lang, look) {
      await open(page, { screen: "overview", lang, stale: true, degraded: "phoenix" });
      await unfold(page);
      await look(page);
    },
  },
  {
    title: "a mode change: the dialog, the signature awaited, the change pending",
    async walk(page, lang, look) {
      await open(page, { screen: "autopilot", lang });
      await page.locator('.mode-choice input[value="off"]').check();
      await page.locator(".card-mode .button-primary").click();
      const dialog = page.locator("dialog[open]");
      await expect(dialog).toBeVisible();
      await settle(page);
      await look(page);

      await dialog.locator(".button-primary").click();
      await expect(dialog.locator('[aria-busy="true"]')).toBeVisible();
      await look(page);

      await pass(page, WALLET);
      await expect(page.locator(".card-pending")).toBeVisible();
      await settle(page);
      await look(page);
    },
  },
  {
    title: "a suggestion: its dialog and what became of it",
    async walk(page, lang, look) {
      await open(page, { screen: "overview", scenario: "warnOnly", lang });
      await page.locator(".suggestion .button-primary").click();
      const dialog = page.locator("dialog[open]");
      await expect(dialog).toBeVisible();
      await settle(page);
      await look(page);

      await dialog.locator(".button-primary").click();
      await pass(page, WALLET);
      await expect(page.locator(".suggestion-done")).toBeVisible();
      await unfold(page);
      await look(page);
    },
  },
  {
    title: "close everything: the signature, the steps running, the end",
    async walk(page, lang, look) {
      await open(page, { screen: "close", lang });
      await page.locator(".close-start .button-primary").click();
      await look(page);

      await passUntil(page, page.locator(".stepper"));
      await look(page);

      await passUntil(page, page.locator(".card-done"));
      await unfold(page);
      await look(page);
    },
  },
  {
    title: "a signature the wallet refuses",
    async walk(page, lang, look) {
      await open(page, { screen: "close", lang, walletRejects: true });
      await page.locator(".close-start .button-primary").click();
      await pass(page, WALLET);
      await expect(page.locator(".close-start .tx-line")).toBeVisible();
      await settle(page);
      await look(page);
    },
  },
];
