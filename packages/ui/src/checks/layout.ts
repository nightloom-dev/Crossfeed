/**
 * What a browser sees wrong in a layout drawn with these components and styles (WCAG 1.3.2,
 * 1.4.10). The prototype's browser checks and the web app's run it in the page
 * (`@ballast/ui/checks/layout`); no app's bundle includes it.
 */

/** What is wrong with the layout as it is now, one line per problem. Runs in the page. */
export function layoutProblems(): string[] {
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

  // A table where there is room and its pairs where there is not: one of them at a time.
  for (const wide of document.body.querySelectorAll(".wide-only")) {
    const narrow = wide.parentElement?.querySelector(":scope > .narrow-only");
    if (narrow != null && drawn(wide) && drawn(narrow)) {
      problems.push(`shown twice, wide and narrow: ${nameOf(wide)} and ${nameOf(narrow)}`);
    }
  }
  return problems;
}
