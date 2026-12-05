import { defineConfig } from "vite";

/**
 * The service as one file for Node, `dist/main.js`: the workspace's packages are read from
 * their TypeScript sources (the `source` export condition) and bundled with everything
 * they import, so running it needs no build of theirs and no `node_modules` beside it.
 * Node's own modules, `node:sqlite` among them, stay imports.
 */
const conditions = ["source", "module", "node", "production"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions }, noExternal: true, target: "node" },
  build: { ssr: "src/main.ts", target: "node22", outDir: "dist", emptyOutDir: true },
});
