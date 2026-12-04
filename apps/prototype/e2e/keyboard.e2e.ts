/**
 * The keyboard (WCAG 2.1.1, 2.4.3, 2.4.7, 2.4.11; docs/ux/accessibility.md, "Клавиатура и
 * фокус"): Tab reaches every control in the markup's order, each shows the focus ring and
 * none hides under the sticky header or the bottom bar; a dialog takes focus, keeps it and
 * gives it back; a link to a section leads there; and the participant's tasks — turning
 * the autopilot off, "close everything", doing what the autopilot suggests — are done
 * without a mouse.
 */
import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  open,
  PHONE,
  type Place,
  pass,
  passUntil,
  SCREENS,
  tabTo,
  test,
  unfold,
  WALLET,
} from "./support.js";

/** What Tab finds at one stop: which stop it is, and what is wrong with its focus. */
interface Stop {
  readonly stop: string | null;
  readonly name: string;
  readonly problems: readonly string[];
}

/**
 * Marks every Tab stop with its place in the markup's order (`data-stop`) and returns how
 * many there are: the controls, a group of radio buttons once, at its chosen option, and a
 * box that scrolls with nothing to focus inside, which Chromium stops at too. Runs in the
 * page.
 */
function markStops(): number {
  const control = "a[href], button, input, select, textarea, summary, [tabindex]";
  const shown = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) && element.closest("[inert]") === null;
  const tabbable = (element: Element): boolean => {
    if (!element.matches(control) || !shown(element) || element.matches(":disabled")) {
      return false;
    }
    if (element instanceof HTMLInputElement && element.type === "hidden") {
      return false;
    }
    if (Number(element.getAttribute("tabindex") ?? "0") < 0) {
      return false;
    }
    if (element instanceof HTMLInputElement && element.type === "radio") {
      const group = [
        ...document.querySelectorAll<HTMLInputElement>(
          `input[type="radio"][name="${CSS.escape(element.name)}"]`,
        ),
      ].filter(shown);
      return element === (group.find((radio) => radio.checked) ?? group[0]);
    }
    return true;
  };
  const scroller = (element: Element): boolean => {
    if (element.matches(control) || !shown(element) || element.querySelector(control) !== null) {
      return false;
    }
    const style = getComputedStyle(element);
    const scrolls = (overflow: string, content: number, room: number) =>
      (overflow === "auto" || overflow === "scroll") && content > room;
    return (
      scrolls(style.overflowX, element.scrollWidth, element.clientWidth) ||
      scrolls(style.overflowY, element.scrollHeight, element.clientHeight)
    );
  };
  const stops = [...document.body.querySelectorAll("*")].filter(
    (element) => tabbable(element) || scroller(element),
  );
  stops.forEach((element, index) => {
    element.setAttribute("data-stop", String(index));
  });
  return stops.length;
}

/**
 * Looks at what has focus: whether it, or the label that draws it (a radio button covers its
 * option, unseen), shows a ring of at least 2 px in the focus color; whether a box that
 * clips its content cuts the ring; and whether all of it is on screen and on top, not under
 * the sticky header, the bottom bar or anything else. Runs in the page.
 */
function lookAtFocus(): Stop {
  const nameOf = (element: Element) => {
    const classes = [...element.classList].map((name) => `.${name}`).join("");
    const text = (element.textContent ?? "").trim().replace(/\s+/gu, " ").slice(0, 40);
    return `${element.localName}${element.id === "" ? "" : `#${element.id}`}${classes} «${text}»`;
  };
  const element = document.activeElement;
  if (element === null || element === document.body) {
    return { stop: null, name: "the page itself", problems: [] };
  }
  const problems: string[] = [];
  const seen = (candidate: Element) => {
    for (let node: Element | null = candidate; node !== null; node = node.parentElement) {
      if (Number(getComputedStyle(node).opacity) < 1) {
        return false;
      }
    }
    return true;
  };
  const ringed = (candidate: Element | null): candidate is Element =>
    candidate !== null &&
    seen(candidate) &&
    getComputedStyle(candidate).outlineStyle !== "none" &&
    Number.parseFloat(getComputedStyle(candidate).outlineWidth) >= 2;
  const owner = [element, element.closest("label")].find(ringed);
  if (owner === undefined) {
    return {
      stop: element.getAttribute("data-stop"),
      name: nameOf(element),
      problems: ["no ring"],
    };
  }

  // The focus color: the token whose contrast @ballast/tokens checks on every background or,
  // in a contrast theme, the theme's own color for what is focused and chosen.
  const probe = document.createElement("span");
  if (matchMedia("(forced-colors: active)").matches) {
    probe.style.forcedColorAdjust = "none";
    probe.style.color = "Highlight";
  } else {
    probe.style.color = "var(--color-focus-ring)";
  }
  document.body.append(probe);
  const focusColor = getComputedStyle(probe).color;
  probe.remove();
  const style = getComputedStyle(owner);
  if (style.outlineColor !== focusColor) {
    problems.push(`a ring in ${style.outlineColor}, not the focus color ${focusColor}`);
  }

  const box = owner.getBoundingClientRect();
  const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
  for (let node = owner.parentElement; node !== null; node = node.parentElement) {
    const clip = getComputedStyle(node);
    if (node === document.body || (clip.overflowX === "visible" && clip.overflowY === "visible")) {
      continue;
    }
    const edge = node.getBoundingClientRect();
    const left = edge.left + node.clientLeft;
    const top = edge.top + node.clientTop;
    if (
      box.left - reach < left - 0.5 ||
      box.top - reach < top - 0.5 ||
      box.right + reach > left + node.clientWidth + 0.5 ||
      box.bottom + reach > top + node.clientHeight + 0.5
    ) {
      problems.push(`the ring is cut by ${nameOf(node)}`);
    }
  }

  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  const covers = new Set<string>();
  let hidden = 0;
  for (const x of [0.1, 0.5, 0.9]) {
    for (const y of [0.1, 0.5, 0.9]) {
      const point = { x: box.left + box.width * x, y: box.top + box.height * y };
      if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
        hidden++;
        covers.add("the edge of the screen");
        continue;
      }
      const top = document.elementFromPoint(point.x, point.y);
      if (top !== null && !owner.contains(top) && !top.contains(owner)) {
        hidden++;
        covers.add(nameOf(top.closest(".site-header, .nav-bottom") ?? top));
      }
    }
  }
  if (hidden > 0) {
    problems.push(`${hidden} of 9 points out of sight, behind ${[...covers].join(", ")}`);
  }
  return { stop: element.getAttribute("data-stop"), name: nameOf(element), problems };
}

