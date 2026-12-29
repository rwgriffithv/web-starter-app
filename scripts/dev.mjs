// Local development runner for the Vue/Vite SPA and Go app server.
// Loads .env + .env.app for runtime processes and keeps .env.seed isolated to
// the one-shot seed child (production uses /app/seed the same way).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "./env.mjs";
import { assertPortsFree } from "./ports.mjs";

const mode = process.argv[2] ?? "all";
if (!["all", "app", "media", "auth", "message"].includes(mode)) {
  console.error(`[dev] unknown mode '${mode}' (use app, media, auth, message, or all)`);
  process.exit(1);
}
if (process.argv.length > 3) {
  console.error(
    `[dev] unexpected argument '${process.argv[3]}' (use app, media, auth, message, or all)`,
  );
  process.exit(1);
}

const e2e = process.env.E2E === "1";
const baseEnv = loadEnv([".env"]);
const mediaPort = process.env.MEDIA_PORT || loadEnv([".env", ".env.media"]).MEDIA_PORT || "8081";
const authPort = process.env.AUTH_PORT || loadEnv([".env", ".env.auth"]).AUTH_PORT || "8082";
const messagePort =
  process.env.MESSAGE_PORT || loadEnv([".env", ".env.message"]).MESSAGE_PORT || "8084";
const vitePort = process.env.APP_VITE_PORT || loadEnv([".env", ".env.app"]).APP_VITE_PORT || "3000";
const serverPort =
  process.env.APP_SERVER_PORT || loadEnv([".env", ".env.app"]).APP_SERVER_PORT || "3001";
const messageToken =
  process.env.MESSAGE_API_TOKEN?.trim() || baseEnv.MESSAGE_API_TOKEN?.trim() || "dev-message-token";
const messageCursorKey =
  process.env.MESSAGE_CURSOR_KEY?.trim() ||
  loadEnv([".env.message"], {}, {}).MESSAGE_CURSOR_KEY?.trim() ||
  "dev-message-cursor-key-32-bytes-minimum";
const messageContentKey =
  process.env.MESSAGE_CONTENT_KEY?.trim() || baseEnv.MESSAGE_CONTENT_KEY?.trim() || "";

const appRuntimeEnv = {
  ...loadEnv([".env", ".env.app"], {
    MEDIA_API_TOKEN: "dev-media-token",
    AUTH_API_TOKEN: "dev-auth-token",
  }),
  MEDIA_SERVICE_URL: process.env.MEDIA_SERVICE_URL || `http://127.0.0.1:${mediaPort}`,
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || `http://127.0.0.1:${authPort}`,
  MESSAGE_SERVICE_URL: process.env.MESSAGE_SERVICE_URL || `http://127.0.0.1:${messagePort}`,
  PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN?.trim() || `http://localhost:${vitePort}`,
  MESSAGE_API_TOKEN: messageToken,
  APP_SERVER_PORT: serverPort,
  APP_VITE_PORT: vitePort,
};
if (messageContentKey) {
  appRuntimeEnv.MESSAGE_CONTENT_KEY = messageContentKey;
} else {
  delete appRuntimeEnv.MESSAGE_CONTENT_KEY;
}
delete appRuntimeEnv.MESSAGE_CURSOR_KEY;

// Seed child gets .env.app + .env.seed plus dev fallbacks; serve never sees it.
const seedEnv = {
  ...appRuntimeEnv,
  ...loadEnv([".env", ".env.seed"], {
    ADMIN_PASSWORD: "admin-password",
  }),
  MEDIA_API_TOKEN: appRuntimeEnv.MEDIA_API_TOKEN,
  AUTH_API_TOKEN: appRuntimeEnv.AUTH_API_TOKEN,
  APP_SERVER_PORT: serverPort,
};
delete seedEnv.MESSAGE_CONTENT_KEY;
delete seedEnv.MESSAGE_CURSOR_KEY;

const mediaRoot = path.resolve("data", "media");
const mediaEnv = {
  ...loadEnv([".env", ".env.media"], {
    MEDIA_API_TOKEN: "dev-media-token",
    MEDIA_RATE_LIMIT_API: "1000",
  }),
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || `http://127.0.0.1:${authPort}`,
  MEDIA_DATA_DIR: process.env.MEDIA_DATA_DIR || mediaRoot,
  MEDIA_DB_PATH: process.env.MEDIA_DB_PATH || path.join(mediaRoot, "db", "media.db"),
  MEDIA_TUS_DIR: process.env.MEDIA_TUS_DIR || path.join(mediaRoot, "tmp", "tus"),
};
delete mediaEnv.MESSAGE_CURSOR_KEY;
delete mediaEnv.MESSAGE_CONTENT_KEY;

