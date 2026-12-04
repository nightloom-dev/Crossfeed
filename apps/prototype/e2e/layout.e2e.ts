/**
 * Layout (WCAG 1.3.2, 1.4.10): at 320 px — a phone, and a 1280 px window zoomed to 400% —
 * and on a tablet and a desktop, every screen of every scenario in both languages, as
 * opened and unfolded: nothing scrolls sideways or leaves the screen, no text is cut off
 * or spills out of its card, no two controls lie on each other, the headroom chart keeps
 * its labels inside and apart, and CSS shows things in the markup's order. What needs the
 * owner is on the first screen, unscrolled. In a short window the header stops sticking, so
 * the page keeps its room.
 */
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

/** What is wrong with the layout as it is now, one line per problem. Runs in the page. */
function layoutProblems(): string[] {
  const problems: string[] = [];
  const nameOf = (element: Element) => {
    const classes = [...element.classList].map((name) => `.${name}`).join("");
    const text = (element.textContent ?? "").trim().replace(/\s+/gu, " ").slice(0, 40);
    return `${element.localName}${element.id === "" ? "" : `#${element.id}`}${classes} «${text}»`;
  };
  // Drawn on the screen: not hidden, not the row the headroom chart measures its labels in,
  // and larger than the 1 px that hides words meant for a screen reader alone, or the skip
  // link until it has focus.
  const drawn = (element: Element) => {
    if (element.closest(".hc-measure, [hidden], dialog:not([open])") !== null) {
      return false;
    }
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && element.checkVisibility({ visibilityProperty: true });
  };
  const overlap = (a: DOMRect, b: DOMRect) =>
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5;
  const span = (box: DOMRect) => `${Math.round(box.left)}–${Math.round(box.right)} px`;
  const elements = [...document.body.querySelectorAll("*")].filter(drawn);

  const page = document.documentElement;
  const width = page.clientWidth;
  if (page.scrollWidth > width) {
    problems.push(`the page scrolls sideways: ${page.scrollWidth} px in ${width} px`);
  }

  // Only the outermost of what leaves the screen: its contents leave with it.
  const outside: Element[] = [];
  for (const element of elements) {
    const box = element.getBoundingClientRect();
    if ((box.left < -0.5 || box.right > width + 0.5) && !outside.some((o) => o.contains(element))) {
      outside.push(element);
      problems.push(`leaves the screen: ${nameOf(element)} at ${span(box)} of ${width} px`);
    }
  }

  // Text is never cut off nor spills out of its box: an element holding only text is as
  // large as its text, across and, when it clips, down.
  for (const element of elements) {
    if (element.children.length > 0 || (element.textContent ?? "").trim() === "") {
      continue;
    }
    const style = getComputedStyle(element);
    const clips = style.overflowY !== "visible";
    if (element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1) {
      problems.push(
        `text too wide: ${nameOf(element)} needs ${element.scrollWidth} px, has ${element.clientWidth}`,
      );
    } else if (
      clips &&
      element.clientHeight > 0 &&
      element.scrollHeight > element.clientHeight + 1
    ) {
      problems.push(
        `text cut off: ${nameOf(element)} needs ${element.scrollHeight} px, has ${element.clientHeight}`,
      );
    }
  }

  // A card holds what is in it. An open dialog sits in the top layer, whatever it is in.
  for (const card of document.querySelectorAll(".card, dialog[open]")) {
    if (!drawn(card)) {
      continue;
    }
    const edge = card.getBoundingClientRect();
    const layer = card.closest("dialog[open]");
    const spill = [...card.querySelectorAll("*")].find((element) => {
      if (!drawn(element) || element.closest("dialog[open]") !== layer) {
        return false;
      }
      const box = element.getBoundingClientRect();
      return box.left < edge.left - 0.5 || box.right > edge.right + 0.5;
    });
    if (spill !== undefined) {
      problems.push(
        `leaves its card: ${nameOf(spill)} at ${span(spill.getBoundingClientRect())}, the card at ${span(edge)}`,
      );
    }
  }

  // No control lies on another. The page scrolls under the sticky header and the bottom
  // bar, so only controls of one layer count. A radio button covers its option on purpose.
  const layerOf = (element: Element) =>
    element.closest(".site-header, .nav-bottom, .proto-bar, dialog[open]");
  const controls = [
    ...document.querySelectorAll(
      'a[href], button, input:not([type="radio"]), select, textarea, [tabindex="0"]',
    ),
  ].filter((element) => drawn(element) && element.closest(".skip-link") === null);
  for (const [index, a] of controls.entries()) {
    for (const b of controls.slice(index + 1)) {
      if (a.contains(b) || b.contains(a) || layerOf(a) !== layerOf(b)) {
        continue;
      }
      if (overlap(a.getBoundingClientRect(), b.getBoundingClientRect())) {
        problems.push(`controls on each other: ${nameOf(a)} and ${nameOf(b)}`);
      }
    }
  }

  // The headroom chart: ticks and the labels at the ends of the bars stay inside the plot
  // and apart, and off the bar's name.
  for (const plot of document.querySelectorAll(".hc-plot")) {
    const edge = plot.getBoundingClientRect();
    const inside = (box: DOMRect) => box.left >= edge.left - 1 && box.right <= edge.right + 1;
    const ticks = [...plot.querySelectorAll(".hc-tick")].filter(drawn);
    for (const [index, tick] of ticks.entries()) {
      const box = tick.getBoundingClientRect();
      if (!inside(box)) {
        problems.push(`a tick outside the plot: ${nameOf(tick)} at ${span(box)}`);
      }
      const next = ticks[index + 1];
      if (next !== undefined && overlap(box, next.getBoundingClientRect())) {
        problems.push(`ticks on each other: ${nameOf(tick)} and ${nameOf(next)}`);
      }
    }
    for (const row of plot.querySelectorAll(".hc-row")) {
      const labels = [...row.querySelectorAll(".hc-end-label")].filter(drawn);
      const name = row.querySelector(".hc-row-label")?.getBoundingClientRect();
      for (const [index, label] of labels.entries()) {
        const box = label.getBoundingClientRect();
        if (!inside(box)) {
          problems.push(`an end label outside the plot: ${nameOf(label)} at ${span(box)}`);
        }
        if (name !== undefined && overlap(name, box)) {
          problems.push(`an end label on the bar's name: ${nameOf(label)}`);
        }
        for (const other of labels.slice(index + 1)) {
          if (overlap(box, other.getBoundingClientRect())) {
            problems.push(`end labels on each other: ${nameOf(label)} and ${nameOf(other)}`);
          }
        }
      }
    }
  }

  // CSS shows things in the markup's order, which is the order of reading and of Tab: no
  // `order`, no reversed flex, no dense grid, and no flex or grid item placed before the
  // one ahead of it in the markup — above it, or beside it on the left.
  const inFlow = (parent: Element): Element[] =>
    [...parent.children]
      .flatMap((child) =>
        getComputedStyle(child).display === "contents" ? inFlow(child) : [child],
      )
      .filter(
        (child) =>
          drawn(child) && !["absolute", "fixed"].includes(getComputedStyle(child).position),
      );
  for (const element of elements) {
    const style = getComputedStyle(element);
    if (style.order !== "0") {
      problems.push(`reordered with \`order: ${style.order}\`: ${nameOf(element)}`);
    }
    if (style.flexDirection.endsWith("-reverse") && style.display.includes("flex")) {
      problems.push(`reordered with \`${style.flexDirection}\`: ${nameOf(element)}`);
    }
    if (style.gridAutoFlow.includes("dense") && style.display.includes("grid")) {
      problems.push(`reordered with a dense grid: ${nameOf(element)}`);
    }
    if (!/flex|grid/u.test(style.display)) {
      continue;
    }
    const items = inFlow(element);
    for (const [index, item] of items.entries()) {
      const ahead = items[index - 1];
      if (ahead === undefined) {
        continue;
      }
      const before = ahead.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      const sameLine = box.top < before.bottom - 0.5 && before.top < box.bottom - 0.5;
      if (box.bottom <= before.top + 0.5 || (sameLine && box.right <= before.left + 0.5)) {
        problems.push(`shown ahead of what precedes it: ${nameOf(item)}, then ${nameOf(ahead)}`);
      }
    }
  }
  return problems;
}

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