/** Presses Tab once for every stop and looks at each; the first press leaves the page's top. */
async function tabThrough(page: Page): Promise<{ expected: string[]; stops: Stop[] }> {
  const count = await page.evaluate(markStops);
  const stops: Stop[] = [];
  for (let press = 0; press < count; press++) {
    await page.keyboard.press("Tab");
    stops.push(await page.evaluate(lookAtFocus));
  }
  return { expected: Array.from({ length: count }, (_, index) => String(index)), stops };
}

const TOURS = [
  {
    title: "on a phone, in Russian, with banners",
    use: { viewport: PHONE },
    place: { scenario: "warnOnly", lang: "ru", stale: true, degraded: "phoenix" },
  },
  {
    title: "on a desktop, in English",
    use: { viewport: DESKTOP },
    place: { scenario: "acting", lang: "en" },
  },
  {
    title: "on a desktop, in a dark contrast theme",
    use: { viewport: DESKTOP, colorScheme: "dark", forcedColors: "active" },
    place: { scenario: "crash", lang: "en", degraded: "kamino" },
  },
] as const satisfies readonly {
  title: string;
  use: Parameters<typeof test.use>[0];
  place: Omit<Place, "screen">;
}[];

for (const { title, use, place } of TOURS) {
  test.describe(title, () => {
    test.use(use);

    for (const screen of SCREENS) {
      test(`Tab goes through every control of ${screen} in order, each ringed and in sight`, async ({
        page,
      }) => {
        await open(page, { ...place, screen });
        await unfold(page);
        const { expected, stops } = await tabThrough(page);
        expect(stops.map(({ stop, name }) => stop ?? `not a stop: ${name}`)).toEqual(expected);
        expect(stops.flatMap(({ name, problems }) => problems.map((p) => `${name}: ${p}`))).toEqual(
          [],
        );
      });
    }
  });
}

test("the check sees a control without a ring", async ({ page }) => {
  await open(page, { screen: "more" });
  await page.evaluate(() => {
    const bare = document.createElement("button");
    bare.textContent = "bare";
    bare.style.outline = "none";
    document.querySelector("main")?.append(bare);
  });
  const { stops } = await tabThrough(page);
  expect(
    stops.filter(({ problems }) => problems.includes("no ring")).map(({ name }) => name),
  ).toEqual(["button «bare»"]);
});

test("the skip link comes first and leads past the header to the screen", async ({ page }) => {
  await open(page, { screen: "overview" });
  await page.keyboard.press("Tab");
  const skip = page.locator(".skip-link");
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("main :focus")).toHaveCount(1);
});

test("a link to a section takes focus there", async ({ page }) => {
  await open(page, { screen: "overview", scenario: "acting", lang: "en" });
  await tabTo(page, page.locator('main a[href*="autopilot/history"]'));
  await page.keyboard.press("Enter");
  await expect(page.locator("#section-history")).toBeFocused();
  await expect(page.locator("#section-history")).toBeInViewport();
});

