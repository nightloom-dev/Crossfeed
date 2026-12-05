/**
 * Gathers what `capture.e2e.ts` wrote beside each picture into `INDEX.md`: a reviewer's map
 * of the screens, their tiles, their words, and what the automatic checks found.
 *
 * Usage: node ux-review/index.ts <shots directory>
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Found {
  readonly id: string;
  readonly what: string;
  readonly variant: string;
  readonly state: string;
  readonly url: string;
  readonly files: readonly string[];
  readonly failed?: string;
  readonly text?: string;
  readonly axe?: readonly string[];
  readonly layout?: readonly string[];
  readonly console: readonly string[];
}

const dir = process.argv[2];
if (dir === undefined) {
  throw new Error("usage: node ux-review/index.ts <shots directory>");
}
const found = readdirSync(dir)
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Found)
  .sort((a, b) =>
    `${a.id} ${a.variant} ${a.state}`.localeCompare(`${b.id} ${b.variant} ${b.state}`),
  );

const lines: string[] = [
  "# Screens",
  "",
  `Pictures in \`${dir}\`. Each screen: desktop 1280×800 and phone 390×844 in the light theme,`,
  "some also on a desktop in the dark theme; tiles are the page a screen at a time, scrolled",
  'as a visitor scrolls it (`.1.png` is the top, the last is the bottom). "unfolded" is the same screen with every disclosure opened.',
  "",
];
const ids = [...new Set(found.map((one) => one.id))];
for (const id of ids) {
  const shots = found.filter((one) => one.id === id);
  const first = shots[0] as Found;
  lines.push(`## ${id}: ${first.what}`, "", `URL: \`${first.url}\``, "");
  for (const shot of shots) {
    lines.push(
      `- ${shot.variant}, ${shot.state}: ${shot.files.map((file) => `\`${file}\``).join(", ")}`,
    );
    if (shot.failed !== undefined) {
      lines.push(`  - FAILED TO REACH THIS STATE: ${shot.failed}`);
    }
    for (const problem of shot.layout ?? []) {
      lines.push(`  - layout: ${problem}`);
    }
    for (const error of shot.console) {
      lines.push(`  - console: ${error}`);
    }
  }
  const words = shots.find((one) => one.text !== undefined);
  if (words !== undefined) {
    lines.push("", `axe (all rules): ${words.axe?.length ? "" : "no violations"}`);
    for (const violation of words.axe ?? []) {
      lines.push(`- ${violation}`);
    }
    lines.push("", "<details><summary>Text on the page (desktop)</summary>", "", "```text");
    lines.push((words.text ?? "").replace(/\n{3,}/gu, "\n\n").trim(), "```", "", "</details>");
  }
  lines.push("");
}
writeFileSync(join(dir, "INDEX.md"), lines.join("\n"));
console.log(`${join(dir, "INDEX.md")}: ${ids.length} screens, ${found.length} pictures`);
