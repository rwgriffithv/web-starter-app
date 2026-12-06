import fs from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// Mirror scripts/dev.mjs: the webapp loads .env.app, and startup enforces the
// env admin credentials, so the tests must use the same values.
if (fs.existsSync(".env.app")) {
  process.loadEnvFile(".env.app");
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: "list",
  use: {
    baseURL: "http://localhost:3000",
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
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
