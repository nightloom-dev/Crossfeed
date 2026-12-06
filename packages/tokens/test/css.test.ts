import { describe, expect, it } from "vitest";
import {
  COLOR_ROLES,
  color,
  colorProperty,
  colorVar,
  motion,
  spaceVar,
  type ThemeName,
  toCss,
} from "../src/index.js";
import { expectGenerated } from "./generated.js";

const css = toCss();

/** The declarations of the first rule with `selector`, found after `from`. */
function rule(selector: string, from = 0): ReadonlyMap<string, string> {
  const open = css.indexOf(`${selector} {\n`, from);
  expect(open, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  const body = css.slice(open + selector.length + 3, css.indexOf("}", open));
  return new Map(
    body
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((line) => {
        const match = /^([a-z0-9-]+): (.+);$/u.exec(line);
        expect(match, line).not.toBeNull();
        return [match?.[1] ?? "", match?.[2] ?? ""] as const;
      }),
  );
}

const SCOPES: readonly (readonly [string, string, ThemeName])[] = [
  ["the default", ":root", "light"],
  ["the system's dark mode", ':root:where(:not([data-theme="light"]))', "dark"],
  ["data-theme=dark", ':root[data-theme="dark"]', "dark"],
];

describe("tokens.css", () => {
  it("is generated from the tokens", () => {
    expectGenerated(new URL("../tokens.css", import.meta.url), css);
  });

  it.each(SCOPES)("gives every role its %s color", (_name, selector, theme) => {
    const declared = rule(selector);
    expect(declared.get("color-scheme")).toBe(theme);
    for (const role of COLOR_ROLES) {
      expect(declared.get(colorProperty(role)), role).toBe(color(theme, role));
    }
  });

  it("follows the system's dark mode only inside its media query", () => {
    expect(css).toContain(
      '@media (prefers-color-scheme: dark) {\n  :root:where(:not([data-theme="light"])) {',
    );
  });

  it("stops motion for readers who ask for less", () => {
    const query = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(query).toBeGreaterThan(0);
    const still = rule(":root", query);
    for (const name of Object.keys(motion.duration)) {
      expect(still.get(`--duration-${name}`), name).toBe("0ms");
    }
  });

  it("states lengths in rem and breakpoints in em, so they follow the reader's font size", () => {
    const root = rule(":root");
    expect(root.get("--space-4")).toBe("1rem");
    expect(root.get("--space-0-5")).toBe("0.125rem");
    expect(root.get("--text-hero-size")).toBe("4.5rem");
    expect(css).toContain("@media (min-width: 37.5em)");
  });

  it("closes every brace it opens", () => {
    expect(css.split("{").length).toBe(css.split("}").length);
  });
});

describe("references", () => {
  it("name custom properties after roles and steps", () => {
    expect(colorProperty("accent.fillHover")).toBe("--color-accent-fill-hover");
    expect(colorVar("status.critical.tint")).toBe("var(--color-status-critical-tint)");
    expect(spaceVar("0.5")).toBe("var(--space-0-5)");
    expect(spaceVar("4")).toBe("var(--space-4)");
  });
});
