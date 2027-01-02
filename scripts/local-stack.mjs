// Shared local stack lifecycle runner for the persistent `dev` profile and the
// disposable `e2e` profile. It owns scoped child-env construction, port and
// local-PostgreSQL wiring, Go binary builds, service/fixture process startup,
// health waits, one-shot seed invocation, and signal-safe teardown. The thin
// profile entrypoints are scripts/dev.mjs and scripts/e2e-dev.mjs.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LOCAL_DEV_PORTS } from "./dev-defaults.mjs";
import { buildScopedEnv, loadEnv } from "./env.mjs";
import { prepareLocalPostgres } from "./local-postgres.mjs";
import { ensureChromium } from "./playwright-browsers.mjs";
import { assertPortsFree } from "./ports.mjs";

// Single definition of the Go binaries shared by the disposable E2E
// preparation in scripts/run-e2e.mjs and the local stack runner.
export const LOCAL_GO_SERVICES = Object.freeze({
  app: Object.freeze({
    label: "app server",
    dir: "server",
    target: "./cmd/app-server",
    binary: "app-server",
  }),
  auth: Object.freeze({
    label: "auth server",
    dir: "web-deploy-env/services/auth-server",
    target: "./cmd/server",
    binary: "auth-server",
  }),
  media: Object.freeze({
    label: "media server",
    dir: "web-deploy-env/services/media-server",
    target: "./cmd/server",
    binary: "media-server",
  }),
  message: Object.freeze({
    label: "message server",
    dir: "web-deploy-env/services/message-server",
    target: "./cmd/server",
    binary: "message-server",
  }),
});

export const E2E_GO_BUILDS = Object.freeze(
  Object.values(LOCAL_GO_SERVICES).map((service) => ({ ...service })),
);

