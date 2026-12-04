/**
 * axe-core against the WCAG 2.x rules of levels A and AA (docs/ux/accessibility.md, "Как
 * проверяем"): every screen of every scenario, unfolded, in both themes and both
 * languages; then the states a session passes through — banners, the confirmation
 * dialogs, a signature awaited and refused, a change pending, "close everything" running
 * and done.
 */
import {
  expect,
  expectAccessible,
  LOCALES,
  open,
  SCENARIOS,
  SCREENS,
  THEMES,
  test,
  unfold,
} from "./support.js";
import { WALKS } from "./walks.js";

test("axe sees a violation when there is one, so its silence means something", async ({ page }) => {
  await open(page, { screen: "overview" });
  await page.evaluate(() => {
    const main = document.querySelector("main");
    // A button without a name, and words too faint to read.
    main?.append(document.createElement("button"));
    const faint = document.createElement("p");
    faint.textContent = "faint";
    faint.style.color = "#ddd";
    main?.append(faint);
  });
  const check = expectAccessible(page);
  await expect(check).rejects.toThrow(/button-name/u);
  await expect(check).rejects.toThrow(/color-contrast/u);
});

for (const theme of THEMES) {
  for (const lang of LOCALES) {
    test.describe(`${theme} theme, ${lang}`, () => {
      test.use({ colorScheme: theme });

      for (const scenario of SCENARIOS) {
        test(`every screen of the ${scenario} scenario`, async ({ page }) => {
          for (const screen of SCREENS) {
            await test.step(screen, async () => {
              await open(page, { screen, scenario, lang });
              await unfold(page);
              await expectAccessible(page);
            });
          }
        });
      }

      for (const { title, walk } of WALKS) {
        test(title, async ({ page }) => {
          await walk(page, lang, expectAccessible);
        });
      }
    });
  }
}
