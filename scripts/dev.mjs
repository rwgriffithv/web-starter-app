// Local development runner for the Vue/Vite SPA and Go app server.
// Loads .env + .env.app for runtime processes and keeps .env.seed isolated to
// the one-shot seed child (production uses /app/seed the same way).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LOCAL_DEV_PORTS } from "./dev-defaults.mjs";
import { buildScopedEnv, loadEnv } from "./env.mjs";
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

function firstValue(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

const sharedEnv = loadEnv([".env"], {}, {});
const appFileEnv = loadEnv([".env.app"], {}, {});
const mediaFileEnv = loadEnv([".env.media"], {}, {});
const authFileEnv = loadEnv([".env.auth"], {}, {});
const messageFileEnv = loadEnv([".env.message"], {}, {});

// Local dev/E2E accept explicit PostgreSQL DSNs from the shell or the
// service's own env file. A fresh local PostgreSQL must have the roles and
// databases provisioned by web-deploy-env/docker/initdb or the E2E harness.
const appDatabaseUrl = firstValue(process.env.DATABASE_URL, appFileEnv.DATABASE_URL);
const mediaDatabaseUrl = firstValue(process.env.MEDIA_DATABASE_URL, mediaFileEnv.DATABASE_URL);
const authDatabaseUrl = firstValue(process.env.AUTH_DATABASE_URL, authFileEnv.DATABASE_URL);
const messageDatabaseUrl = firstValue(
  process.env.MESSAGE_DATABASE_URL,
  messageFileEnv.DATABASE_URL,
);

// Local ports are shell-only overrides with dev-runner defaults; production
// values live in .env and never drive the local dev stack.
const vitePort = firstValue(process.env.APP_VITE_PORT, String(LOCAL_DEV_PORTS.vite));
const serverPort = firstValue(process.env.APP_SERVER_PORT, String(LOCAL_DEV_PORTS.appServer));
const mediaPort = firstValue(
  process.env.MEDIA_PORT,
  sharedEnv.MEDIA_PORT,
  mediaFileEnv.MEDIA_PORT,
  String(LOCAL_DEV_PORTS.media),
);
const authPort = firstValue(
  process.env.AUTH_PORT,
  sharedEnv.AUTH_PORT,
  authFileEnv.AUTH_PORT,
  String(LOCAL_DEV_PORTS.auth),
);
const messagePort = firstValue(
  process.env.MESSAGE_PORT,
  sharedEnv.MESSAGE_PORT,
  messageFileEnv.MESSAGE_PORT,
  String(LOCAL_DEV_PORTS.message),
);

const mediaToken = firstValue(
  process.env.MEDIA_API_TOKEN,
  sharedEnv.MEDIA_API_TOKEN,
  "dev-media-token",
);
const authToken = firstValue(
  process.env.AUTH_API_TOKEN,
  sharedEnv.AUTH_API_TOKEN,
  "dev-auth-token",
);
const messageToken = firstValue(
  process.env.MESSAGE_API_TOKEN,
  sharedEnv.MESSAGE_API_TOKEN,
  "dev-message-token",
);
const speechToken = firstValue(process.env.SPEECH_API_TOKEN, sharedEnv.SPEECH_API_TOKEN);
const messageCursorKey = firstValue(
  process.env.MESSAGE_CURSOR_KEY,
  messageFileEnv.MESSAGE_CURSOR_KEY,
  "dev-message-cursor-key-32-bytes-minimum",
);
const messageContentKey = firstValue(
  process.env.MESSAGE_CONTENT_KEY,
  sharedEnv.MESSAGE_CONTENT_KEY,
);
const messageContentPreviousKeys = firstValue(
  process.env.MESSAGE_CONTENT_PREVIOUS_KEYS,
  sharedEnv.MESSAGE_CONTENT_PREVIOUS_KEYS,
);
const messageContentMaxKeys = firstValue(
  process.env.MESSAGE_CONTENT_MAX_KEYS,
  sharedEnv.MESSAGE_CONTENT_MAX_KEYS,
);

const mediaServiceUrl = firstValue(process.env.MEDIA_SERVICE_URL, `http://127.0.0.1:${mediaPort}`);
const authServiceUrl = firstValue(process.env.AUTH_SERVICE_URL, `http://127.0.0.1:${authPort}`);
const messageServiceUrl = firstValue(
  process.env.MESSAGE_SERVICE_URL,
  `http://127.0.0.1:${messagePort}`,
);
const speechServiceUrl = firstValue(process.env.SPEECH_SERVICE_URL);
const publicOrigin = firstValue(process.env.PUBLIC_ORIGIN, `http://localhost:${vitePort}`);

const APP_SHELL_KEYS = [
  "APP_NAME",
  "DATABASE_URL",
  "AUTH_CLIENT_ID",
  "AUTH_CLIENT_AUDIENCES",
  "MEDIA_REF_NAMESPACE",
  "MEDIA_UPLOAD_CAPABILITIES_PER_USER",
  "MEDIA_UPLOAD_WINDOW_MS",
  "MEDIA_UPLOAD_MAX_PARALLEL",
  "APP_HTTP_READ_HEADER_TIMEOUT",
  "APP_HTTP_READ_TIMEOUT",
  "APP_HTTP_WRITE_TIMEOUT",
  "APP_HTTP_IDLE_TIMEOUT",
  "MEDIA_UPLOAD_TIMEOUT",
  "LOG_LEVEL",
];
const APP_EXCLUDED_KEYS = [
  "APP_VITE_PORT",
  "MESSAGE_CONTENT_KEY",
  "MESSAGE_CONTENT_PREVIOUS_KEYS",
  "MESSAGE_CONTENT_MAX_KEYS",
  "MESSAGE_CURSOR_KEY",
  "ADMIN_USERNAME",
  "ADMIN_PASSWORD",
  "ADMIN_NAME",
  "MEDIA_CAPABILITY_SESSION_MINTERS",
  "MEDIA_CAPABILITY_SERVICE_MINTERS",
  "AUTH_VERIFIER_CLIENT_SECRET",
  "SPEECH_INTERRUPT_PROFILE",
  "DOMAIN",
  "TUNNEL_TOKEN",
  "DEPLOYMENT_NAME",
];
const baseAppEnv = buildScopedEnv({
  files: [".env.app"],
  shellKeys: [...APP_SHELL_KEYS, "SPEECH_SERVICE_URL"],
  explicit: {
    DATABASE_URL: appDatabaseUrl,
    MEDIA_SERVICE_URL: mediaServiceUrl,
    AUTH_SERVICE_URL: authServiceUrl,
    MESSAGE_SERVICE_URL: messageServiceUrl,
    PUBLIC_ORIGIN: publicOrigin,
    MEDIA_API_TOKEN: mediaToken,
    AUTH_API_TOKEN: authToken,
    MESSAGE_API_TOKEN: messageToken,
    APP_SERVER_PORT: serverPort,
    ...(speechToken ? { SPEECH_API_TOKEN: speechToken } : {}),
    ...(speechServiceUrl ? { SPEECH_SERVICE_URL: speechServiceUrl } : {}),
  },
  exclude: APP_EXCLUDED_KEYS,
});
const appRuntimeEnv = { ...baseAppEnv };
if (messageContentKey) appRuntimeEnv.MESSAGE_CONTENT_KEY = messageContentKey;
if (messageContentPreviousKeys) {
  appRuntimeEnv.MESSAGE_CONTENT_PREVIOUS_KEYS = messageContentPreviousKeys;
}
if (messageContentMaxKeys) appRuntimeEnv.MESSAGE_CONTENT_MAX_KEYS = messageContentMaxKeys;

// Seed child gets the curated app env plus .env.seed and seed-only shell
// overrides; the long-running app/Vite children never see seed credentials.
const seedEnv = {
  ...baseAppEnv,
  ...buildScopedEnv({
    files: [".env.seed"],
    defaults: { ADMIN_PASSWORD: "admin-password" },
    shellKeys: [
      "ADMIN_USERNAME",
      "ADMIN_PASSWORD",
      "ADMIN_NAME",
      "MEDIA_CAPABILITY_SESSION_MINTERS",
      "MEDIA_CAPABILITY_SERVICE_MINTERS",
      "AUTH_VERIFIER_CLIENT_SECRET",
      "SPEECH_INTERRUPT_PROFILE",
    ],
  }),
  MEDIA_SERVICE_URL: mediaServiceUrl,
  AUTH_SERVICE_URL: authServiceUrl,
  MESSAGE_SERVICE_URL: messageServiceUrl,
  MEDIA_API_TOKEN: mediaToken,
  AUTH_API_TOKEN: authToken,
  MESSAGE_API_TOKEN: messageToken,
  APP_SERVER_PORT: serverPort,
};
if (speechServiceUrl) seedEnv.SPEECH_SERVICE_URL = speechServiceUrl;
else delete seedEnv.SPEECH_SERVICE_URL;
if (speechToken) seedEnv.SPEECH_API_TOKEN = speechToken;
else delete seedEnv.SPEECH_API_TOKEN;
delete seedEnv.MESSAGE_CONTENT_KEY;
delete seedEnv.MESSAGE_CONTENT_PREVIOUS_KEYS;
delete seedEnv.MESSAGE_CONTENT_MAX_KEYS;
delete seedEnv.MESSAGE_CURSOR_KEY;

const mediaRoot = path.resolve("data", "media");
const mediaShellExcluded = [
  "MEDIA_REF_NAMESPACE",
  "MEDIA_UPLOAD_CAPABILITIES_PER_USER",
  "MEDIA_UPLOAD_WINDOW_MS",
  "MEDIA_UPLOAD_MAX_PARALLEL",
  "MEDIA_E2E_ADMIN_USERNAME",
  "MEDIA_E2E_ADMIN_PASSWORD",
  "MESSAGE_CONTENT_KEY",
  "MESSAGE_CONTENT_PREVIOUS_KEYS",
  "MESSAGE_CONTENT_MAX_KEYS",
  "MESSAGE_CURSOR_KEY",
  "MESSAGE_API_TOKEN",
  "AUTH_API_TOKEN",
  "SPEECH_API_TOKEN",
  "ADMIN_USERNAME",
  "ADMIN_PASSWORD",
  "TUNNEL_TOKEN",
];
const mediaEnv = buildScopedEnv({
  files: [".env.media"],
  defaults: {
    MEDIA_RATE_LIMIT_API: "1000",
  },
  shellKeys: ["AUTH_SERVICE_URL", "AUTH_JWKS_URL", "AUTH_VERIFIER_CLIENT_SECRET", "LOG_LEVEL"],
  shellPrefixes: ["MEDIA_"],
  explicit: {
    MEDIA_API_TOKEN: mediaToken,
    AUTH_SERVICE_URL: authServiceUrl,
    DATABASE_URL: mediaDatabaseUrl,
    MEDIA_DATA_DIR: firstValue(process.env.MEDIA_DATA_DIR, path.join(mediaRoot, "data")),
    MEDIA_TMP_DIR: firstValue(process.env.MEDIA_TMP_DIR, path.join(mediaRoot, "tmp")),
    MEDIA_TUS_DIR: firstValue(
      process.env.MEDIA_TUS_DIR,
      path.join(firstValue(process.env.MEDIA_TMP_DIR, path.join(mediaRoot, "tmp")), "tus"),
    ),
    MEDIA_PORT: mediaPort,
    ...(firstValue(process.env.AUTH_JWKS_URL)
      ? { AUTH_JWKS_URL: firstValue(process.env.AUTH_JWKS_URL) }
      : {}),
    ...(firstValue(process.env.AUTH_VERIFIER_CLIENT_SECRET)
      ? { AUTH_VERIFIER_CLIENT_SECRET: firstValue(process.env.AUTH_VERIFIER_CLIENT_SECRET) }
      : {}),
  },
  exclude: mediaShellExcluded,
});

const authKeyDir = path.resolve(
  firstValue(
    process.env.AUTH_KEY_DIR,
    process.env.HOST_AUTH_KEY_DIR,
    path.join("data", "auth-keys"),
  ),
);
const authEnv = buildScopedEnv({
  files: [".env.auth"],
  defaults: {
    AUTH_LOGIN_RATE_LIMIT_PER_IP: "1000",
    AUTH_LOGIN_RATE_LIMIT_PER_IDENTIFIER: "1000",
    AUTH_CAPABILITY_MINT_RATE_LIMIT_PER_CLIENT: "6000",
  },
  shellKeys: ["AUTH_API_TOKEN", "LOG_LEVEL"],
  shellPrefixes: ["AUTH_"],
  explicit: {
    AUTH_API_TOKEN: authToken,
    AUTH_KEY_DIR: authKeyDir,
    DATABASE_URL: authDatabaseUrl,
    AUTH_PORT: authPort,
  },
  exclude: [
    "AUTH_SERVICE_URL",
    "AUTH_JWKS_URL",
    "AUTH_VERIFIER_CLIENT_SECRET",
    "AUTH_CLIENT_ID",
    "AUTH_CLIENT_AUDIENCES",
    "MESSAGE_CONTENT_KEY",
    "MESSAGE_CONTENT_PREVIOUS_KEYS",
    "MESSAGE_CONTENT_MAX_KEYS",
    "MESSAGE_CURSOR_KEY",
    "MESSAGE_API_TOKEN",
    "MEDIA_API_TOKEN",
    "SPEECH_API_TOKEN",
    "ADMIN_USERNAME",
    "ADMIN_PASSWORD",
    "TUNNEL_TOKEN",
  ],
});

const messageEnv = buildScopedEnv({
  files: [".env.message"],
  defaults: {
    MESSAGE_API_TOKEN: messageToken,
    MESSAGE_CURSOR_KEY: messageCursorKey,
  },
  shellKeys: ["AUTH_SERVICE_URL", "AUTH_JWKS_URL", "LOG_LEVEL"],
  shellPrefixes: ["MESSAGE_"],
  explicit: {
    AUTH_SERVICE_URL: authServiceUrl,
    MESSAGE_API_TOKEN: messageToken,
    MESSAGE_CURSOR_KEY: messageCursorKey,
    DATABASE_URL: messageDatabaseUrl,
    MESSAGE_PORT: messagePort,
    PUBLIC_ORIGIN: publicOrigin,
    ...(firstValue(process.env.AUTH_JWKS_URL)
      ? { AUTH_JWKS_URL: firstValue(process.env.AUTH_JWKS_URL) }
      : {}),
  },
  exclude: [
    "MESSAGE_CONTENT_KEY",
    "MESSAGE_CONTENT_PREVIOUS_KEYS",
    "MESSAGE_CONTENT_MAX_KEYS",
    "MESSAGE_SERVICE_URL",
    "MEDIA_API_TOKEN",
    "AUTH_API_TOKEN",
    "SPEECH_API_TOKEN",
    "ADMIN_USERNAME",
    "ADMIN_PASSWORD",
    "TUNNEL_TOKEN",
  ],
});

const viteEnv = buildScopedEnv({
  explicit: {
    APP_VITE_PORT: vitePort,
    APP_SERVER_PORT: serverPort,
    MEDIA_SERVICE_URL: mediaServiceUrl,
    ...(e2e ? { E2E: "1", VITE_CACHE_DIR: path.resolve(".cache/e2e/vite") } : {}),
    ...(!e2e && firstValue(process.env.VITE_CACHE_DIR)
      ? { VITE_CACHE_DIR: firstValue(process.env.VITE_CACHE_DIR) }
      : {}),
  },
});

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

function requireDatabaseUrl(label, env) {
  if (!firstValue(env.DATABASE_URL)) {
    fatal(
      `${label} requires a PostgreSQL DATABASE_URL; set DATABASE_URL (or the service's *_DATABASE_URL) for local development`,
    );
  }
}

function ensureDevAuthKeys(binary, env) {
  const operationId = "local-dev-provision";
  const kind = "provision";
  const keyDir = env.AUTH_KEY_DIR;
  const markerPath = path.join(keyDir, "pending-operation.json");
  const hasKeys = fs.existsSync(path.join(keyDir, "keys.json"));
  if (fs.existsSync(markerPath)) {
    let marker;
    try {
      marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      fatal(`auth key pending-operation marker is unreadable (${markerPath}): ${detail}`);
    }
    if (marker?.operationId !== operationId || marker?.kind !== kind) {
      fatal(
        `auth key directory has an unfinished ${marker?.kind ?? "unknown"} operation; resolve pending-operation.json before starting dev`,
      );
    }
    console.log("[dev] resuming interrupted local auth key provisioning...");
  } else if (hasKeys) {
    return;
  }
  for (const command of ["provision", "finalize"]) {
    const result = spawnSync(
      binary,
      ["keys", command, "--operation-id", operationId, "--kind", kind],
      { env, stdio: "inherit", cwd: path.join("web-deploy-env", "services", "auth-server") },
    );
    if (result.error) fatal(`auth key ${command} failed: ${result.error.message}`);
    if (result.status !== 0) {
      fatal(`auth key ${command} failed (exit ${result.status ?? "unknown"})`);
    }
  }
}

function startGoService(label, dir, env, binaryName) {
  requireDatabaseUrl(label, env);
  const binary = buildGoBinary(label, dir, "./cmd/server", binaryName);
  if (!binary) return null;
  if (label === "auth server") ensureDevAuthKeys(binary, env);
  return start(binary, [], env, dir);
}

function startAppServer(env) {
  requireDatabaseUrl("app server", env);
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
  return start(
    process.execPath,
    [
      viteBin,
      "--config",
      path.join("client", "vite.config.ts"),
      "--host",
      "127.0.0.1",
      "--port",
      vitePort,
      "--strictPort",
    ],
    viteEnv,
    process.cwd(),
  );
};

if (mode === "media") {
  startGoService(
    "media server",
    path.join("web-deploy-env", "services", "media-server"),
    mediaEnv,
    "media-server",
  );
} else if (mode === "auth") {
  startGoService(
    "auth server",
    path.join("web-deploy-env", "services", "auth-server"),
    authEnv,
    "auth-server",
  );
} else if (mode === "message") {
  startGoService(
    "message server",
    path.join("web-deploy-env", "services", "message-server"),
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
        path.join("web-deploy-env", "services", "media-server"),
        mediaEnv,
        "media-server",
      )
    ) {
      healthWaits.push({ url: `http://127.0.0.1:${mediaPort}/healthz`, label: "media server" });
    }
    if (
      startGoService(
        "auth server",
        path.join("web-deploy-env", "services", "auth-server"),
        authEnv,
        "auth-server",
      )
    ) {
      healthWaits.push({ url: `http://127.0.0.1:${authPort}/healthz`, label: "auth server" });
    }
    if (
      startGoService(
        "message server",
        path.join("web-deploy-env", "services", "message-server"),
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
