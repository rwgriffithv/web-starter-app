import fs from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// Mirror scripts/dev.mjs: .env supplies the shared service ports and .env.app
// supplies app runtime values. Parse into a local object instead of calling
// process.loadEnvFile: that mutates process.env (so .env wins over .env.app)
// and the values are inherited by `npm run dev`, where they would outrank the
// runner's own file loading. Shell values still win over both files.
function parseEnvFile(file: string): Record<string, string> {
  const env: Record<string, string> = {};
  if (!fs.existsSync(file)) return env;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    let line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    line = line.replace(/^\s+/, "").replace(/^export\s+/, "");
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    let value = match[2].replace(/^\s+/, "");
    if (value.startsWith('"')) {
      const end = value.indexOf('"', 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else if (value.startsWith("'")) {
      const end = value.indexOf("'", 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else if (value.startsWith("#")) {
      value = "";
    } else {
      value = value.replace(/\s+#.*$/, "").replace(/\s+$/, "");
    }
    env[match[1]] = value;
  }
  return env;
}

function withoutEmpty(env: Record<string, string | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value !== "") result[key] = value;
  }
  return result;
}

const merged = {
  ...withoutEmpty(parseEnvFile(".env")),
  ...withoutEmpty(parseEnvFile(".env.app")),
  ...withoutEmpty(process.env),
};
const port = merged.PORT || "3000";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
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
