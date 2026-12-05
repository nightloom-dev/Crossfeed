import { defineConfig } from "vite";

/**
 * The check as one file for Node, `dist/main.js`: the workspace's packages are read from
 * their TypeScript sources (the `source` export condition) and bundled with everything
 * they import, as the notifier does.
 */
const conditions = ["source", "module", "node", "production"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions }, noExternal: true, target: "node" },
  build: { ssr: "src/main.ts", target: "node22", outDir: "dist", emptyOutDir: true },
});
