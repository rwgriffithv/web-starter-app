// Development wrapper: loads .env + .env.app for Next.js, .env + .env.media
// for the media server, and .env + .env.auth for the auth server, then runs
// everything (or one piece with `app` / `media` / `auth`).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// Keep in sync with web-deploy-env/scripts/lib/env.sh (parse_env_line): trim,
// accept an optional `export`, parse a fully quoted value up to its closing
// quote, and strip an inline ` #` comment only from unquoted values.
function parseEnvFile(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    let line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    line = line.replace(/^\s+/, "");
    line = line.replace(/^export\s+/, "");
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    let value = match[2].replace(/^\s+/, "");
    if (value.startsWith('"')) {
      const end = value.indexOf('"', 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else if (value.startsWith("'")) {
      const end = value.indexOf("'", 1);
      value = end === -1 ? value.slice(1) : value.slice(1, end);
    } else {
      // A `#` starting the unquoted value, or after whitespace, is a comment.
      // `KEY= # note` therefore parses as an empty value (unset).
      if (value.startsWith("#")) {
        value = "";
      } else {
        value = value.replace(/\s+#.*$/, "").replace(/\s+$/, "");
      }
    }
    env[match[1]] = value;
  }
  return env;
}

// Empty values are treated as unset, matching the env standards.
function withoutEmpty(env) {
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
}

const mode = process.argv[2] ?? "all";
if (!["all", "app", "media", "auth"].includes(mode)) {
  console.error(`[dev] unknown mode '${mode}' (use app, media, auth, or all)`);
  process.exit(1);
}

const shared = parseEnvFile(".env");
const appFile = parseEnvFile(".env.app");
const mediaFile = parseEnvFile(".env.media");
const authFile = parseEnvFile(".env.auth");

// Loopback ports for the dev services. Each port follows the same precedence as
// the process that listens on it: shared .env, its service file, then the shell.
// Override them to run a second checkout alongside this one (e.g.
// PORT=3100 MEDIA_PORT=8181 AUTH_PORT=8182 npm run dev): a second project
// instance is a second directory, so nothing else is shared.
const mediaPort =
  withoutEmpty({ ...shared, ...mediaFile, ...process.env }).MEDIA_PORT || "8081";
const authPort =
  withoutEmpty({ ...shared, ...authFile, ...process.env }).AUTH_PORT || "8082";

const appEnv = {
  MEDIA_API_TOKEN: "dev-media-token",
  AUTH_API_TOKEN: "dev-auth-token",
  // Dev-only first-admin password for startup seeding (overridden by any
  // ADMIN_PASSWORD in .env.app / the shell, which the spreads below apply).
  // Used only when the auth DB has no accounts; an existing admin keeps its
  // password (wipe data/auth to reset).
  ADMIN_PASSWORD: "admin-password",
  ...withoutEmpty({ ...shared, ...appFile, ...process.env }),
  // Deployment files may point at the Docker hostnames; local dev always talks
  // to loopback (or the overridden ports). Only the shell can override these
  // URLs; values in .env/.env.app are intentionally ignored here.
  MEDIA_SERVICE_URL: process.env.MEDIA_SERVICE_URL || `http://127.0.0.1:${mediaPort}`,
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || `http://127.0.0.1:${authPort}`,
};

const mediaRoot = path.resolve("data", "media");
const mediaEnv = {
  MEDIA_API_TOKEN: "dev-media-token",
  MEDIA_SIGNING_SECRET: "dev-media-secret",
  ...withoutEmpty({ ...shared, ...mediaFile, ...process.env }),
  // The Go service runs with the module as cwd, and deployment files use
  // container paths; pin the local roots to this project's media/.
  MEDIA_DATA_DIR: process.env.MEDIA_DATA_DIR || mediaRoot,
  MEDIA_DB_PATH: process.env.MEDIA_DB_PATH || path.join(mediaRoot, "db", "media.db"),
  MEDIA_TUS_DIR: process.env.MEDIA_TUS_DIR || path.join(mediaRoot, "tmp", "tus"),
};

const authRoot = path.resolve("data", "auth");
const authEnv = {
  AUTH_API_TOKEN: "dev-auth-token",
  AUTH_SIGNING_SECRET: "dev-auth-secret",
  // Dev-only: parallel E2E suites exceed production-shaped login limits
  // from loopback. Real deployments seed these from .env.auth instead.
  // Seeded once: an existing data/auth DB keeps its stored values until
  // the database is wiped and recreated.
  AUTH_LOGIN_RATE_LIMIT_PER_IP: "1000",
  AUTH_LOGIN_RATE_LIMIT_PER_IDENTIFIER: "1000",
  ...withoutEmpty({ ...shared, ...authFile, ...process.env }),
  AUTH_DATA_DIR: process.env.AUTH_DATA_DIR || authRoot,
  AUTH_DB_PATH: process.env.AUTH_DB_PATH || path.join(authRoot, "db", "auth.db"),
};

const children = new Set();

function start(command, args, env, cwd) {
  const child = spawn(command, args, { env, cwd, stdio: "inherit" });
  children.add(child);
  child.on("exit", (code) => {
    children.delete(child);
    for (const other of children) other.kill("SIGTERM");
    process.exit(code ?? 0);
  });
  return child;
}

function startGoService(label, dir, env) {
  if (fs.existsSync(path.join(dir, "go.mod"))) {
    start("go", ["run", "./cmd/server"], env, dir);
  } else {
    console.warn(`[dev] ${dir}/go.mod missing; skipping ${label}`);
  }
}

if (mode === "all" || mode === "app") {
  start(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "dev"], appEnv);
}

if (mode === "all" || mode === "media") {
  startGoService("media server", path.join("web-deploy-env", "media-server"), mediaEnv);
}

if (mode === "all" || mode === "auth") {
  startGoService("auth server", path.join("web-deploy-env", "auth-server"), authEnv);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
    process.exit(0);
  });
}
