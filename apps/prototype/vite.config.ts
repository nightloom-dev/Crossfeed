import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Workspace packages are read from their TypeScript sources (the `source` export
 * condition, as in `tsconfig.base.json`), so the prototype never needs them built.
 */
const conditions = ["source", "module", "browser", "development|production"];

export default defineConfig({
  // Relative asset paths: the build opens from any folder, and from a single file.
  base: "./",
  plugins: [react()],
  resolve: { conditions },
  build: {
    target: "es2023",
    // Most of the bundle is the generated scenario data (about 0.9 MB of source, 0.2 MB
    // gzipped), loaded once per test session: one chunk is simpler than splitting it.
    chunkSizeWarningLimit: 1_200,
    // The typefaces go into the stylesheet itself: the prototype as one file opens from
    // disk and asks for nothing besides it. The largest of them is about 40 kB.
    assetsInlineLimit: 64 * 1024,
  },
});