test("an address to the venues' health opens it there", async ({ page }) => {
  // Folded in the calm scenario, open in this one: the five-second test shows it so.
  await open(page, { screen: "overview", section: "venues", bar: false });
  const toggle = page.locator("#section-venues");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".card-venues .venue").first()).toBeInViewport();
  // Brought here by a link inside the prototype, focus comes too.
  await open(page, { screen: "overview" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.evaluate(() => {
    window.location.hash = "#/overview/venues?scenario=calm&lang=ru";
  });
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test("a dialog takes focus to its title, keeps Tab inside and gives focus back on Esc", async ({
  page,
}) => {
  await open(page, { screen: "autopilot", lang: "en" });
  const off = page.locator('.mode-choice input[value="off"]');
  await tabTo(page, page.locator(".mode-choice input:checked"));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(off).toBeChecked();
  // Choosing only chooses (WCAG 3.2.2): nothing opens until "Continue".
  await expect(page.locator("dialog")).toHaveCount(0);

  const proceed = page.locator(".card-mode .button-primary");
  await page.keyboard.press("Tab");
  await expect(proceed).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.locator("dialog[open]");
  await expect(dialog.locator(".dialog-title")).toBeFocused();

  for (let press = 0; press < 12; press++) {
    await page.keyboard.press(press % 3 === 2 ? "Shift+Tab" : "Tab");
    const inside = await dialog.evaluate(
      (element) =>
        document.activeElement === document.body || element.contains(document.activeElement),
    );
    expect(inside, `focus after ${press + 1} presses`).toBe(true);
  }

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(proceed).toBeFocused();
  // The choice stays as it was left.
  await expect(off).toBeChecked();
});

test.describe("without a mouse", () => {
  test("turning the autopilot off, then thinking better of it", async ({ page }) => {
    await open(page, { screen: "overview", lang: "en" });
    await tabTo(page, page.locator('.site-header a[href*="#/autopilot"]'));
    await page.keyboard.press("Enter");
    await expect(page.locator("#screen-title")).toBeFocused();

    await tabTo(page, page.locator(".mode-choice input:checked"));
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const dialog = page.locator("dialog[open]");
    await tabTo(page, dialog.locator(".button-primary"));
    await page.keyboard.press("Enter");

    // While the wallet asks, Esc doesn't close the dialog: it says where to cancel instead.
    await page.keyboard.press("Escape");
    await pass(page, 100);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("status").last()).toHaveText(
      "You can cancel the signature in your wallet.",
    );

    // Turning protection off waits out the timelock: focus goes to the change pending.
    await pass(page, WALLET);
    await expect(page.locator("#section-pending")).toBeFocused();
    await expect(page.locator(".card-pending")).toContainText("→ “Off”");

    await tabTo(page, page.locator(".card-pending .button"));
    await page.keyboard.press("Enter");
    await pass(page, WALLET);
    await expect(page.locator(".card-pending")).toHaveCount(0);
    const protect = page.locator('.mode-choice input[value="protect"]');
    await expect(protect).toBeChecked();
    await expect(protect).toBeFocused();
  });

  test("closing everything", async ({ page }) => {
    await open(page, { screen: "overview", lang: "en" });
    await tabTo(page, page.locator(".account-close"));
    await page.keyboard.press("Enter");
    await expect(page.locator("#screen-title")).toBeFocused();

    const start = page.locator(".close-start .button-primary");
    await tabTo(page, start);
    await page.keyboard.press("Enter");
    // While the wallet asks, the button is busy and keeps focus.
    await expect(start).toHaveAttribute("aria-busy", "true");
    await expect(start).toBeFocused();

    // The button is gone once the steps run: focus goes to where they are, then to the end.
    await passUntil(page, page.locator(".stepper"));
    await expect(page.locator(".stepper-progress")).toBeFocused();
    await passUntil(page, page.locator(".card-done"));
    await expect(page.locator("#close-done")).toBeFocused();

    await tabTo(page, page.locator(".card-done .button-primary"));
    await page.keyboard.press("Enter");
    await expect(page.locator("#screen-title")).toBeFocused();
    await expect(page.locator(".card-empty")).toBeVisible();
  });

  test("a signature the wallet refuses leaves focus on the button, to try again", async ({
    page,
  }) => {
    await open(page, { screen: "close", lang: "en", walletRejects: true });
    const start = page.locator(".close-start .button-primary");
    await tabTo(page, start);
    await page.keyboard.press("Enter");
    await pass(page, WALLET);
    await expect(page.locator(".close-start .tx-line")).toHaveText(
      "Signature cancelled. Nothing changed.",
    );
    await expect(start).toBeFocused();
    await expect(start).not.toHaveAttribute("aria-busy", "true");
  });

  test("doing what the autopilot suggests", async ({ page }) => {
    await open(page, { screen: "overview", scenario: "warnOnly", lang: "en" });
    await tabTo(page, page.locator(".suggestion .button-primary"));
    await page.keyboard.press("Enter");
    const dialog = page.locator("dialog[open]");
    await expect(dialog.locator(".dialog-title")).toBeFocused();
    await tabTo(page, dialog.locator(".button-primary"));
    await page.keyboard.press("Enter");
    await pass(page, WALLET);
    await expect(dialog).toHaveCount(0);
    // The button is gone: focus goes to what became of it.
    await expect(page.locator(".suggestion-done")).toBeFocused();
  });
});
