/**
 * The prototype as one file (scripts/single-file.ts), as a facilitator gets it: written
 * from the build under test, opened from disk, with the network off. A session goes
 * through it as it does on the server: a suggestion done, a link followed inside the file,
 * "close everything" to the end.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SINGLE_FILE, singleFile } from "../scripts/single-file.js";
import { expect, pass, passUntil, test, WALLET } from "./support.js";

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

test("the prototype as one file works from disk, offline", async ({ page, context }) => {
  const read = (path: string) => readFileSync(join(DIST, path), "utf8");
  const file = test.info().outputPath(SINGLE_FILE);
  writeFileSync(file, singleFile(read("index.html"), read));
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await context.setOffline(true);

  await page.goto(`${pathToFileURL(file).href}#/overview?scenario=warnOnly&lang=ru&bar=0`);
  await expect(page.locator("#screen-title")).toHaveText("Обзор");
  await page.locator(".suggestion .button-primary").click();
  await page.locator("dialog[open] .button-primary").click();
  await pass(page, WALLET);
  await expect(page.locator(".suggestion-done")).toBeVisible();

  await page.locator(".site-header .button", { hasText: "Закрыть всё" }).click();
  await expect(page.locator("#screen-title")).toHaveText("Закрыть всё");
  await page.locator(".close-start .button-primary").click();
  await passUntil(page, page.locator(".card-done"));

  // The page never left the file, nor asked for anything besides it.
  expect(new URL(page.url()).protocol).toBe("file:");
  expect(requests.filter((url) => !url.startsWith(pathToFileURL(file).href))).toEqual([]);
});
