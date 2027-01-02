#!/usr/bin/env node
// Authoritative E2E entry point. It prepares everything Playwright needs
// outside webServer.timeout: disposable local PostgreSQL and per-run logical
// databases, generated tokens, Go service binaries, Chromium, and the E2E
// runner lock. Playwright's webServer then invokes the shared e2e profile.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "./env.mjs";
import { provisionE2EDatabases } from "./e2e-db.mjs";
import { prepareLocalPostgres } from "./local-postgres.mjs";
import { E2E_GO_BUILDS } from "./local-stack.mjs";
import { ensureChromium } from "./playwright-browsers.mjs";
import { findBusyPorts, resolveE2EPorts } from "./ports.mjs";

const root = process.cwd();
const e2eRoot = path.join(root, ".cache", "e2e");
const lockPath = path.join(e2eRoot, "runner.lock");
const playwrightCli = path.join(
  root,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "playwright.cmd" : "playwright",
);

let localPostgres = null;
let lockOwned = false;
let cleanupDone = false;
let playwrightChild = null;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function acquireLock() {
  fs.mkdirSync(e2eRoot, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      lockOwned = true;
      return;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let pid = 0;
      try {
        pid = Number(fs.readFileSync(lockPath, "utf8").trim());
      } catch {
        pid = 0;
      }
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) {
        throw new Error(`another E2E run is active (pid ${pid}, lock ${lockPath})`);
      }
      fs.rmSync(lockPath, { force: true });
    }
  }
  throw new Error(`could not acquire ${lockPath}`);
}

function cleanupDisposableState() {
  for (const name of ["data", "vite", "bin"]) {
    fs.rmSync(path.join(e2eRoot, name), { recursive: true, force: true });
  }
}

function cleanup() {
  if (cleanupDone) return;
  cleanupDone = true;
  if (localPostgres) {
    try {
      localPostgres.stop({ cleanup: true });
    } catch (error) {
      console.error(
        `[e2e] could not stop local PostgreSQL: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    localPostgres = null;
  }
  try {
    cleanupDisposableState();
  } catch (error) {
    console.error(
      `[e2e] could not remove disposable state: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (lockOwned) {
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      /* best effort */
    }
    lockOwned = false;
  }
}

function fail(message) {
  console.error(`[e2e] ${message}`);
  cleanup();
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
const configuredUsername = mergedEnv.ADMIN_USERNAME?.trim() || "";
const configuredPassword = mergedEnv.ADMIN_PASSWORD || "";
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
const vitePort = Number(ports.E2E_PORT);
const serverPort = Number(ports.E2E_SERVER_PORT);
const mediaPort = Number(ports.E2E_MEDIA_PORT);
const authPort = Number(ports.E2E_AUTH_PORT);
const speechPort = Number(ports.E2E_SPEECH_PORT);
const messagePort = Number(ports.E2E_MESSAGE_PORT);
const smtpPort = Number(ports.E2E_SMTP_PORT);
const smtpHttpPort = Number(ports.E2E_SMTP_HTTP_PORT);
const postgresPort = Number(ports.E2E_POSTGRES_PORT);

let e2eDatabases;
try {
  acquireLock();
  cleanupDisposableState();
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
    throw new Error("refusing to start a disposable E2E stack on an occupied port");
  }

  localPostgres = await prepareLocalPostgres({
    profile: "e2e",
    rootDir: path.join(e2eRoot, "postgres"),
    port: postgresPort,
    projectRoot: root,
    submoduleDir: path.join(root, "web-deploy-env"),
  });
  e2eDatabases = await provisionE2EDatabases({
    adminConnection: localPostgres.adminConnection,
    port: postgresPort,
    roles: localPostgres.roles,
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

Object.assign(process.env, {
  DATABASE_URL: e2eDatabases.E2E_APP_DATABASE_URL,
  AUTH_DATABASE_URL: e2eDatabases.E2E_AUTH_DATABASE_URL,
  MEDIA_DATABASE_URL: e2eDatabases.E2E_MEDIA_DATABASE_URL,
  MESSAGE_DATABASE_URL: e2eDatabases.E2E_MESSAGE_DATABASE_URL,
  ...e2eDatabases,
  ADMIN_USERNAME: username,
  ADMIN_PASSWORD: password,
  APP_VITE_PORT: String(vitePort),
  APP_SERVER_PORT: String(serverPort),
  MEDIA_PORT: String(mediaPort),
  AUTH_PORT: String(authPort),
  SPEECH_PORT: String(speechPort),
  MESSAGE_PORT: String(messagePort),
  E2E_MESSAGE_PORT: String(messagePort),
  E2E_SMTP_PORT: String(smtpPort),
  E2E_SMTP_HTTP_PORT: String(smtpHttpPort),
  AUTH_API_TOKEN: crypto.randomBytes(24).toString("hex"),
  MEDIA_API_TOKEN: crypto.randomBytes(24).toString("hex"),
  SPEECH_API_TOKEN: crypto.randomBytes(24).toString("hex"),
  MESSAGE_API_TOKEN: crypto.randomBytes(24).toString("hex"),
  MESSAGE_CURSOR_KEY: crypto.randomBytes(32).toString("hex"),
  MESSAGE_CONTENT_KEY: crypto.randomBytes(32).toString("hex"),
});

const binDir = path.join(e2eRoot, "bin");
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

try {
  await Promise.all(
    E2E_GO_BUILDS.map((service) =>
      buildGo(service.label, service.dir, service.target, path.join(binDir, service.binary)),
    ),
  );
  await ensureChromium();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

if (!fs.existsSync(playwrightCli)) {
  fail(`Playwright CLI not found at ${playwrightCli}. Run npm ci first.`);
}

function signalForExit(signal) {
  if (!signal) return 0;
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  return 1;
}

let signalCleanupTimer = null;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (
      playwrightChild &&
      playwrightChild.exitCode === null &&
      playwrightChild.signalCode === null
    ) {
      try {
        playwrightChild.kill(signal);
      } catch {
        /* already exited */
      }
      if (!signalCleanupTimer) {
        signalCleanupTimer = setTimeout(() => {
          if (
            playwrightChild &&
            playwrightChild.exitCode === null &&
            playwrightChild.signalCode === null
          ) {
            try {
              playwrightChild.kill("SIGKILL");
            } catch {
              /* already exited */
            }
          }
          cleanup();
          process.exit(signalForExit(signal) || 1);
        }, 5000);
      }
      return;
    }
    cleanup();
    process.exit(signalForExit(signal));
  });
}

const args = ui ? ["test", "--ui"] : ["test"];
playwrightChild = spawn(playwrightCli, args, { cwd: root, env: process.env, stdio: "inherit" });
playwrightChild.on("error", (error) => {
  fail(`failed to start Playwright: ${error.message}`);
});
playwrightChild.on("exit", (code, signal) => {
  if (signalCleanupTimer) clearTimeout(signalCleanupTimer);
  cleanup();
  process.exit(signal ? signalForExit(signal) : (code ?? 1));
});
