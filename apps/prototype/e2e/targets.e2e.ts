/**
 * Target size (docs/ux/design-system.md, "Отступы, размеры, скругления"): every control is
 * at least 24 × 24 px — the design system's floor, stricter than WCAG 2.5.8, which lets a
 * smaller target off when nothing is near it — save a link inside a sentence. A control
 * inside its label is pressed through the whole label. On a phone the main actions and
 * the bottom bar's items are at least 44 px high.
 */
import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  open,
  PHONE,
  SCENARIOS,
  SCREENS,
  settle,
  test,
  unfold,
} from "./support.js";

/** The controls that are too small to press, one line each. Runs in the page. */
function smallTargets(phone: boolean): string[] {
  const problems: string[] = [];
  const nameOf = (element: Element) => {
    const classes = [...element.classList].map((name) => `.${name}`).join("");
    const text = (element.textContent ?? "").trim().replace(/\s+/gu, " ").slice(0, 40);
    return `${element.localName}${classes} «${text}»`;
  };
  const size = (box: DOMRect) => `${Math.round(box.width)} × ${Math.round(box.height)} px`;
  // A link that is part of a sentence is as tall as the sentence's line (WCAG 2.5.8, "Inline").
  const inSentence = (element: Element) =>
    element.localName === "a" &&
    getComputedStyle(element).display === "inline" &&
    (element.parentElement?.textContent ?? "").trim() !== (element.textContent ?? "").trim();
  const controls = document.querySelectorAll(
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex="0"]',
  );
  for (const control of controls) {
    // The skip link is a pixel until it has focus; the focused one is checked below.
    if (
      !control.checkVisibility({ visibilityProperty: true }) ||
      control.matches(".skip-link:not(:focus)") ||
      inSentence(control)
    ) {
      continue;
    }
    const target = control.closest("label") ?? control;
    const box = target.getBoundingClientRect();
    if (box.width < 24 || box.height < 24) {
      problems.push(`smaller than 24 × 24 px: ${nameOf(target)}, ${size(box)}`);
    }
  }
  if (phone) {
    for (const main of document.querySelectorAll(".button-primary, .nav-bottom a")) {
      const box = main.getBoundingClientRect();
      if (main.checkVisibility() && box.height < 44) {
        problems.push(`lower than 44 px on a phone: ${nameOf(main)}, ${size(box)}`);
      }
    }
  }
  return problems;
}

async function expectLargeEnough(page: Page, phone: boolean): Promise<void> {
  expect(await page.evaluate(smallTargets, phone)).toEqual([]);
}

for (const [device, viewport] of [
  ["a phone", PHONE],
  ["a desktop", DESKTOP],
] as const) {
  const phone = viewport === PHONE;

  test.describe(`on ${device}`, () => {
    test.use({ viewport });

    for (const scenario of SCENARIOS) {
      test(`the controls of every screen of the ${scenario} scenario are large enough`, async ({
        page,
      }) => {
        for (const screen of SCREENS) {
          await test.step(screen, async () => {
            await open(page, { screen, scenario, stale: true, degraded: "kamino" });
            await unfold(page);
            await expectLargeEnough(page, phone);
          });
        }
      });
    }

    test("the skip link, the choice of mode, its button and its dialog are large enough", async ({
      page,
    }) => {
      await open(page, { screen: "autopilot", lang: "en" });
      await page.keyboard.press("Tab");
      await expectLargeEnough(page, phone);
      await page.locator('.mode-choice input[value="warnOnly"]').check();
      await expectLargeEnough(page, phone);
      await page.locator(".card-mode .button-primary").click();
      await expect(page.locator("dialog[open]")).toBeVisible();
      await settle(page);
      await expectLargeEnough(page, phone);
    });
  });
}

test("the check sees a target that is too small", async ({ page }) => {
  await open(page, { screen: "more" });
  await page.evaluate(() => {
    const tiny = document.createElement("button");
    tiny.textContent = "×";
    tiny.style.cssText = "width: 16px; height: 16px; padding: 0; min-height: 0";
    document.querySelector("main")?.append(tiny);
  });
  expect(await page.evaluate(smallTargets, false)).toEqual([
    "smaller than 24 × 24 px: button «×», 16 × 16 px",
  ]);
});
