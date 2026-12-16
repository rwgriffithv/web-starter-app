// Development wrapper: loads .env + .env.app for Next.js, .env + .env.media
// for the media server, and .env + .env.auth for the auth server, then runs
// everything (or one piece with `app` / `media` / `auth`).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "./env.mjs";
import { assertPortsFree } from "./ports.mjs";

const mode = process.argv[2] ?? "all";
if (!["all", "app", "media", "auth"].includes(mode)) {
  console.error(`[dev] unknown mode '${mode}' (use app, media, auth, or all)`);
  process.exit(1);
}
if (process.argv.length > 3) {
  console.error(`[dev] unexpected argument '${process.argv[3]}' (use app, media, auth, or all)`);
  process.exit(1);
}

const mediaPort = loadEnv([".env", ".env.media"]).MEDIA_PORT || "8081";
const authPort = loadEnv([".env", ".env.auth"]).AUTH_PORT || "8082";
const appPort = loadEnv([".env", ".env.app"]).PORT || "3000";

const appEnv = {
  // `.env.seed` supplies seed-only first-admin values for the dev fallback.
  // Production splits them: the app loads only `.env.app`, the seed job loads
  // both files.
  ...loadEnv([".env", ".env.app", ".env.seed"], {
    MEDIA_API_TOKEN: "dev-media-token",
    AUTH_API_TOKEN: "dev-auth-token",
    // Dev-only fallback for the first-admin password. `.env.seed` or the shell
    // overrides it; an existing data/auth DB keeps its stored password.
    ADMIN_PASSWORD: "admin-password",
  }),
  // Deployment files may point at the Docker hostnames; local dev always talks
  // to loopback (or the overridden ports). Only the shell can override these
  // URLs; values in .env/.env.app are intentionally ignored here.
  MEDIA_SERVICE_URL: process.env.MEDIA_SERVICE_URL || `http://127.0.0.1:${mediaPort}`,
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || `http://127.0.0.1:${authPort}`,
};

const mediaRoot = path.resolve("data", "media");
const mediaEnv = {
  ...loadEnv([".env", ".env.media"], {
    MEDIA_API_TOKEN: "dev-media-token",
    // Dev-only: the full E2E suite runs in parallel against one media
    // service, so its server-side reads exceed the production-shaped
    // per-IP internal API limit. Real deployments seed this from
    // .env.media instead.
    MEDIA_RATE_LIMIT_API: "1000",
  }),
  // Deployment files use container paths and Compose hostnames; local dev
  // always reaches auth over loopback. Only the shell can override this URL.
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || `http://127.0.0.1:${authPort}`,
  // The Go service runs with the module as cwd, and deployment files use
  // container paths; pin the local roots to this project's media/.
  MEDIA_DATA_DIR: process.env.MEDIA_DATA_DIR || mediaRoot,
  MEDIA_DB_PATH: process.env.MEDIA_DB_PATH || path.join(mediaRoot, "db", "media.db"),
  MEDIA_TUS_DIR: process.env.MEDIA_TUS_DIR || path.join(mediaRoot, "tmp", "tus"),
};

const authRoot = path.resolve("data", "auth");
const authEnv = {
  ...loadEnv([".env", ".env.auth"], {
    AUTH_API_TOKEN: "dev-auth-token",
    // Dev-only: parallel E2E suites exceed production-shaped login limits
    // from loopback. Real deployments seed these from .env.auth instead.
    // Seeded once: an existing data/auth DB keeps its stored values until
    // the database is wiped and recreated.
    AUTH_LOGIN_RATE_LIMIT_PER_IP: "1000",
    AUTH_LOGIN_RATE_LIMIT_PER_IDENTIFIER: "1000",
    // Dev-only: parallel E2E mints media capabilities from the same client.
    // Seeded once; an existing data/auth DB keeps its stored value until it is
    // wiped and recreated.
    AUTH_CAPABILITY_MINT_RATE_LIMIT_PER_CLIENT: "6000",
  }),
  AUTH_DATA_DIR: process.env.AUTH_DATA_DIR || authRoot,
  AUTH_DB_PATH: process.env.AUTH_DB_PATH || path.join(authRoot, "db", "auth.db"),
};

const children = new Set();
let stopping = false;
let stopExitCode = 0;
let exiting = false;

function finish(exitCode) {
  if (exiting) return;
  exiting = true;
  process.exit(exitCode);
}

function killChildren(signal) {
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try {
      child.kill(signal);
    } catch {
      // The process already exited.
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

/** Stop any started children and exit without continuing startup. */
function fatal(message, exitCode = 1) {
  console.error(`[dev] ${message}`);
  killChildren("SIGTERM");
  finish(exitCode);
}

function start(command, args, env, cwd) {
  const child = spawn(command, args, { env, cwd, stdio: "inherit" });
  children.add(child);
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (stopping) {
      if (children.size === 0) finish(stopExitCode);
      return;
    }
    console.error(`[dev] child exited unexpectedly (${code ?? signal}): ${command}`);
    stopAll("SIGTERM", code && code !== 0 ? code : 1);
  });
  return child;
}