const authRoot = path.resolve("data", "auth");
const authEnv = {
  ...loadEnv([".env", ".env.auth"], {
    AUTH_API_TOKEN: "dev-auth-token",
    AUTH_LOGIN_RATE_LIMIT_PER_IP: "1000",
    AUTH_LOGIN_RATE_LIMIT_PER_IDENTIFIER: "1000",
    AUTH_CAPABILITY_MINT_RATE_LIMIT_PER_CLIENT: "6000",
  }),
  AUTH_DATA_DIR: process.env.AUTH_DATA_DIR || authRoot,
  AUTH_DB_PATH: process.env.AUTH_DB_PATH || path.join(authRoot, "db", "auth.db"),
};
if (process.env.AUTH_KEY_DIR) authEnv.AUTH_KEY_DIR = process.env.AUTH_KEY_DIR;
delete authEnv.MESSAGE_CURSOR_KEY;
delete authEnv.MESSAGE_CONTENT_KEY;

const messageRoot = path.resolve("data", "message");
const messageEnv = {
  ...loadEnv([".env", ".env.message"], {
    MESSAGE_API_TOKEN: messageToken,
    MESSAGE_CURSOR_KEY: messageCursorKey,
  }),
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || `http://127.0.0.1:${authPort}`,
  MESSAGE_API_TOKEN: messageToken,
  MESSAGE_CURSOR_KEY: messageCursorKey,
  MESSAGE_DATA_DIR: process.env.MESSAGE_DATA_DIR || messageRoot,
  MESSAGE_DB_PATH: process.env.MESSAGE_DB_PATH || path.join(messageRoot, "db", "message.db"),
};
messageEnv.PUBLIC_ORIGIN = appRuntimeEnv.PUBLIC_ORIGIN;
delete messageEnv.MESSAGE_CONTENT_KEY;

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

function fatal(message, exitCode = 1) {
  console.error(`[dev] ${message}`);
  killChildren("SIGTERM");
  finish(exitCode);
}

