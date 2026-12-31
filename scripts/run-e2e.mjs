#!/usr/bin/env node
// Authoritative E2E entry point. It prepares everything Playwright needs
// outside webServer.timeout, then launches the project-local Playwright CLI
// with PLAYWRIGHT_BROWSERS_PATH already set.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "./env.mjs";
import { provisionE2EDatabases } from "./e2e-db.mjs";
import { ensureChromium } from "./playwright-browsers.mjs";
import { findBusyPorts, resolveE2EPorts } from "./ports.mjs";

const root = process.cwd();
const playwrightCli = path.join(
  root,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "playwright.cmd" : "playwright",
);

function fail(message) {
  console.error(`[e2e] ${message}`);
  process.exit(1);
}

const cliArgs = process.argv.slice(2);
let ui = false;
for (const arg of cliArgs) {
  if (arg === "--ui") ui = true;
  else if (arg === "-h" || arg === "--help") {
    console.log("Usage: node scripts/run-e2e.mjs [--ui]");
    process.exit(0);
  } else fail(`unknown argument: ${arg}; usage: node scripts/run-e2e.mjs [--ui]`);
}

const merged = loadEnv([".env", ".env.app", ".env.seed"]);
const mergedEnv = { ...merged, ...process.env };
const configuredUsername = merged.ADMIN_USERNAME?.trim() || "";
const configuredPassword = merged.ADMIN_PASSWORD || "";
let username;
let password;
if (configuredUsername && configuredPassword) {
  username = configuredUsername;
  password = configuredPassword;
} else if (!configuredUsername && !configuredPassword) {
  username = "admin";
  password = "admin-password";
} else {
  fail(
    `ADMIN_USERNAME and ADMIN_PASSWORD must be set together; missing ${
      configuredUsername ? "ADMIN_PASSWORD" : "ADMIN_USERNAME"
    } in .env.seed or the shell.`,
  );
}

