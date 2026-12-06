/**
 * axe-core against the WCAG 2.x rules of levels A and AA (docs/ux/accessibility.md, "Как
 * проверяем"): every screen a visitor without a wallet can open, unfolded, in both themes.
 */
import { expect, expectAccessible, open, PLACES, THEMES, test, unfold } from "./support.js";

test("axe sees a violation when there is one, so its silence means something", async ({ page }) => {
  await open(page, "/");
  await page.evaluate(() => {
    const main = document.querySelector("main");
    // A button without a name, and words too faint to read.
    main?.append(document.createElement("button"));
    const faint = document.createElement("p");
    faint.textContent = "faint";
    faint.style.color = "#ddd";
    faint.style.background = "#fff";
    main?.append(faint);
  });
  const check = expectAccessible(page);
  await expect(check).rejects.toThrow(/button-name/u);
  await expect(check).rejects.toThrow(/color-contrast/u);
});

for (const theme of THEMES) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    for (const [name, path] of PLACES) {
      test(name, async ({ page }) => {
        await open(page, path);
        await unfold(page);
        await expectAccessible(page);
      });
    }

    test("the crash test halfway through the invented rise", async ({ page }) => {
      await open(page, "/crash-test");
      await page.getByRole("radio", { name: "Simulated: a 25% rise in 12 hours" }).check();
      await page.getByRole("slider").fill("500");
      await expectAccessible(page);
    });

    test("a wallet's address refused", async ({ page }) => {
      await open(page, "/");
      await page.getByLabel("Check your wallet").fill("not an address");
      await page.getByRole("button", { name: "Check", exact: true }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await expectAccessible(page);
    });
  });
}
