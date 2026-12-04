/**
 * What the browser checks share: the prototype's places and their addresses, opening a
 * place afresh, unfolding everything folded, waiting until nothing moves, axe against WCAG
 * A and AA, Tab as a keyboard user presses it, and the page's clock.
 *
 * The clock stands still in every test: the pretend wallet, the steps of "close everything"
 * and the age of the data move only when a test lets time pass, so no check races them.
 * Every test also fails on an error in the page or its console.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Locale } from "@ballast/copy";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import type { Screen, Section } from "../src/app/route.js";
import type { ScenarioId, Venue } from "../src/model/data.js";

export { expect };

/** Every scenario: one added to the prototype doesn't compile here until it is checked too. */
const EVERY_SCENARIO: Record<ScenarioId, true> = {
  calm: true,
  rally: true,
  crash: true,
  acting: true,
  warnOnly: true,
  off: true,
  empty: true,
};
export const SCENARIOS = Object.keys(EVERY_SCENARIO) as ScenarioId[];

const EVERY_LOCALE: Record<Locale, true> = { ru: true, en: true };
export const LOCALES = Object.keys(EVERY_LOCALE) as Locale[];

/** The system's theme: the prototype follows it unless the facilitator picks one. */
export const THEMES = ["light", "dark"] as const;

/** The screens that are built, and one of those that only say they aren't. */
export const SCREENS = [
  "overview",
  "autopilot",
  "close",
  "more",
] as const satisfies readonly Screen[];

/** A phone, the narrowest screen there is (and a 1280 px window at 400%), a tablet, a desktop. */
export const PHONE = { width: 320, height: 640 };
export const TABLET = { width: 768, height: 1024 };
export const DESKTOP = { width: 1280, height: 800 };

/** A state of the prototype that an address opens; see src/app/route.ts. */
export interface Place {
  readonly screen: Screen;
  readonly section?: Section;
  /** `calm` unless given. */
  readonly scenario?: ScenarioId;
  /** `ru` unless given: the checks never depend on the browser's language. */
  readonly lang?: Locale;
  readonly stale?: boolean;
  readonly degraded?: Venue;
  readonly walletRejects?: boolean;
  /** The facilitator's bar, shown unless `false`. */
  readonly bar?: boolean;
}

export function addressOf(place: Place): string {
  const params = new URLSearchParams({
    scenario: place.scenario ?? "calm",
    lang: place.lang ?? "ru",
  });
  if (place.stale === true) {
    params.set("stale", "1");
  }
  if (place.degraded !== undefined) {
    params.set("degraded", place.degraded);
  }
  if (place.walletRejects === true) {
    params.set("wallet", "reject");
  }
  if (place.bar === false) {
    params.set("bar", "0");
  }
  const path = place.section === undefined ? place.screen : `${place.screen}/${place.section}`;
  return `/#/${path}?${params.toString()}`;
}

/**
 * Loads the page afresh at `place` and waits for its screen. Loading, not following a
 * link: the session starts anew, as it does for each participant.
 */
export async function open(page: Page, place: Place): Promise<void> {
  await page.goto("about:blank");
  await page.goto(addressOf(place));
  await expect(page.locator("#screen-title")).toBeVisible();
}

/**
 * Opens every card, disclosure and list that is folded on the screen. The clicks are the
 * page's own, so neither the pointer nor the focus moves: a keyboard check that follows
 * starts from the top of the page.
 */
export async function unfold(page: Page): Promise<void> {
  const folded = page.locator('main [aria-expanded="false"]');
  // Opening one may show another inside it; a toggle that never opens fails below.
  for (let round = 0; round < 20 && (await folded.count()) > 0; round++) {
    await folded.first().dispatchEvent("click");
  }
  await expect(folded).toHaveCount(0);
  await settle(page);
}

