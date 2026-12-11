// Development wrapper: loads .env + .env.app for Next.js, .env + .env.media
// for the media server, and .env + .env.auth for the auth server, then runs
// everything (or one piece with `app` / `media` / `auth`).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { loadEnv } from "./env.mjs";

const mode = process.argv[2] ?? "all";
if (!["all", "app", "media", "auth"].includes(mode)) {
  console.error(`[dev] unknown mode '${mode}' (use app, media, auth, or all)`);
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

function stopAll(signal = "SIGTERM") {
  for (const child of children) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try {
      child.kill(signal);
    } catch {
      // The process already exited.
    }
  }
  const timer = setTimeout(() => {
    for (const child of children) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
      try {
        child.kill("SIGKILL");
      } catch {
        // The process already exited.
      }
    }
    process.exit(0);
  }, 3000);
  timer.unref();
}

function start(command, args, env, cwd) {
  const child = spawn(command, args, { env, cwd, stdio: "inherit" });
  children.add(child);
  child.on("exit", (code) => {
    children.delete(child);
    stopAll("SIGTERM");
    process.exit(code ?? 0);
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
  const cacheDir = path.resolve(".cache", "dev");
  fs.mkdirSync(cacheDir, { recursive: true });
  const binary = path.join(cacheDir, binaryName);
  console.log(`[dev] building ${label}...`);
  const build = spawnSync("go", ["build", "-o", binary, "./cmd/server"], {
    cwd: dir,
    env,
    stdio: "inherit",
  });
  if (build.error) {
    console.error(`[dev] ${label} build failed: ${build.error.message}`);
    process.exit(1);
  }
  if (build.status !== 0) {
    console.error(`[dev] ${label} build failed (exit ${build.status ?? "unknown"})`);
    process.exit(build.status ?? 1);
  }
  start(binary, [], env, dir);
}

function connectOnce(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (inUse) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(250, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function portInUse(port) {
  const [ipv4, ipv6] = await Promise.all([
    connectOnce("127.0.0.1", port),
    connectOnce("::1", port),
  ]);
  return ipv4 || ipv6;
}

// Fail before spawning anything so a stale listener produces a clear message
// instead of a raw `bind: address already in use` buried in service output.
async function assertPortsFree(checks) {
  const busy = [];
  for (const check of checks) {
    const port = Number(check.port);
    if (!Number.isInteger(port) || port <= 0) continue;
    if (await portInUse(port)) busy.push(check);
  }
  if (busy.length > 0) {
    for (const { label, port } of busy) {
      const envName = label === "app" ? "PORT" : `${label.toUpperCase()}_PORT`;
      console.error(
        `[dev] ${label} port ${port} is already in use. Stop the process holding it, ` +
          `or set ${envName} to a free port.`,
      );
    }
    process.exit(1);
  }
}

const portChecks = [];
if (mode === "all" || mode === "app") portChecks.push({ label: "app", port: appPort });
if (mode === "all" || mode === "media") portChecks.push({ label: "media", port: mediaPort });
if (mode === "all" || mode === "auth") portChecks.push({ label: "auth", port: authPort });
await assertPortsFree(portChecks);

if (mode === "all" || mode === "app") {
  start(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "dev"], appEnv);
}

if (mode === "all" || mode === "media") {
  startGoService("media server", path.join("web-deploy-env", "media-server"), mediaEnv, "media-server");
}

if (mode === "all" || mode === "auth") {
  startGoService("auth server", path.join("web-deploy-env", "auth-server"), authEnv, "auth-server");
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (children.size === 0) process.exit(0);
    stopAll(signal);
  });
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
