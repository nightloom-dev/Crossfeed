/**
 * The prototype as one HTML file, for usability sessions (`ballast-plan.md`, phase 7): the
 * built page with its stylesheet and script written into it. It opens from a file or from
 * any static host, offline, with nothing to install.
 *
 * After `vite build`, `node scripts/single-file.ts` writes `dist/ballast-prototype.html`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The file it writes, next to the built page. */
export const SINGLE_FILE = "ballast-prototype.html";

const SCRIPT = /<script\b[^>]*\bsrc="\.\/(assets\/[^"]+\.js)"[^>]*><\/script>/gu;
const STYLESHEET = /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="\.\/(assets\/[^"]+\.css)"[^>]*>/gu;

/** What would make the page load something besides itself, or break once inline. */
const LOADS_A_FILE = /\b(?:src|href)="(?!#|data:)[^"]*"/u;
const ENDS_A_SCRIPT = /<\/script|<!--/iu;
const ENDS_A_STYLE = /<\/style/iu;
const LOADS_CODE = /\bimport\s*\(|\bimport\.meta\b/u;
const LOADS_FROM_CSS = /\burl\(\s*(?!["']?data:)/iu;

/**
 * The page with each script and stylesheet it loads from `assets/` written into it.
 * `read` gives a file of the build by its path. Rather than write a page that would still
 * load a file, or that the browser would read differently once inline, it throws.
 */
export function singleFile(page: string, read: (path: string) => string): string {
  let scripts = 0;
  const inlined = page
    .replace(SCRIPT, (tag, path: string) => {
      if (!/\btype="module"/u.test(tag)) {
        throw new Error(`not a module script, so it would run before the page: ${tag}`);
      }
      const code = read(path);
      if (ENDS_A_SCRIPT.test(code)) {
        throw new Error(`${path} holds "</script" or "<!--", which would end it inline`);
      }
      if (LOADS_CODE.test(code)) {
        throw new Error(`${path} loads code or files of its own at run time`);
      }
      scripts += 1;
      return `<script type="module">\n${code}</script>`;
    })
    .replace(STYLESHEET, (_tag, path: string) => {
      const css = read(path);
      if (ENDS_A_STYLE.test(css)) {
        throw new Error(`${path} holds "</style", which would end it inline`);
      }
      if (LOADS_FROM_CSS.test(css)) {
        throw new Error(`${path} loads files of its own`);
      }
      return `<style>\n${css}</style>`;
    });
  if (scripts === 0) {
    throw new Error("the page loads no script from assets/: is this the built page?");
  }
  // Read what is left of the page alone, without the code just written into it.
  const rest = inlined.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gu, "");
  const left = LOADS_A_FILE.exec(rest);
  if (left !== null) {
    throw new Error(`the page still loads a file: ${left[0]}`);
  }
  return inlined;
}

/** `node scripts/single-file.ts [build folder]`: writes the file and says where. */
function main(folder: string): void {
  const read = (path: string) => readFileSync(resolve(folder, path), "utf8");
  const target = resolve(folder, SINGLE_FILE);
  const html = singleFile(read("index.html"), read);
  writeFileSync(target, html);
  const kilobytes = Math.round(Buffer.byteLength(html) / 1024);
  console.log(`${target}: ${kilobytes} kB, one file`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2] ?? fileURLToPath(new URL("../dist/", import.meta.url)));
}