function firstValue(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function requireEnv(name) {
  const value = firstValue(process.env[name]);
  if (!value) throw new Error(`${name} is not set; run npm run test:e2e`);
  return value;
}

function removeDisposable(target, boundary) {
  const resolved = path.resolve(target);
  const root = path.resolve(boundary);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`refusing to delete ${target}; it is not under ${boundary}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

/**
 * Run one local stack profile until a child exits or the process is signalled.
 *
 * @param {{ profile: "dev" | "e2e", mode?: string }} options
 */
export async function runLocalStack(options) {
  const profile = options.profile;
  if (profile !== "dev" && profile !== "e2e") {
    throw new Error(`unknown local stack profile: ${String(profile)}`);
  }
  const mode = options.mode ?? "all";
  if (profile === "dev") {
    if (!["all", "app", "media", "auth", "message"].includes(mode)) {
      throw new Error(`unknown mode '${mode}' (use app, media, auth, message, or all)`);
    }
  } else if (mode !== "all") {
    throw new Error(`e2e profile only supports mode 'all' (got '${mode}')`);
  }

  const isE2E = profile === "e2e";
  const tag = isE2E ? "e2e" : "dev";
  const root = process.cwd();
  const e2eRoot = path.join(root, ".cache", "e2e");
  const dataRoot = path.join(e2eRoot, "data");
  const viteCacheDirs = {
    dev: path.join(root, "node_modules", ".vite"),
    e2e: path.join(e2eRoot, "vite"),
  };
  const binDir = isE2E
    ? path.join(e2eRoot, "bin")
    : path.resolve(firstValue(process.env.DEV_BIN_DIR, path.join(".cache", "dev")));

  let resolvedPorts;
  if (isE2E) {
    resolvedPorts = {
      vite: process.env.E2E_PORT,
      server: process.env.E2E_SERVER_PORT,
      media: process.env.E2E_MEDIA_PORT,
      auth: process.env.E2E_AUTH_PORT,
      speech: process.env.E2E_SPEECH_PORT,
      message: process.env.E2E_MESSAGE_PORT,
      smtp: process.env.E2E_SMTP_PORT,
      smtpHttp: process.env.E2E_SMTP_HTTP_PORT,
    };
    for (const [label, value] of Object.entries(resolvedPorts)) {
      if (!value || !/^\d+$/.test(value)) {
        throw new Error(
          `${tag} profile requires E2E ports from scripts/run-e2e.mjs (missing ${label}); run npm run test:e2e`,
        );
      }
    }
  } else {
    resolvedPorts = {
      vite: firstValue(process.env.APP_VITE_PORT, String(LOCAL_DEV_PORTS.vite)),
      server: firstValue(process.env.APP_SERVER_PORT, String(LOCAL_DEV_PORTS.appServer)),
      media: firstValue(process.env.MEDIA_PORT, String(LOCAL_DEV_PORTS.media)),
      auth: firstValue(process.env.AUTH_PORT, String(LOCAL_DEV_PORTS.auth)),
      message: firstValue(process.env.MESSAGE_PORT, String(LOCAL_DEV_PORTS.message)),
    };
  }
  const { vite: vitePort, server: serverPort, media: mediaPort, auth: authPort } = resolvedPorts;
  const speechPort = isE2E ? resolvedPorts.speech : undefined;
  const messagePort = resolvedPorts.message;

  if (!isE2E) {
    const portChecks = [];
    if (mode === "all" || mode === "app") {
      portChecks.push({ label: "app server", port: serverPort, envName: "APP_SERVER_PORT" });
      portChecks.push({ label: "vite", port: vitePort, envName: "APP_VITE_PORT" });
    }
    if (mode === "all" || mode === "media") {
      portChecks.push({ label: "media", port: mediaPort, envName: "MEDIA_PORT" });
    }
    if (mode === "all" || mode === "auth") {
      portChecks.push({ label: "auth", port: authPort, envName: "AUTH_PORT" });
    }
    if (mode === "all" || mode === "message") {
      portChecks.push({ label: "message", port: messagePort, envName: "MESSAGE_PORT" });
    }
    await assertPortsFree(portChecks);
  }

  const sharedEnv = loadEnv([".env"], {}, {});
  const authFileEnv = loadEnv([".env.auth"], {}, {});
  const messageFileEnv = loadEnv([".env.message"], {}, {});

  let localPostgres = null;
  let appDatabaseUrl;
  let mediaDatabaseUrl;
  let authDatabaseUrl;
  let messageDatabaseUrl;
  if (isE2E) {
    appDatabaseUrl = requireEnv("E2E_APP_DATABASE_URL");
    authDatabaseUrl = requireEnv("E2E_AUTH_DATABASE_URL");
    mediaDatabaseUrl = requireEnv("E2E_MEDIA_DATABASE_URL");
    messageDatabaseUrl = requireEnv("E2E_MESSAGE_DATABASE_URL");
  } else {
    localPostgres = await prepareLocalPostgres({
      profile: "dev",
      rootDir: path.join(root, ".cache", "local-postgres"),
      port: LOCAL_DEV_PORTS.localPostgres,
      projectRoot: root,
      submoduleDir: path.join(root, "web-deploy-env"),
    });
    appDatabaseUrl = localPostgres.dsn("app");
    authDatabaseUrl = localPostgres.dsn("auth");
    mediaDatabaseUrl = localPostgres.dsn("media");
    messageDatabaseUrl = localPostgres.dsn("message");
  }

  const mediaToken = isE2E
    ? requireEnv("MEDIA_API_TOKEN")
    : firstValue(process.env.MEDIA_API_TOKEN, sharedEnv.MEDIA_API_TOKEN, "dev-media-token");
  const authToken = isE2E
    ? requireEnv("AUTH_API_TOKEN")
    : firstValue(process.env.AUTH_API_TOKEN, sharedEnv.AUTH_API_TOKEN, "dev-auth-token");
  const messageToken = isE2E
    ? requireEnv("MESSAGE_API_TOKEN")
    : firstValue(process.env.MESSAGE_API_TOKEN, sharedEnv.MESSAGE_API_TOKEN, "dev-message-token");
  const speechToken = isE2E
    ? requireEnv("SPEECH_API_TOKEN")
    : firstValue(process.env.SPEECH_API_TOKEN, sharedEnv.SPEECH_API_TOKEN);
  const messageCursorKey = isE2E
    ? requireEnv("MESSAGE_CURSOR_KEY")
    : firstValue(
        process.env.MESSAGE_CURSOR_KEY,
        messageFileEnv.MESSAGE_CURSOR_KEY,
        "dev-message-cursor-key-32-bytes-minimum",
      );
  const messageContentKey = isE2E
    ? requireEnv("MESSAGE_CONTENT_KEY")
    : firstValue(process.env.MESSAGE_CONTENT_KEY, sharedEnv.MESSAGE_CONTENT_KEY);
  const messageContentPreviousKeys = isE2E
    ? ""
    : firstValue(
        process.env.MESSAGE_CONTENT_PREVIOUS_KEYS,
        sharedEnv.MESSAGE_CONTENT_PREVIOUS_KEYS,
      );
  const messageContentMaxKeys = isE2E
    ? ""
    : firstValue(process.env.MESSAGE_CONTENT_MAX_KEYS, sharedEnv.MESSAGE_CONTENT_MAX_KEYS);

  const mediaServiceUrl = isE2E
    ? `http://127.0.0.1:${mediaPort}`
    : firstValue(process.env.MEDIA_SERVICE_URL, `http://127.0.0.1:${mediaPort}`);
  const authServiceUrl = isE2E
    ? `http://127.0.0.1:${authPort}`
    : firstValue(process.env.AUTH_SERVICE_URL, `http://127.0.0.1:${authPort}`);
  const messageServiceUrl = isE2E
    ? `http://127.0.0.1:${messagePort}`
    : firstValue(process.env.MESSAGE_SERVICE_URL, `http://127.0.0.1:${messagePort}`);
  const speechServiceUrl = isE2E
    ? `http://127.0.0.1:${speechPort}`
    : firstValue(process.env.SPEECH_SERVICE_URL);
  const publicOrigin = isE2E
    ? `http://127.0.0.1:${vitePort}`
    : firstValue(process.env.PUBLIC_ORIGIN, `http://localhost:${vitePort}`);
  const authIssuer = isE2E
    ? publicOrigin
    : firstValue(process.env.AUTH_ISSUER, authFileEnv.AUTH_ISSUER, publicOrigin);

  const APP_SHELL_KEYS = [
    "APP_NAME",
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
    ...(isE2E ? { SPEECH_INTERRUPT_PROFILE: "interrupt" } : {}),
  };
  if (speechServiceUrl) seedEnv.SPEECH_SERVICE_URL = speechServiceUrl;
  else delete seedEnv.SPEECH_SERVICE_URL;
  if (speechToken) seedEnv.SPEECH_API_TOKEN = speechToken;
  else delete seedEnv.SPEECH_API_TOKEN;
  delete seedEnv.MESSAGE_CONTENT_KEY;
  delete seedEnv.MESSAGE_CONTENT_PREVIOUS_KEYS;
  delete seedEnv.MESSAGE_CONTENT_MAX_KEYS;
  delete seedEnv.MESSAGE_CURSOR_KEY;

  const mediaDataDir = isE2E
    ? path.join(dataRoot, "media", "data")
    : path.resolve(firstValue(process.env.MEDIA_DATA_DIR, path.join("data", "media", "data")));
  const mediaTmpDir = isE2E
    ? path.join(dataRoot, "media", "tmp")
    : path.resolve(firstValue(process.env.MEDIA_TMP_DIR, path.join("data", "media", "tmp")));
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
      MEDIA_DATA_DIR: mediaDataDir,
      MEDIA_TMP_DIR: mediaTmpDir,
      MEDIA_PORT: mediaPort,
      ...(firstValue(process.env.AUTH_JWKS_URL)
        ? { AUTH_JWKS_URL: firstValue(process.env.AUTH_JWKS_URL) }
        : {}),
      ...(firstValue(process.env.AUTH_VERIFIER_CLIENT_SECRET)
        ? { AUTH_VERIFIER_CLIENT_SECRET: firstValue(process.env.AUTH_VERIFIER_CLIENT_SECRET) }
        : {}),
      ...(isE2E
        ? {
            MEDIA_RATE_LIMIT_PUBLIC: "1000",
            MEDIA_RATE_LIMIT_PRIVATE: "1000",
            MEDIA_RATE_LIMIT_UPLOAD: "1000",
            MEDIA_RATE_LIMIT_API: "1000",
          }
        : {}),
    },
    exclude: mediaShellExcluded,
  });

  const authKeyDir = isE2E
    ? path.join(dataRoot, "auth-keys")
    : path.resolve(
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
      AUTH_ISSUER: authIssuer,
      DATABASE_URL: authDatabaseUrl,
      AUTH_PORT: authPort,
      ...(isE2E
        ? {
            AUTH_LOGIN_RATE_LIMIT_PER_IP: "1000",
            AUTH_LOGIN_RATE_LIMIT_PER_IDENTIFIER: "1000",
            AUTH_ACCOUNT_MUTATION_RATE_LIMIT_PER_IP: "1000",
            AUTH_ACCOUNT_MUTATION_RATE_LIMIT_PER_IDENTIFIER: "1000",
            AUTH_CAPABILITY_MINT_RATE_LIMIT_PER_CLIENT: "6000",
            AUTH_CAPABILITY_INTROSPECT_RATE_LIMIT_PER_CLIENT: "6000",
            AUTH_ACCESS_TOKEN_MINT_RATE_LIMIT_PER_SESSION: "6000",
          }
        : {}),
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
      ...(isE2E
        ? {
            MESSAGE_HOST: "127.0.0.1",
            MESSAGE_SMTP_HOST: "127.0.0.1",
            MESSAGE_SMTP_PORT: String(resolvedPorts.smtp),
            MESSAGE_SMTP_FROM: "noreply@example.test",
            MESSAGE_SMTP_TLS: "none",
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
          }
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
      ...(isE2E
        ? { VITE_CACHE_DIR: viteCacheDirs.e2e }
        : firstValue(process.env.VITE_CACHE_DIR)
          ? { VITE_CACHE_DIR: path.resolve(firstValue(process.env.VITE_CACHE_DIR)) }
          : {}),
    },
  });

  if (isE2E) {
    authEnv.AUTH_HOST = "127.0.0.1";
    mediaEnv.MEDIA_HOST = "127.0.0.1";
    messageEnv.MESSAGE_HOST = "127.0.0.1";
    delete messageEnv.MESSAGE_SMTP_USERNAME;
    delete messageEnv.MESSAGE_SMTP_PASSWORD;
  } else if (firstValue(process.env.AUTH_JWKS_URL)) {
    mediaEnv.AUTH_JWKS_URL = firstValue(process.env.AUTH_JWKS_URL);
    messageEnv.AUTH_JWKS_URL = firstValue(process.env.AUTH_JWKS_URL);
  }

  const children = new Set();
  let stopping = false;
  let stopExitCode = 0;
  let exiting = false;

  function stopLocalPostgres() {
    if (!localPostgres) return;
    try {
      localPostgres.stop({ cleanup: isE2E });
    } catch (error) {
      console.warn(
        `[${tag}] could not stop local PostgreSQL: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  function finish(exitCode) {
    if (exiting) return;
    exiting = true;
    stopLocalPostgres();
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
    console.error(`[${tag}] ${message}`);
    stopAll("SIGTERM", exitCode);
  }

  function start(command, args, env, cwd = root) {
    const child = spawn(command, args, { env, cwd, stdio: "inherit" });
    children.add(child);
    child.on("exit", (code, signal) => {
      children.delete(child);
      if (stopping) {
        if (children.size === 0) finish(stopExitCode);
        return;
      }
      console.error(`[${tag}] child exited unexpectedly (${code ?? signal}): ${command}`);
      stopAll("SIGTERM", code && code !== 0 ? code : 1);
    });
    return child;
  }

  function buildGoBinary(label, dir, buildTarget, binaryName) {
    if (!fs.existsSync(path.join(dir, "go.mod"))) {
      if (isE2E) {
        fatal(`${label} source is missing at ${dir}/go.mod; run npm run test:e2e`);
        return null;
      }
      console.warn(`[${tag}] ${dir}/go.mod missing; skipping ${label}`);
      return null;
    }
    fs.mkdirSync(binDir, { recursive: true });
    const binary = path.join(binDir, binaryName);
    if (isE2E) {
      if (!fs.existsSync(binary)) {
        fatal(`${label} binary is missing at ${binary}; run npm run test:e2e`);
        return null;
      }
      console.log(`[${tag}] using prebuilt ${label} at ${binary}`);
      return binary;
    }
    console.log(`[${tag}] building ${label}...`);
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

  function ensureAuthKeys(binary, env) {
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
        return;
      }
      if (marker?.operationId !== operationId || marker?.kind !== kind) {
        fatal(
          `auth key directory has an unfinished ${marker?.kind ?? "unknown"} operation; resolve pending-operation.json before starting ${tag}`,
        );
        return;
      }
      console.log(`[${tag}] resuming interrupted local auth key provisioning...`);
    } else if (hasKeys) {
      return;
    }
    for (const command of ["provision", "finalize"]) {
      const result = spawnSync(
        binary,
        ["keys", command, "--operation-id", operationId, "--kind", kind],
        { env, stdio: "inherit", cwd: path.join("web-deploy-env", "services", "auth-server") },
      );
      if (result.error) {
        fatal(`auth key ${command} failed: ${result.error.message}`);
        return;
      }
      if (result.status !== 0) {
        fatal(`auth key ${command} failed (exit ${result.status ?? "unknown"})`);
        return;
      }
    }
  }

  function startGoService(label, dir, env, binaryName) {
    if (stopping) return null;
    if (!firstValue(env.DATABASE_URL)) {
      fatal(`[${tag}] ${label} requires a PostgreSQL DATABASE_URL`);
      return null;
    }
    const binary = buildGoBinary(label, dir, "./cmd/server", binaryName);
    if (!binary) return null;
    if (label === "auth server") ensureAuthKeys(binary, env);
    if (stopping) return null;
    return start(binary, [], env, dir);
  }

  function startAppServer(env) {
    if (stopping) return null;
    if (!firstValue(env.DATABASE_URL)) {
      fatal(`[${tag}] app server requires a PostgreSQL DATABASE_URL`);
      return null;
    }
    const service = LOCAL_GO_SERVICES.app;
    const binary = buildGoBinary(
      service.label,
      path.join(root, service.dir),
      service.target,
      service.binary,
    );
    if (!binary) return null;
    return start(binary, ["serve"], env, root);
  }

  async function waitForHealth(url, label, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    let last = "no response";
    while (Date.now() < deadline) {
      if (stopping) throw new Error(`stopped while waiting for ${label}`);
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
        if (response.ok) {
          console.log(`[${tag}] ${label} is healthy`);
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
    const binary = path.join(binDir, "app-server");
    if (!fs.existsSync(binary)) {
      const message = `app-server binary not found at ${binary}; cannot seed`;
      if (strict) throw new Error(message);
      console.warn(`[${tag}] ${message}; continuing`);
      return false;
    }
    const args = strict ? [binary, "seed"] : [binary, "seed", "--best-effort"];
    console.log(`[${tag}] running ${strict ? "strict" : "best-effort"} seed...`);
    const result = spawnSync(args[0], args.slice(1), {
      cwd: root,
      env: seedEnv,
      stdio: "inherit",
    });
    if (result.error || result.status !== 0) {
      const detail = result.error?.message ?? `exit ${result.status ?? "unknown"}`;
      if (strict) throw new Error(`seed failed (${detail})`);
      console.warn(`[${tag}] best-effort seed reported issues (${detail}); continuing`);
      return false;
    }
    return true;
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
    const headers = { authorization: `Bearer ${speechToken}`, "content-type": "application/json" };
    const base = `http://127.0.0.1:${speechPort}/speech/api/v1/phrase-profiles`;
    // The strict app seed creates and selects the default `interrupt` profile.
    const fixtures = [{ id: "commands", label: "Commands", phrases: ["next step", "go back"] }];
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

  function startVite() {
    if (stopping) return null;
    const viteBin = path.join("node_modules", "vite", "bin", "vite.js");
    if (!fs.existsSync(viteBin)) {
      fatal(`Vite CLI not found at ${viteBin}; run npm ci`);
      return null;
    }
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
      root,
    );
  }

  if (isE2E) {
    // Disposable data and Vite caches are recreated for every run; binaries
    // were built by scripts/run-e2e.mjs before Playwright started.
    removeDisposable(dataRoot, e2eRoot);
    removeDisposable(viteCacheDirs.e2e, e2eRoot);
    try {
      await ensureChromium({ install: false });
    } catch (error) {
      fatal(error instanceof Error ? error.message : String(error));
      return;
    }
    if (!fs.existsSync(binDir)) {
      fatal(`missing ${binDir}; run npm run test:e2e`);
      return;
    }
    for (const service of E2E_GO_BUILDS) {
      const target = path.join(binDir, service.binary);
      if (!fs.existsSync(target)) {
        fatal(`missing ${target}; run npm run test:e2e`);
        return;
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

  try {
    if (isE2E) {
      const fixtureBaseEnv = buildScopedEnv();
      start(process.execPath, [path.join(root, "e2e", "support", "fake-smtp.mjs")], {
        ...fixtureBaseEnv,
        E2E_SMTP_PORT: resolvedPorts.smtp,
        E2E_SMTP_HTTP_PORT: resolvedPorts.smtpHttp,
      });
      await waitFor(`http://127.0.0.1:${resolvedPorts.smtpHttp}/healthz`, 30_000, "fake smtp");

      start(process.execPath, [path.join(root, "e2e", "support", "fake-speech.mjs")], {
        ...fixtureBaseEnv,
        SPEECH_API_TOKEN: speechToken,
        SPEECH_PORT: speechPort,
        SPEECH_SERVICE_URL: speechServiceUrl,
        PUBLIC_ORIGIN: publicOrigin,
      });
      await waitFor(`http://127.0.0.1:${speechPort}/speech/healthz`, 30_000, "fake speech");
      await createPhraseProfiles();
    }

    const appPortUrl = `http://127.0.0.1:${serverPort}`;
    const viteUrl = `http://127.0.0.1:${vitePort}`;

    const startBackend = (name, env) => {
      const service = LOCAL_GO_SERVICES[name];
      return startGoService(service.label, path.resolve(service.dir), env, service.binary);
    };
    if (!isE2E && mode === "media") {
      startBackend("media", mediaEnv);
    } else if (!isE2E && mode === "auth") {
      startBackend("auth", authEnv);
    } else if (!isE2E && mode === "message") {
      startBackend("message", messageEnv);
    } else {
      const needsBackends = mode === "all";
      const healthWaits = [];
      if (needsBackends) {
        if (startBackend("media", mediaEnv)) {
          healthWaits.push({ url: `http://127.0.0.1:${mediaPort}/healthz`, label: "media server" });
        }
        if (startBackend("auth", authEnv)) {
          healthWaits.push({ url: `http://127.0.0.1:${authPort}/healthz`, label: "auth server" });
        }
        if (startBackend("message", messageEnv)) {
          healthWaits.push({
            url: `http://127.0.0.1:${messagePort}/healthz`,
            label: "message server",
          });
        }
      }
      if (stopping) return;
      for (const wait of healthWaits) {
        await waitForHealth(wait.url, wait.label, 120_000);
      }
      if (!startAppServer(appRuntimeEnv)) {
        stopAll("SIGTERM", 1);
        return;
      }
      await waitForHealth(`${appPortUrl}/api/health`, "app server", 60_000);
      if (stopping) return;
      if (mode === "all") {
        runSeed({ strict: isE2E });
      } else {
        console.warn(
          "[dev] dev:app mode skips the seed job; run npm run seed or full npm run dev when services are available",
        );
      }
      if (!startVite()) return;
      await waitForHealth(`${viteUrl}/api/health`, "vite dev server", 60_000);
    }
  } catch (error) {
    fatal(error instanceof Error ? error.message : String(error));
  }
}
