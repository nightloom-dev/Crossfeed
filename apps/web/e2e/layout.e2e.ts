/**
 * Layout (WCAG 1.3.2, 1.4.10): at 320 px — a phone, and a 1280 px window zoomed to 400% —
 * and on a tablet and a desktop, every screen a visitor without a wallet can open, as
 * opened and unfolded: nothing scrolls sideways or leaves the screen, no text is cut off
 * or spills out of its card, no two controls lie on each other, and CSS shows things in
 * the markup's order. The check is `@ballast/ui`'s, which the prototype runs too.
 */
import { layoutProblems } from "@ballast/ui/checks/layout";
import { DESKTOP, expect, open, PHONE, PLACES, TABLET, test, unfold } from "./support.js";

const WIDTHS = [
  ["a phone", PHONE],
  ["a tablet", TABLET],
  ["a desktop", DESKTOP],
] as const;

for (const [device, viewport] of WIDTHS) {
  test.describe(`on ${device}`, () => {
    test.use({ viewport });

    for (const [name, path] of PLACES) {
      test(name, async ({ page }) => {
        await open(page, path);
        expect(await page.evaluate(layoutProblems), "as opened").toEqual([]);
        await unfold(page);
        expect(await page.evaluate(layoutProblems), "unfolded").toEqual([]);
      });
    }

    test("the crash test where the plain account is liquidated", async ({ page }) => {
      await open(page, "/crash-test");
      await page.getByRole("radio", { name: "Simulated: a 25% rise in 12 hours" }).check();
      await page.getByRole("slider").fill("500");
      expect(await page.evaluate(layoutProblems)).toEqual([]);
    });
  });
}

test("the check sees a layout that is broken", async ({ page }) => {
  await open(page, "/account/example");
  await page.evaluate(() => {
    const wide = document.createElement("div");
    wide.style.width = "200vw";
    wide.textContent = "wide";
    document.querySelector("main")?.append(wide);
  });
  expect((await page.evaluate(layoutProblems)).join("\n")).toContain("the page scrolls sideways");
});
