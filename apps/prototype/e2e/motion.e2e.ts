/**
 * Reduced motion (docs/ux/design-system.md, "Слои, тени, движение"): when the system asks
 * for less motion, every duration is 0, nothing is animated at any moment — a card
 * opening, a hover, a dialog appearing, a signature awaited — and the spinner gives way to
 * a still "…". Without the request the same moments do move, so the check can see motion.
 */
import type { Page } from "@playwright/test";
import { expect, open, SCREENS, test } from "./support.js";

/** What would move: every element, and its `::before` and `::after`, with a duration. Runs in the page. */
function movingParts(): string[] {
  const moving: string[] = [];
  const nameOf = (element: Element, pseudo: string) => {
    const classes = [...element.classList].map((name) => `.${name}`).join("");
    return `${element.localName}${classes}${pseudo}`;
  };
  const lasts = (durations: string) =>
    durations.split(",").some((duration) => Number.parseFloat(duration) > 0);
  for (const element of document.querySelectorAll("*")) {
    for (const pseudo of ["", "::before", "::after"]) {
      const style = getComputedStyle(element, pseudo === "" ? null : pseudo);
      if (pseudo !== "" && (style.content === "none" || style.content === "normal")) {
        continue;
      }
      if (lasts(style.transitionDuration)) {
        moving.push(`${nameOf(element, pseudo)}: transition ${style.transitionDuration}`);
      }
      if (style.animationName !== "none" && lasts(style.animationDuration)) {
        moving.push(`${nameOf(element, pseudo)}: animation ${style.animationName}`);
      }
    }
  }
  if (getComputedStyle(document.documentElement).scrollBehavior !== "auto") {
    moving.push("smooth scrolling");
  }
  return moving;
}

/** How many animations and transitions are under way right now. */
function animations(page: Page): Promise<number> {
  return page.evaluate(() => document.getAnimations().length);
}

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("no screen has a duration, and opening its cards moves nothing", async ({ page }) => {
    for (const screen of SCREENS) {
      await test.step(screen, async () => {
        await open(page, { screen, scenario: "acting" });
        expect(await page.evaluate(movingParts)).toEqual([]);
        const folded = page.locator('main [aria-expanded="false"]');
        while ((await folded.count()) > 0) {
          await folded.first().click();
          expect(await animations(page)).toBe(0);
        }
        expect(await page.evaluate(movingParts)).toEqual([]);
      });
    }
  });

  test("a dialog appears and a signature is awaited without motion", async ({ page }) => {
    await open(page, { screen: "autopilot" });
    await page.locator('.mode-choice input[value="off"]').check();
    await page.locator(".card-mode .button-primary").click();
    const dialog = page.locator("dialog[open]");
    await expect(dialog).toBeVisible();
    expect(await animations(page)).toBe(0);

    await dialog.locator(".button-primary").click();
    const busy = dialog.locator('[aria-busy="true"]');
    await expect(busy.locator(".icon-pending")).toBeVisible();
    await expect(busy.locator(".icon-spinner")).toBeHidden();
    expect(await animations(page)).toBe(0);
    expect(await page.evaluate(movingParts)).toEqual([]);
  });
});

test("without reduced motion the same moments move, so the check can see it", async ({ page }) => {
  await open(page, { screen: "autopilot", scenario: "acting" });
  await page.locator('main [aria-expanded="false"]').first().click();
  expect(await animations(page)).toBeGreaterThan(0);

  await page.locator('.mode-choice input[value="off"]').check();
  await page.locator(".card-mode .button-primary").click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  expect(await animations(page)).toBeGreaterThan(0);

  await dialog.locator(".button-primary").click();
  await expect(dialog.locator('[aria-busy="true"] .icon-spinner')).toBeVisible();
  expect(await page.evaluate(movingParts)).not.toEqual([]);
});
