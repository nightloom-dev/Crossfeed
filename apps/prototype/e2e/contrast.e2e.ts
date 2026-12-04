/**
 * Contrast themes (docs/ux/accessibility.md, "Режимы отображения"): in a Windows contrast
 * theme the system paints with a few colors of its own and drops backgrounds and shadows.
 * Chromium emulates a light one and a dark one. On every screen of every scenario, and in
 * every state a session passes through:
 *
 * - nothing paints in a color of its own, so the person's theme holds everywhere;
 * - text, icons and chart marks stand out from what is behind them;
 * - what the normal theme draws as a box — a control, a tinted block — keeps an outline,
 *   since its background is gone;
 * - the chosen option is marked by its check, not by its background alone.
 *
 * The focus ring in a contrast theme is checked with the keyboard (keyboard.e2e.ts).
 */
import type { Page } from "@playwright/test";
import { expect, open, SCENARIOS, SCREENS, settle, THEMES, test, unfold } from "./support.js";
import { WALKS } from "./walks.js";

/** The colors a contrast theme paints with: CSS system colors. */
const SYSTEM_COLORS = [
  "Canvas",
  "CanvasText",
  "LinkText",
  "VisitedText",
  "ActiveText",
  "ButtonFace",
  "ButtonText",
  "ButtonBorder",
  "Field",
  "FieldText",
  "Highlight",
  "HighlightText",
  "SelectedItem",
  "SelectedItemText",
  "Mark",
  "MarkText",
  "GrayText",
  "AccentColor",
  "AccentColorText",
];

/**
 * Runs in the page twice. In the normal theme it marks with `data-box` what is drawn as a
 * box: a border all round, or a background other than what is behind it. In the contrast
 * theme it returns what is wrong, one line per problem, and clears the marks.
 */