function start(command, args, env, cwd = process.cwd()) {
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

function buildGoBinary(label, dir, buildTarget, binaryName) {
  if (!fs.existsSync(path.join(dir, "go.mod"))) {
    if (process.env.E2E_SKIP_GO_BUILD === "1") {
      fatal(`${label} source is missing at ${dir}/go.mod; run npm run test:e2e`);
      return null;
    }
    console.warn(`[dev] ${dir}/go.mod missing; skipping ${label}`);
    return null;
  }
  const cacheDir = process.env.DEV_BIN_DIR
    ? path.resolve(process.env.DEV_BIN_DIR)
    : path.resolve(".cache", "dev");
  fs.mkdirSync(cacheDir, { recursive: true });
  const binary = path.join(cacheDir, binaryName);
  if (process.env.E2E_SKIP_GO_BUILD === "1") {
    if (!fs.existsSync(binary)) {
      fatal(`${label} binary is missing at ${binary}; run npm run test:e2e`);
      return null;
    }
    console.log(`[dev] using prebuilt ${label} at ${binary}`);
    return binary;
  }
  console.log(`[dev] building ${label}...`);
  const build = spawnSync("go", ["build", "-o", binary, buildTarget], {
    cwd: dir,
    env: { ...process.env, GOWORK: "off", GOFLAGS: "" },
    stdio: "inherit",
  });
  if (build.error) {
    fatal(`${label} build failed: ${build.error.message}`);
    return null;
  }
  if (build.status !== 0) {
    fatal(`${label} build failed (exit ${build.status ?? "unknown"})`, build.status ?? 1);
    return null;
  }
  return binary;
}

function startGoService(label, dir, env, binaryName) {
  const binary = buildGoBinary(label, dir, "./cmd/server", binaryName);
  if (!binary) return null;
  return start(binary, [], env, dir);
}

function startAppServer(env) {
  const binary = buildGoBinary("app server", path.join("server"), "./cmd/app-server", "app-server");
  if (!binary) return null;
  return start(binary, ["serve"], env, process.cwd());
}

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

function runSeed({ strict }) {
  const binary = path.join(
    process.env.DEV_BIN_DIR ? path.resolve(process.env.DEV_BIN_DIR) : path.resolve(".cache", "dev"),
    "app-server",
  );
  if (!fs.existsSync(binary)) {
    const message = `app-server binary not found at ${binary}; cannot seed`;
    if (strict) throw new Error(message);
    console.warn(`[dev] ${message}; continuing`);
    return false;
  }
  const args = strict ? [binary, "seed"] : [binary, "seed", "--best-effort"];
  console.log(`[dev] running ${strict ? "strict" : "best-effort"} seed...`);
  const result = spawnSync(args[0], args.slice(1), {
    cwd: process.cwd(),
    env: seedEnv,
    stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? `exit ${result.status ?? "unknown"}`;
    if (strict) throw new Error(`seed failed (${detail})`);
    console.warn(`[dev] best-effort seed reported issues (${detail}); continuing`);
    return false;
  }
  return true;
}

const portChecks = [];
if (mode === "all" || mode === "app") {
  portChecks.push({ label: "app server", port: serverPort, envName: "APP_SERVER_PORT" });
  portChecks.push({ label: "vite", port: vitePort, envName: "APP_VITE_PORT" });
}
if (mode === "all" || mode === "media")
  portChecks.push({ label: "media", port: mediaPort, envName: "MEDIA_PORT" });
if (mode === "all" || mode === "auth")
  portChecks.push({ label: "auth", port: authPort, envName: "AUTH_PORT" });
if (mode === "all" || mode === "message") {
  portChecks.push({ label: "message", port: messagePort, envName: "MESSAGE_PORT" });
}
await assertPortsFree(portChecks);

if (e2e) {
  authEnv.AUTH_HOST = "127.0.0.1";
  mediaEnv.MEDIA_HOST = "127.0.0.1";
  messageEnv.MESSAGE_HOST = "127.0.0.1";
  delete messageEnv.MESSAGE_SMTP_USERNAME;
  delete messageEnv.MESSAGE_SMTP_PASSWORD;
}

const appPortUrl = `http://127.0.0.1:${serverPort}`;
const viteUrl = `http://127.0.0.1:${vitePort}`;
const startVite = () => {
  const viteBin = path.join("node_modules", "vite", "bin", "vite.js");
  if (!fs.existsSync(viteBin)) fatal(`Vite CLI not found at ${viteBin}; run npm ci`);
  const viteEnv = {
    ...appRuntimeEnv,
    ...(process.env.E2E === "1"
      ? { E2E: "1", VITE_CACHE_DIR: path.resolve(".cache/e2e/vite") }
      : {}),
  };
  return start(
    process.execPath,
    [viteBin, "--host", "127.0.0.1", "--port", vitePort, "--strictPort"],
    viteEnv,
    process.cwd(),
  );
};

if (mode === "media") {
  startGoService(
    "media server",
    path.join("web-deploy-env", "media-server"),
    mediaEnv,
    "media-server",
  );
} else if (mode === "auth") {
  startGoService("auth server", path.join("web-deploy-env", "auth-server"), authEnv, "auth-server");
} else if (mode === "message") {
  startGoService(
    "message server",
    path.join("web-deploy-env", "message-server"),
    messageEnv,
    "message-server",
  );
} else {
  const needsBackends = mode === "all";
  const healthWaits = [];
  if (needsBackends) {
    if (
      startGoService(
        "media server",
        path.join("web-deploy-env", "media-server"),
        mediaEnv,
        "media-server",
      )
    ) {
      healthWaits.push({ url: `http://127.0.0.1:${mediaPort}/healthz`, label: "media server" });
    }
    if (
      startGoService(
        "auth server",
        path.join("web-deploy-env", "auth-server"),
        authEnv,
        "auth-server",
      )
    ) {
      healthWaits.push({ url: `http://127.0.0.1:${authPort}/healthz`, label: "auth server" });
    }
    if (
      startGoService(
        "message server",
        path.join("web-deploy-env", "message-server"),
        messageEnv,
        "message-server",
      )
    ) {
      healthWaits.push({ url: `http://127.0.0.1:${messagePort}/healthz`, label: "message server" });
    }
  }
  try {
    for (const wait of healthWaits) {
      await waitForHealth(wait.url, wait.label, 120_000);
    }
  } catch (error) {
    fatal(error instanceof Error ? error.message : String(error));
  }
  if (!startAppServer(appRuntimeEnv)) {
    stopAll("SIGTERM", 1);
  } else {
    try {
      await waitForHealth(`${appPortUrl}/api/health`, "app server", 60_000);
    } catch (error) {
      fatal(error instanceof Error ? error.message : String(error));
    }
    if (mode === "all") {
      try {
        runSeed({ strict: e2e });
      } catch (error) {
        fatal(error instanceof Error ? error.message : String(error));
      }
    } else {
      console.warn(
        "[dev] dev:app mode skips the seed job; run npm run seed or full npm run dev when services are available",
      );
    }
    startVite();
    if (e2e) {
      try {
        await waitForHealth(`${viteUrl}/api/health`, "vite dev server", 60_000);
      } catch (error) {
        fatal(error instanceof Error ? error.message : String(error));
      }
    }
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stopAll(signal, 0));
}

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
