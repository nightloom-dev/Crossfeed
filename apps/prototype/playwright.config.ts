/**
 * The prototype's checks in a real browser (docs/ux/accessibility.md, "Как проверяем"):
 * axe-core against WCAG A and AA, and what axe can't see — layout down to 320 px, the
 * keyboard and focus, target sizes, reduced motion and contrast themes; and the build as
 * one file, opened from disk. `make ux-check` runs them, on every PR too.
 *
 * They run against the production build, served by `vite preview`, in Chromium.
 */
import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
// biome-ignore lint/complexity/useLiteralKeys: noPropertyAccessFromIndexSignature needs brackets.
const CI = process.env["CI"] !== undefined;

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  fullyParallel: true,
  forbidOnly: CI,
  // A check that fails once is a finding, not noise: no retries.
  retries: 0,
  reporter: CI ? [["github"], ["list"]] : "list",
  // The flows wait for the pretend wallet and for "close everything" step by step.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm exec vite build && pnpm exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !CI,
    timeout: 120_000,
  },
});
