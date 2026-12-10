import { defineConfig, devices } from "@playwright/test";
import { loadEnv } from "./scripts/env.mjs";

// One env loader for the dev runner and the test runner. `.env` supplies the
// shared service ports, `.env.app` supplies app runtime values, `.env.seed`
// supplies the seed-only first-admin credentials for the dev startup fallback,
// and the shell wins over all of them. Empty values are unset.
const merged = loadEnv([".env", ".env.app", ".env.seed"]);
const port = merged.PORT || "3000";

// Playwright starts the web server as a child process and runs specs in
// worker processes, so the app and the tests must see the same credentials.
// Apply the effective file values to this process without overriding a shell
// export; the workers and the webServer inherit them.
if (!process.env.ADMIN_USERNAME) {
  process.env.ADMIN_USERNAME = merged.ADMIN_USERNAME;
}
if (!process.env.ADMIN_PASSWORD) {
  process.env.ADMIN_PASSWORD = merged.ADMIN_PASSWORD;
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  ...(process.env.CI ? { workers: 1 } : {}),
  reporter: "list",
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run dev",
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
