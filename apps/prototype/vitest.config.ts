import { defineConfig } from "vitest/config";

/**
 * Workspace packages are read from their TypeScript sources (the `source` export
 * condition, as in `tsconfig.base.json`), so tests never need a build first.
 */
const conditions = ["source", "module", "node", "development|production"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  // Days and times are read on the reader's calendar: tests read it in one time zone.
  test: { env: { TZ: "UTC" } },
});