let ports;
try {
  ports = resolveE2EPorts(process.env);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
for (const [name, value] of Object.entries(ports)) process.env[name] = value;
const vitePort = ports.E2E_PORT;
const serverPort = ports.E2E_SERVER_PORT;
const mediaPort = ports.E2E_MEDIA_PORT;
const authPort = ports.E2E_AUTH_PORT;
const speechPort = ports.E2E_SPEECH_PORT;
const messagePort = ports.E2E_MESSAGE_PORT;
const smtpPort = ports.E2E_SMTP_PORT;
const smtpHttpPort = ports.E2E_SMTP_HTTP_PORT;

let e2eDatabases;
try {
  e2eDatabases = await provisionE2EDatabases(mergedEnv);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

Object.assign(process.env, {
  E2E: "1",
  DATABASE_URL: e2eDatabases.E2E_APP_DATABASE_URL,
  AUTH_DATABASE_URL: e2eDatabases.E2E_AUTH_DATABASE_URL,
  MEDIA_DATABASE_URL: e2eDatabases.E2E_MEDIA_DATABASE_URL,
  MESSAGE_DATABASE_URL: e2eDatabases.E2E_MESSAGE_DATABASE_URL,
  ...e2eDatabases,
  ADMIN_USERNAME: username,
  ADMIN_PASSWORD: password,
  APP_VITE_PORT: vitePort,
  APP_SERVER_PORT: serverPort,
  MEDIA_PORT: mediaPort,
  AUTH_PORT: authPort,
  SPEECH_PORT: speechPort,
  MESSAGE_PORT: messagePort,
  E2E_MESSAGE_PORT: messagePort,
  E2E_SMTP_PORT: smtpPort,
  E2E_SMTP_HTTP_PORT: smtpHttpPort,
  AUTH_API_TOKEN: "e2e-auth-token",
  MEDIA_API_TOKEN: "e2e-media-token",
  SPEECH_API_TOKEN: crypto.randomBytes(24).toString("hex"),
  MESSAGE_API_TOKEN: crypto.randomBytes(24).toString("hex"),
  MESSAGE_CURSOR_KEY: crypto.randomBytes(32).toString("hex"),
  MESSAGE_CONTENT_KEY: crypto.randomBytes(32).toString("hex"),
  SPEECH_INTERRUPT_PROFILE: "interrupt",
  MESSAGE_RATE_LIMIT_SEND: "100000",
  MESSAGE_RATE_LIMIT_SEND_GLOBAL: "100000",
  MESSAGE_RATE_LIMIT_READ: "100000",
  MESSAGE_RATE_LIMIT_ADDRESS: "10000",
  MESSAGE_RATE_LIMIT_GC: "1000",
  MESSAGE_RATE_LIMIT_SETTINGS_WRITE: "1000",
  MESSAGE_RATE_LIMIT_WINDOW_SECONDS: "60",
  MESSAGE_VERIFICATION_RESEND_COOLDOWN_SECONDS: "10",
  MESSAGE_EMAIL_MAX_ATTEMPTS: "3",
  MESSAGE_EMAIL_BACKOFF_BASE_SECONDS: "1",
  MESSAGE_EMAIL_BACKOFF_MAX_SECONDS: "2",
  MESSAGE_EMAIL_GLOBAL_PER_MINUTE: "100000",
  MESSAGE_EMAIL_PER_RECIPIENT_PER_HOUR: "100000",
  MESSAGE_GC_INTERVAL_HOURS: "0",
});

const busy = await findBusyPorts([
  { label: "vite", port: vitePort, envName: "E2E_PORT" },
  { label: "app server", port: serverPort, envName: "E2E_SERVER_PORT" },
  { label: "media", port: mediaPort, envName: "E2E_MEDIA_PORT" },
  { label: "auth", port: authPort, envName: "E2E_AUTH_PORT" },
  { label: "speech", port: speechPort, envName: "E2E_SPEECH_PORT" },
  { label: "message", port: messagePort, envName: "E2E_MESSAGE_PORT" },
  { label: "smtp", port: smtpPort, envName: "E2E_SMTP_PORT" },
  { label: "smtp http", port: smtpHttpPort, envName: "E2E_SMTP_HTTP_PORT" },
]);
if (busy.length > 0) {
  for (const { label, port, envName } of busy) {
    console.error(
      `[e2e] ${label} port ${port} is already in use. Stop that process or set ${envName}.`,
    );
  }
  fail("refusing to start a disposable E2E stack on an occupied port");
}

const binDir = path.join(root, ".cache", "e2e", "bin");
fs.mkdirSync(binDir, { recursive: true });

function buildGo(label, dir, target, output) {
  return new Promise((resolve, reject) => {
    console.log(`[e2e] building ${label}...`);
    const child = spawn("go", ["build", "-o", output, target], {
      cwd: path.join(root, dir),
      env: { ...process.env, GOWORK: "off", GOFLAGS: "" },
      stdio: "inherit",
    });
    child.on("error", (error) => reject(new Error(`${label} build failed: ${error.message}`)));
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} build failed (exit ${code ?? "unknown"})`));
    });
  });
}

await Promise.all([
  buildGo("app server", "server", "./cmd/app-server", path.join(binDir, "app-server")),
  buildGo(
    "auth server",
    "web-deploy-env/services/auth-server",
    "./cmd/server",
    path.join(binDir, "auth-server"),
  ),
  buildGo(
    "media server",
    "web-deploy-env/services/media-server",
    "./cmd/server",
    path.join(binDir, "media-server"),
  ),
  buildGo(
    "message server",
    "web-deploy-env/services/message-server",
    "./cmd/server",
    path.join(binDir, "message-server"),
  ),
]);

await ensureChromium();
if (!fs.existsSync(playwrightCli))
  fail(`Playwright CLI not found at ${playwrightCli}. Run npm ci first.`);

const args = ui ? ["test", "--ui"] : ["test"];
const child = spawn(playwrightCli, args, { cwd: root, env: process.env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (child.exitCode === null) child.kill(signal);
  });
}
child.on("error", (error) => fail(`failed to start Playwright: ${error.message}`));
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
