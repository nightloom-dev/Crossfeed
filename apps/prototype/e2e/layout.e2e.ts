/**
 * Layout (WCAG 1.3.2, 1.4.10): at 320 px — a phone, and a 1280 px window zoomed to 400% —
 * and on a tablet and a desktop, every screen of every scenario in both languages, as
 * opened and unfolded: nothing scrolls sideways or leaves the screen, no text is cut off
 * or spills out of its card, no two controls lie on each other, the headroom chart keeps
 * its labels inside and apart, and CSS shows things in the markup's order. What needs the
 * owner is on the first screen, unscrolled. In a short window the header stops sticking, so
 * the page keeps its room.
 */
import { layoutProblems } from "@ballast/ui/checks/layout";
import {
  DESKTOP,
  expect,
  LOCALES,
  open,
  PHONE,
  SCENARIOS,
  SCREENS,
  TABLET,
  test,
  unfold,
} from "./support.js";

const WIDTHS = [
  ["a phone", PHONE],
  ["a tablet", TABLET],
  ["a desktop", DESKTOP],
] as const;

for (const [device, viewport] of WIDTHS) {
  for (const lang of LOCALES) {
    test.describe(`${device} (${viewport.width} px), ${lang}`, () => {
      test.use({ viewport });

      for (const scenario of SCENARIOS) {
        test(`every screen of the ${scenario} scenario lays out`, async ({ page }) => {
          for (const screen of SCREENS) {
            await test.step(screen, async () => {
              await open(page, { screen, scenario, lang });
              expect(await page.evaluate(layoutProblems), "as opened").toEqual([]);
              await unfold(page);
              expect(await page.evaluate(layoutProblems), "unfolded").toEqual([]);
            });
          }
        });
      }
    });
  }
}

test.describe("the check itself", () => {
  test.use({ viewport: PHONE });

  test("sees what is wrong", async ({ page }) => {
    await open(page, { screen: "more" });
    await page.evaluate(() => {
      const main = document.querySelector("main");
      const wide = document.createElement("p");
      wide.textContent = "wide";
      wide.style.width = "400px";
      const squeezed = document.createElement("p");
      squeezed.textContent = "squeezed";
      squeezed.style.cssText = "width: 1ch; overflow: hidden; white-space: nowrap";
      const first = document.createElement("span");
      first.textContent = "first";
      const second = document.createElement("span");
      second.textContent = "second";
      const row = document.createElement("div");
      row.style.cssText = "display: flex; flex-direction: row-reverse";
      row.append(first, second);
      main?.append(wide, squeezed, row);
    });
    const problems = (await page.evaluate(layoutProblems)).join("\n");
    expect(problems).toContain("the page scrolls sideways");
    expect(problems).toContain("leaves the screen: p «wide»");
    expect(problems).toContain("text too wide: p «squeezed»");
    expect(problems).toContain("reordered with `row-reverse`");
    expect(problems).toContain("shown ahead of what precedes it: span «second»");
  });
});

// The first screen says what needs the owner and what to do (docs/ux/information-architecture.md,
// "Обзор счёта"): the line on a sharp move, and what the autopilot suggests with "Do it".
for (const [device, viewport] of WIDTHS) {
  for (const lang of LOCALES) {
    test(`on ${device}, ${lang}, what needs the owner is on the first screen`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, { screen: "overview", scenario: "warnOnly", lang, bar: false });
      await expect(page.locator(".suggestion")).toBeInViewport({ ratio: 1 });
      await open(page, { screen: "overview", scenario: "acting", lang, bar: false });
      await expect(page.locator(".crash-line")).toBeInViewport({ ratio: 1 });
    });
  }
}

test("in a short window only the bottom bar stays: the header scrolls away", async ({ page }) => {
  // A phone on its side; a desktop window zoomed in far looks the same.
  await page.setViewportSize({ width: 568, height: 320 });
  await open(page, { screen: "overview", bar: false });
  await page.evaluate(() => window.scrollTo(0, 600));
  const header = await page.locator(".site-header").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { bottom: box.bottom, position: getComputedStyle(element).position };
  });
  expect(header.position).toBe("static");
  expect(header.bottom).toBeLessThanOrEqual(0);
  await expect(page.locator(".nav-bottom")).toBeInViewport();
});