function paintProblems({
  stage,
  systemColors,
}: {
  stage: "normal" | "contrast";
  systemColors: readonly string[];
}): string[] {
  const nameOf = (element: Element) => {
    const classes = [...element.classList].map((name) => `.${name}`).join("");
    const text = (element.textContent ?? "").trim().replace(/\s+/gu, " ").slice(0, 40);
    return `${element.localName}${classes}${text === "" ? "" : ` «${text}»`}`;
  };
  const numbers = (color: string) => (color.match(/[\d.]+/gu) ?? []).map(Number);
  const painted = (color: string) => color.startsWith("rgb") && (numbers(color)[3] ?? 1) > 0;
  const rgb = (color: string) => numbers(color).slice(0, 3).join(", ");
  const COLORS = /rgba?\([^)]*\)/gu;
  const SIDES = ["top", "right", "bottom", "left"];

  // Drawn: shown, and larger than the pixel that hides words meant for a screen reader alone.
  const drawn = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width * box.height > 1 && element.checkVisibility({ visibilityProperty: true });
  };
  // The color behind what an element draws: the nearest background, from `from` outward.
  const backdrop = (from: Element | null): string => {
    for (let node = from; node !== null; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      if (painted(color)) {
        return color;
      }
    }
    return "";
  };
  const line = (style: CSSStyleDeclaration, prefix: string) => {
    const kind = style.getPropertyValue(`${prefix}-style`);
    return (
      kind !== "none" &&
      kind !== "hidden" &&
      Number.parseFloat(style.getPropertyValue(`${prefix}-width`)) > 0 &&
      painted(style.getPropertyValue(`${prefix}-color`))
    );
  };
  // An edge that shows: a border all round or an outline, unlike what is behind the element.
  const outlined = (element: Element) => {
    const style = getComputedStyle(element);
    const behind = rgb(backdrop(element.parentElement));
    const shows = (prefix: string) =>
      line(style, prefix) && rgb(style.getPropertyValue(`${prefix}-color`)) !== behind;
    return SIDES.every((side) => shows(`border-${side}`)) || shows("outline");
  };

  const elements = [...document.body.querySelectorAll("*")].filter(drawn);
  if (stage === "normal") {
    // A slider, a check box or a radio button of the system's own draws itself in either
    // theme, and leaves its background unpainted.
    const native = 'input:is([type="range"], [type="checkbox"], [type="radio"])';
    for (const element of elements) {
      if (element.matches(native) && getComputedStyle(element).appearance !== "none") {
        continue;
      }
      const fill = getComputedStyle(element).backgroundColor;
      const behind = backdrop(element.parentElement);
      if ((painted(fill) && rgb(fill) !== rgb(behind)) || outlined(element)) {
        element.setAttribute("data-box", "");
      }
    }
    return [];
  }

  const problems: string[] = [];
  const probe = document.createElement("span");
  probe.style.forcedColorAdjust = "none";
  document.body.append(probe);
  const theme = new Set(
    systemColors.map((name) => {
      probe.style.color = name;
      return rgb(getComputedStyle(probe).color);
    }),
  );
  probe.remove();

  const ownText = (element: Element) =>
    [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
    );
  for (const element of elements) {
    for (const pseudo of [null, "::before", "::after"]) {
      const style = getComputedStyle(element, pseudo);
      if (pseudo !== null && (style.content === "none" || style.content === "normal")) {
        continue;
      }
      const shape = pseudo === null && element instanceof SVGGeometryElement;
      const icon = shape ? element.ownerSVGElement : null;
      const where = `${icon ? `${nameOf(icon)} › ` : ""}${nameOf(element)}${pseudo ?? ""}`;
      const quoted = style.content.match(/^["'](.*)["']$/su)?.[1] ?? "";
      const text = pseudo === null ? ownText(element) : quoted.trim() !== "";
      // A mark keeps colors of its own choosing: a bar, a point or a scale of a chart.
      const mark = style.forcedColorAdjust === "none" && !(element instanceof SVGElement);

      // The underline is left out: Chromium paints it in the theme's color of the words,
      // but reports the color it would have had.
      const inks: [part: string, color: string][] = [];
      if (text) {
        inks.push(["text", style.color]);
      }
      const fills = [style.backgroundColor, ...(style.backgroundImage.match(COLORS) ?? [])].filter(
        painted,
      );
      inks.push(...fills.map((color): [string, string] => ["background", color]));
      for (const prefix of [...SIDES.map((side) => `border-${side}`), "outline"]) {
        if (line(style, prefix)) {
          inks.push([prefix, style.getPropertyValue(`${prefix}-color`)]);
        }
      }
      for (const color of style.boxShadow.match(COLORS) ?? []) {
        inks.push(["shadow", color]);
      }
      const strokes = shape ? [style.fill, style.stroke].filter(painted) : [];
      inks.push(...strokes.map((color): [string, string] => ["fill or stroke", color]));

      for (const [part, color] of inks) {
        if (painted(color) && !theme.has(rgb(color))) {
          problems.push(`not a theme color: ${where}, ${part} ${color}`);
        }
      }

      // Words and shapes lie on the element's own background, or on what is behind it; a
      // mark's fill lies on what is behind the mark.
      const under = rgb(
        pseudo !== null && painted(style.backgroundColor)
          ? style.backgroundColor
          : backdrop(mark ? element.parentElement : element),
      );
      if (text && rgb(style.color) === under) {
        problems.push(`drawn in the color behind it: ${where}, text`);
      }
      if (strokes.length > 0 && strokes.every((color) => rgb(color) === under)) {
        problems.push(`drawn in the color behind it: ${where}, ${strokes.join(" and ")}`);
      }
      if (mark && fills.length > 0 && fills.every((color) => rgb(color) === under)) {
        problems.push(`drawn in the color behind it: ${where}, background`);
      }
    }
  }

  // What was a box keeps an edge — but a mark, which keeps its fill, and a band across the
  // whole window, which has the edge line it had.
  const screenWidth = document.documentElement.clientWidth;
  for (const box of document.querySelectorAll("[data-box]")) {
    const mark = getComputedStyle(box).forcedColorAdjust === "none";
    const band = box.getBoundingClientRect().width >= screenWidth - 1;
    if (drawn(box) && !mark && !band && !outlined(box)) {
      problems.push(`loses its outline: ${nameOf(box)}`);
    }
    box.removeAttribute("data-box");
  }

  // A chosen option shows a check; an option not chosen shows none.
  for (const label of document.querySelectorAll("label")) {
    const radio = label.querySelector('input[type="radio"]');
    if (!(radio instanceof HTMLInputElement) || !drawn(label)) {
      continue;
    }
    const checked = [...label.querySelectorAll("svg")].some(drawn);
    if (radio.checked && !checked) {
      problems.push(`chosen, but only its background said so: ${nameOf(label)}`);
    } else if (!radio.checked && checked) {
      problems.push(`not chosen, but marked: ${nameOf(label)}`);
    }
  }
  return [...new Set(problems)];
}

/** What would go wrong in a contrast theme, seen against the page in its normal theme. */
async function contrastProblems(page: Page): Promise<string[]> {
  const look = (stage: "normal" | "contrast") =>
    page.evaluate(paintProblems, { stage, systemColors: SYSTEM_COLORS });
  await settle(page);
  await look("normal");
  await page.emulateMedia({ forcedColors: "active" });
  // Colors that change may be eased into: look once they have arrived.
  await settle(page);
  const problems = await look("contrast");
  await page.emulateMedia({ forcedColors: "none" });
  await settle(page);
  return problems;
}

async function expectContrastTheme(page: Page): Promise<void> {
  expect(await contrastProblems(page)).toEqual([]);
}

for (const palette of THEMES) {
  test.describe(`a ${palette} contrast theme`, () => {
    test.use({ colorScheme: palette });

    for (const scenario of SCENARIOS) {
      test(`every screen of the ${scenario} scenario`, async ({ page }) => {
        for (const screen of SCREENS) {
          await test.step(screen, async () => {
            await open(page, { screen, scenario, stale: true, degraded: "kamino" });
            await unfold(page);
            await expectContrastTheme(page);
          });
        }
      });
    }

    for (const { title, walk } of WALKS) {
      test(title, async ({ page }) => {
        await walk(page, "ru", expectContrastTheme);
      });
    }
  });
}

test("the check sees what a contrast theme would lose or leave in a color of its own", async ({
  page,
}) => {
  await open(page, { screen: "more" });
  await page.evaluate(() => {
    document.querySelector("main")?.insertAdjacentHTML(
      "beforeend",
      `<span class="own-mark" style="display: block; width: 2rem; height: 0.5rem;
         forced-color-adjust: none; background: #e33"></span>
       <svg class="own-icon" style="color: #e33" width="16" height="16" viewBox="0 0 16 16">
         <path d="M0 0h16v16H0Z" fill="currentColor" /></svg>
       <p class="unseen" style="forced-color-adjust: none; color: Canvas">unseen</p>
       <p class="tinted" style="padding: 0.5rem; background: #fec">tinted</p>
       <label class="chosen"><input type="radio" checked style="opacity: 0"> chosen</label>`,
    );
  });
  expect(await contrastProblems(page)).toEqual([
    "not a theme color: span.own-mark, background rgb(238, 51, 51)",
    "not a theme color: svg.own-icon › path, fill or stroke rgb(238, 51, 51)",
    "drawn in the color behind it: p.unseen «unseen», text",
    "loses its outline: p.tinted «tinted»",
    "chosen, but only its background said so: label.chosen «chosen»",
  ]);
});