// `go run` leaves a compiled binary behind when its wrapper is killed. Build
// once into an ignored cache and run the binary directly so the child we track
// is the process that owns the port. The Go build cache keeps restarts fast.
function startGoService(label, dir, env, binaryName) {
  if (!fs.existsSync(path.join(dir, "go.mod"))) {
    console.warn(`[dev] ${dir}/go.mod missing; skipping ${label}`);
    return;
  }
  const cacheDir = process.env.DEV_BIN_DIR
    ? path.resolve(process.env.DEV_BIN_DIR)
    : path.resolve(".cache", "dev");
  fs.mkdirSync(cacheDir, { recursive: true });
  const binary = path.join(cacheDir, binaryName);
  if (process.env.E2E_SKIP_GO_BUILD === "1") {
    if (!fs.existsSync(binary)) {
      fatal(`${label} binary is missing at ${binary}; run npm run test:e2e`);
      return;
    }
    console.log(`[dev] using prebuilt ${label} at ${binary}`);
  } else {
    console.log(`[dev] building ${label}...`);
    const build = spawnSync("go", ["build", "-o", binary, "./cmd/server"], {
      cwd: dir,
      env,
      stdio: "inherit",
    });
    if (build.error) {
      fatal(`${label} build failed: ${build.error.message}`);
      return;
    }
    if (build.status !== 0) {
      fatal(`${label} build failed (exit ${build.status ?? "unknown"})`, build.status ?? 1);
      return;
    }
  }
  return start(binary, [], env, dir);
}

const portChecks = [];
if (mode === "all" || mode === "app") portChecks.push({ label: "app", port: appPort, envName: "PORT" });
if (mode === "all" || mode === "media") portChecks.push({ label: "media", port: mediaPort, envName: "MEDIA_PORT" });
if (mode === "all" || mode === "auth") portChecks.push({ label: "auth", port: authPort, envName: "AUTH_PORT" });
await assertPortsFree(portChecks);

async function waitForHealth(url, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        console.log(`[dev] ${label} is healthy`);
        return;
      }
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label} health check failed at ${url}: ${last}`);
}

function runE2ESeed() {
  console.log("[dev] running the E2E seed...");
  const seeded = spawnSync(process.execPath, [path.join("dist", "scripts", "seed.js")], {
    env: appEnv,
    stdio: "inherit",
  });
  if (seeded.error) {
    console.error(`[dev] seed failed: ${seeded.error.message}`);
    return false;
  }
  if (seeded.status !== 0) {
    console.error(`[dev] seed failed (exit ${seeded.status ?? "unknown"})`);
    return false;
  }
  return true;
}

const e2e = process.env.E2E === "1";

if (e2e) {
  // The disposable stack is loopback-only. Pin the Go services' bind hosts
  // here because their own defaults are 0.0.0.0 and an operator env file may
  // otherwise widen the E2E listener.
  authEnv.AUTH_HOST = "127.0.0.1";
  mediaEnv.MEDIA_HOST = "127.0.0.1";
  if (mode === "all" || mode === "media") {
    startGoService("media server", path.join("web-deploy-env", "media-server"), mediaEnv, "media-server");
  }
  if (mode === "all" || mode === "auth") {
    startGoService("auth server", path.join("web-deploy-env", "auth-server"), authEnv, "auth-server");
  }
  let ready = true;
  try {
    if (mode === "all" || mode === "auth") {
      await waitForHealth(`http://127.0.0.1:${authPort}/healthz`, "auth server");
    }
    if (mode === "all" || mode === "media") {
      await waitForHealth(`http://127.0.0.1:${mediaPort}/healthz`, "media server");
    }
  } catch (error) {
    console.error(`[dev] ${error instanceof Error ? error.message : String(error)}`);
    ready = false;
    stopAll("SIGTERM", 1);
  }
  if (ready && mode === "all" && !runE2ESeed()) {
    ready = false;
    stopAll("SIGTERM", 1);
  }
  if (ready && (mode === "all" || mode === "app")) {
    start(
      process.execPath,
      [path.join("node_modules", "next", "dist", "bin", "next"), "dev", "-H", "127.0.0.1"],
      appEnv,
    );
  }
} else {
  if (mode === "all" || mode === "app") {
    start(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "dev"], appEnv);
  }

  if (mode === "all" || mode === "media") {
    startGoService("media server", path.join("web-deploy-env", "media-server"), mediaEnv, "media-server");
  }

  if (mode === "all" || mode === "auth") {
    startGoService("auth server", path.join("web-deploy-env", "auth-server"), authEnv, "auth-server");
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stopAll(signal, 0));
}

// Last-resort cleanup for normal exits that bypass the signal handlers.
process.on("exit", () => {
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try {
      child.kill("SIGTERM");
    } catch {
      // The process already exited.
    }
  }
});
