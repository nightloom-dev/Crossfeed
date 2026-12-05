/**
 * The UX review's capture (`ux-review/README.md`): the production build, served by
 * `vite preview` on a port of its own, in Chromium. `run.sh` starts it.
 */
import { defineConfig, devices } from "@playwright/test";

const PORT = 4181;

export default defineConfig({
  testDir: ".",
  testMatch: "capture.e2e.ts",
  fullyParallel: true,
  retries: 0,
  reporter: "line",
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm exec vite build && pnpm exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    cwd: "..",
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
