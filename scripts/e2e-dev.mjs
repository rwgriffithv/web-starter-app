#!/usr/bin/env node
// Disposable E2E stack runner used as Playwright's webServer.command. It owns
// only .cache/e2e state: isolated data roots, Vite cache, and fresh DBs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureChromium } from "./playwright-browsers.mjs";
import { stripEnvKey } from "./env.mjs";
import { assertPortsFree, resolveE2EPorts } from "./ports.mjs";

const root = process.cwd();
const e2eRoot = path.join(root, ".cache", "e2e");
const dataRoot = path.join(e2eRoot, "data");
const viteCacheDir = path.join(e2eRoot, "vite");
const binDir = path.join(e2eRoot, "bin");
const lockPath = path.join(e2eRoot, "runner.lock");

let ports;
try {
  ports = resolveE2EPorts(process.env);
} catch (error) {
  console.error(`[e2e] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const vitePort = ports.E2E_PORT;
const serverPort = ports.E2E_SERVER_PORT;
const mediaPort = ports.E2E_MEDIA_PORT;
const authPort = ports.E2E_AUTH_PORT;
const speechPort = ports.E2E_SPEECH_PORT;
const messagePort = ports.E2E_MESSAGE_PORT;
const smtpPort = ports.E2E_SMTP_PORT;
const smtpHttpPort = ports.E2E_SMTP_HTTP_PORT;

const children = new Set();
let stopping = false;
let stopExitCode = 0;
let exiting = false;
let lockOwned = false;

function fail(message) {
  throw new Error(message);
}

function insideE2E(target) {
  const resolved = path.resolve(target);
  const boundary = path.resolve(e2eRoot);
  return resolved === boundary || resolved.startsWith(`${boundary}${path.sep}`);
}

function removeDisposable(target) {
  if (!insideE2E(target)) fail(`refusing to delete ${target}; it is not under ${e2eRoot}`);
  fs.rmSync(path.resolve(target), { recursive: true, force: true });
}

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
        fail(`another E2E run is active (pid ${pid}, lock ${lockPath})`);
      }
      fs.rmSync(lockPath, { force: true });
    }
  }
  fail(`could not acquire ${lockPath}`);
}

function cleanupLock() {
  if (!lockOwned) return;
  try {
    fs.rmSync(lockPath, { force: true });
  } catch {
    /* best effort */
  }
  lockOwned = false;
}

function finish(exitCode) {
  if (exiting) return;
  exiting = true;
  cleanupLock();
  process.exit(exitCode);
}

function killChildren(signal) {
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try {
      child.kill(signal);
    } catch {
      /* exited */
    }
  }
}

function stopAll(signal = "SIGTERM", exitCode = 0) {
  if (stopping) return;
  stopping = true;
  stopExitCode = exitCode;
  killChildren(signal);
  if (children.size === 0) {
    finish(exitCode);
    return;
  }
  const timer = setTimeout(() => {
    killChildren("SIGKILL");
    finish(stopExitCode);
  }, 3000);
  timer.unref();
}

function start(command, args, env) {
  const child = spawn(command, args, { cwd: root, env, stdio: "inherit" });
  children.add(child);
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`[e2e] child exited unexpectedly (${code ?? signal}): ${command}`);
      stopAll("SIGTERM", code && code !== 0 ? code : 1);
      return;
    }
    if (children.size === 0) finish(stopExitCode);
  });
  return child;
}

async function waitFor(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    if (stopping) throw new Error(`stopped while waiting for ${label}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label} did not become healthy at ${url}: ${last}`);
}

async function createPhraseProfiles() {
  const token = process.env.SPEECH_API_TOKEN;
  if (!token) throw new Error("SPEECH_API_TOKEN is not set; run npm run test:e2e");
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const base = `http://127.0.0.1:${speechPort}/speech/api/v1/phrase-profiles`;
  const fixtures = [
    { id: "interrupt", label: "Interrupt", phrases: ["stop"] },
    { id: "commands", label: "Commands", phrases: ["next step", "go back"] },
  ];
  for (const { id, label, phrases } of fixtures) {
    const put = await fetch(`${base}/${id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ label, enabled: true, phrases }),
      signal: AbortSignal.timeout(5000),
    });
    if (!put.ok) throw new Error(`could not create the ${id} profile (HTTP ${put.status})`);
    const read = await fetch(`${base}/${id}`, { headers, signal: AbortSignal.timeout(5000) });
    if (!read.ok) throw new Error(`could not read back the ${id} profile (HTTP ${read.status})`);
    const profile = await read.json();
    if (
      typeof profile !== "object" ||
      profile === null ||
      !("enabled" in profile) ||
      profile.enabled !== true
    ) {
      throw new Error(`the ${id} profile was created but is not enabled`);
    }
  }
}

async function main() {
  acquireLock();
  fs.mkdirSync(e2eRoot, { recursive: true });

  await assertPortsFree([
    { label: "vite", port: vitePort, envName: "E2E_PORT" },
    { label: "app server", port: serverPort, envName: "E2E_SERVER_PORT" },
    { label: "media", port: mediaPort, envName: "E2E_MEDIA_PORT" },
    { label: "auth", port: authPort, envName: "E2E_AUTH_PORT" },
    { label: "speech", port: speechPort, envName: "E2E_SPEECH_PORT" },
    { label: "message", port: messagePort, envName: "E2E_MESSAGE_PORT" },
    { label: "smtp", port: smtpPort, envName: "E2E_SMTP_PORT" },
    { label: "smtp http", port: smtpHttpPort, envName: "E2E_SMTP_HTTP_PORT" },
  ]);

  removeDisposable(dataRoot);
  removeDisposable(viteCacheDir);

  for (const binary of ["app-server", "auth-server", "media-server", "message-server"]) {
    const target = path.join(binDir, binary);
    if (!fs.existsSync(target)) fail(`missing ${target}; run npm run test:e2e`);
  }
  await ensureChromium({ install: false });
  if (!process.env.SPEECH_API_TOKEN) fail("SPEECH_API_TOKEN is not set; run npm run test:e2e");
  if (!process.env.MESSAGE_API_TOKEN) fail("MESSAGE_API_TOKEN is not set; run npm run test:e2e");
  if (!process.env.MESSAGE_CURSOR_KEY) fail("MESSAGE_CURSOR_KEY is not set; run npm run test:e2e");

  start(process.execPath, [path.join(root, "e2e", "support", "fake-smtp.mjs")], {
    ...stripEnvKey(process.env, "MESSAGE_CONTENT_KEY"),
    E2E_SMTP_PORT: smtpPort,
    E2E_SMTP_HTTP_PORT: smtpHttpPort,
  });
  await waitFor(`http://127.0.0.1:${smtpHttpPort}/healthz`, 30_000, "fake smtp");

  start(process.execPath, [path.join(root, "e2e", "support", "fake-speech.mjs")], {
    ...stripEnvKey(process.env, "MESSAGE_CONTENT_KEY"),
    SPEECH_SERVICE_URL: `http://127.0.0.1:${speechPort}`,
  });
  await waitFor(`http://127.0.0.1:${speechPort}/speech/healthz`, 30_000, "fake speech");
  await createPhraseProfiles();

  for (const key of [
    "E2E_APP_DATABASE_URL",
    "E2E_AUTH_DATABASE_URL",
    "E2E_MEDIA_DATABASE_URL",
    "E2E_MESSAGE_DATABASE_URL",
  ]) {
    if (!process.env[key]) fail(`${key} is not set; run npm run test:e2e`);
  }
  const appEnv = {
    ...process.env,
    E2E: "1",
    APP_VITE_PORT: vitePort,
    APP_SERVER_PORT: serverPort,
    VITE_CACHE_DIR: viteCacheDir,
    MEDIA_PORT: mediaPort,
    AUTH_PORT: authPort,
    SPEECH_PORT: speechPort,
    MESSAGE_PORT: messagePort,
    DEV_BIN_DIR: binDir,
    E2E_SKIP_GO_BUILD: "1",
    PUBLIC_ORIGIN: `http://127.0.0.1:${vitePort}`,
    DATABASE_URL: process.env.E2E_APP_DATABASE_URL,
    AUTH_DATABASE_URL: process.env.E2E_AUTH_DATABASE_URL,
    MEDIA_DATABASE_URL: process.env.E2E_MEDIA_DATABASE_URL,
    MESSAGE_DATABASE_URL: process.env.E2E_MESSAGE_DATABASE_URL,
    AUTH_KEY_DIR: path.join(dataRoot, "auth-keys"),
    MEDIA_DATA_DIR: path.join(dataRoot, "media", "data"),
    MEDIA_TMP_DIR: path.join(dataRoot, "media", "tmp"),
    MEDIA_TUS_DIR: path.join(dataRoot, "media", "tmp", "tus"),
    AUTH_SERVICE_URL: `http://127.0.0.1:${authPort}`,
    MEDIA_SERVICE_URL: `http://127.0.0.1:${mediaPort}`,
    SPEECH_SERVICE_URL: `http://127.0.0.1:${speechPort}`,
    MESSAGE_SERVICE_URL: `http://127.0.0.1:${messagePort}`,
    AUTH_JWKS_URL: `http://127.0.0.1:${authPort}/auth/api/v1/jwks.json`,
    MESSAGE_API_TOKEN: process.env.MESSAGE_API_TOKEN,
    MESSAGE_CURSOR_KEY: process.env.MESSAGE_CURSOR_KEY,
    MESSAGE_HOST: "127.0.0.1",
    MESSAGE_SMTP_HOST: "127.0.0.1",
    MESSAGE_SMTP_PORT: String(smtpPort),
    MESSAGE_SMTP_FROM: "noreply@example.test",
    MESSAGE_SMTP_TLS: "none",
    AUTH_LOGIN_RATE_LIMIT_PER_IP: "1000",
    AUTH_LOGIN_RATE_LIMIT_PER_IDENTIFIER: "1000",
    AUTH_ACCOUNT_MUTATION_RATE_LIMIT_PER_IP: "1000",
    AUTH_ACCOUNT_MUTATION_RATE_LIMIT_PER_IDENTIFIER: "1000",
    AUTH_CAPABILITY_MINT_RATE_LIMIT_PER_CLIENT: "6000",
    AUTH_CAPABILITY_INTROSPECT_RATE_LIMIT_PER_CLIENT: "6000",
    AUTH_ACCESS_TOKEN_MINT_RATE_LIMIT_PER_SESSION: "6000",
    MEDIA_RATE_LIMIT_PUBLIC: "1000",
    MEDIA_RATE_LIMIT_PRIVATE: "1000",
    MEDIA_RATE_LIMIT_UPLOAD: "1000",
    MEDIA_RATE_LIMIT_API: "1000",
  };
  // Keep MESSAGE_CONTENT_KEY app-only.

  start(process.execPath, [path.join(root, "scripts", "dev.mjs")], appEnv);
  await waitFor(`http://127.0.0.1:${vitePort}/api/health`, 180_000, "app (via Vite proxy)");
  console.log(`[e2e] ready http://127.0.0.1:${vitePort} data=${dataRoot}`);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stopAll(signal, 0));
}
process.on("exit", cleanupLock);

main().catch((error) => {
  console.error(`[e2e] ${error instanceof Error ? error.message : String(error)}`);
  stopAll("SIGTERM", 1);
});
