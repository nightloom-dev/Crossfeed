import { defineConfig } from "vitest/config";

/**
 * Workspace packages are read from their TypeScript sources (the `source` export
 * condition, as in `tsconfig.base.json`), so tests never need a build first.
 */
const conditions = ["source", "module", "node", "development|production"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    globalSetup: ["test/setup.ts"],
    // The steps share one account on one node, in order.
    fileParallelism: false,
    // A step sends several transactions, and the keeper's waits are real time.
    testTimeout: 120_000,
    // Building the node, if it is not built yet.
    hookTimeout: 600_000,
  },
});
