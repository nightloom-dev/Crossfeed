import { describe, expect, it } from "vitest";
import { singleFile } from "../../scripts/single-file.js";

const PAGE = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <title>Ballast — прототип</title>
    <script type="module" crossorigin src="./assets/index-abc.js"></script>
    <link rel="stylesheet" crossorigin href="./assets/index-def.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

/** A build of two files; `files` replaces either. */
function build(files: Record<string, string> = {}): (path: string) => string {
  const all: Record<string, string> = {
    "assets/index-abc.js": 'const price = "$1";\nrender(price);\n',
    "assets/index-def.css": "body { color: CanvasText; }\n",
    ...files,
  };
  return (path) => {
    const text = all[path];
    if (text === undefined) {
      throw new Error(`no ${path} in the build`);
    }
    return text;
  };
}

describe("singleFile", () => {
  it("writes the script and the stylesheet into the page, and keeps the rest", () => {
    // "$1" stays as it is: the code is written in as text, not as a replacement pattern.
    const html = singleFile(PAGE, build());
    expect(html).toContain(
      '<script type="module">\nconst price = "$1";\nrender(price);\n</script>',
    );
    expect(html).toContain("<style>\nbody { color: CanvasText; }\n</style>");
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain("<title>Ballast — прототип</title>");
    expect(html).not.toContain("./assets/");
  });

  it("refuses a page that would still load a file", () => {
    const page = PAGE.replace("</head>", '<link rel="icon" href="./favicon.svg">\n</head>');
    expect(() => singleFile(page, build())).toThrow('still loads a file: href="./favicon.svg"');
  });

  it("refuses a page without a built script", () => {
    expect(() => singleFile("<!doctype html><title>x</title>", build())).toThrow("loads no script");
  });

  it("refuses a classic script, which would run before the page is there", () => {
    const page = PAGE.replace('type="module" ', "");
    expect(() => singleFile(page, build())).toThrow("not a module script");
  });

  it.each([
    ["ends the script tag", 'const tag = "</script>";', "would end it inline"],
    ["opens an HTML comment", "const a = 1; <!-- b", "would end it inline"],
    ["loads a chunk", 'const chunk = import("./chunk.js");', "loads code or files"],
    ["loads a file", 'const icon = new URL("./icon.svg", import.meta.url);', "loads code or files"],
  ])("refuses a script that %s", (_name, code, problem) => {
    expect(() => singleFile(PAGE, build({ "assets/index-abc.js": code }))).toThrow(problem);
  });

  it.each([
    ["ends the style tag", "body::after { content: '</style>'; }", "would end it inline"],
    ["loads a font", '@font-face { src: url("./font.woff2"); }', "loads files"],
  ])("refuses a stylesheet that %s", (_name, css, problem) => {
    expect(() => singleFile(PAGE, build({ "assets/index-def.css": css }))).toThrow(problem);
  });

  it("lets a stylesheet keep a picture written into it", () => {
    const css = 'body { background: url("data:image/svg+xml,%3Csvg%3E%3C/svg%3E"); }';
    expect(singleFile(PAGE, build({ "assets/index-def.css": css }))).toContain(css);
  });
});
