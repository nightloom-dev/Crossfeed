/**
 * The web app's checks in a real browser (docs/ux/accessibility.md, "Как проверяем"): axe
 * against WCAG A and AA, the layout from a phone to a desktop, and what a visitor without
 * a wallet does. `make ux-check` runs them after the prototype's.
 *
 * They run against the production build, served by `vite preview`, in Chromium. No check
 * reaches a network: the tests answer `/rpc` themselves.
 */
import { defineConfig, devices } from "@playwright/test";

const PORT = 4174;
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