/**
 * Moves the pointer off the page and waits until nothing moves, so that nothing is
 * checked halfway through a transition or under a hover. Endless animations, such as a
 * spinner's, don't count.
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

/** The WCAG 2.0, 2.1 and 2.2 rules of levels A and AA (docs/ux/accessibility.md). */
const WCAG_A_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type Violation = Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"][number];

/** Far less than any state a check catches lasts: a step of "close everything", 1.2 s. */
const AXE_DRIFT = 250;

/**
 * Runs axe on the page as it is now; a failure spells out each violation and where.
 *
 * axe yields between its rules with zero-delay timers, which the still clock holds back,
 * so the clock is nudged on a millisecond at a time while axe runs. That moves the page's
 * time by a few dozen milliseconds; the check fails if it ever moves it by `AXE_DRIFT`,
 * since the state checked could then have changed under axe.
 */
export async function expectAccessible(page: Page): Promise<void> {
  const before = await page.evaluate(() => Date.now());
  let scanning = true;
  const nudging = (async () => {
    while (scanning) {
      await page.clock.runFor(1);
    }
  })();
  // In the page itself: by default axe finishes its report in a blank page of its own, which
  // the context's clock would hold too. That only matters for pages with frames from other
  // origins; the prototype has none.
  const analysis = new AxeBuilder({ page }).withTags(WCAG_A_AA).setLegacyMode().analyze();
  const [{ violations }] = await Promise.all([
    analysis.finally(() => {
      scanning = false;
    }),
    nudging,
  ]);
  expect(violations.map(describeViolation)).toEqual([]);
  const drift = (await page.evaluate(() => Date.now())) - before;
  expect(drift, "how far axe moved the page's clock, in ms").toBeLessThan(AXE_DRIFT);
}

function describeViolation(violation: Violation): string {
  const nodes = violation.nodes.map(
    (node) =>
      `  at ${node.target.join(" ")}\n    ${(node.failureSummary ?? "").replaceAll("\n", "\n    ")}`,
  );
  return [`${violation.id} (${violation.impact ?? "unrated"}): ${violation.help}`, ...nodes].join(
    "\n",
  );
}

/**
 * Presses Tab until `target` has focus, as a keyboard user would; fails if it never comes
 * within `limit` presses.
 */
export async function tabTo(page: Page, target: Locator, limit = 80): Promise<void> {
  for (let presses = 0; presses <= limit; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${String(target)} in ${limit} presses`);
}

/** When every session starts; the page's clock stands there until a test moves it. */
const START = Date.parse("2026-12-04T10:00:00Z");

/**
 * Longer than the pretend wallet takes to sign and the network to confirm, 2.3 s in all
 * (src/app/wallet.ts).
 */
export const WALLET = 5_000;

/** How much of the page's time passes at once while a test waits for something. */
const TICK = 100;

/** Lets `ms` of the page's time pass; its timers fire in order, as they would. */
export async function pass(page: Page, ms: number): Promise<void> {
  await page.clock.runFor(ms);
}

/**
 * Lets the page's time pass, a little at a time, until `target` shows: to catch a passing
 * state, such as "close everything" halfway. Fails after `limit` ms of the page's time.
 */
export async function passUntil(page: Page, target: Locator, limit = 60_000): Promise<void> {
  for (let passed = 0; !(await target.isVisible()); passed += TICK) {
    if (passed >= limit) {
      throw new Error(`${String(target)} didn't show in ${limit} ms of the page's time`);
    }
    await page.clock.runFor(TICK);
  }
}

/** Stops the page's clock at the start and fails a test on any error in the page. */
export const test = base.extend<{ stillClock: undefined; quietConsole: undefined }>({
  stillClock: [
    async ({ page }, use) => {
      await page.clock.install({ time: START });
      await page.clock.pauseAt(START);
      await use(undefined);
    },
    { auto: true },
  ],
  quietConsole: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") {
          errors.push(message.text());
        }
      });
      await use(undefined);
      expect(errors, "errors in the page").toEqual([]);
    },
    { auto: true },
  ],
});
