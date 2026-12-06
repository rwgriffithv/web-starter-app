// Development wrapper: loads .env + .env.app for Next.js, .env + .env.media
// for the media server, and .env + .env.auth for the auth server, then runs
// everything (or one piece with `app` / `media` / `auth`).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function parseEnvFile(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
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

const appEnv = {
  MEDIA_API_TOKEN: "dev-media-token",
  AUTH_API_TOKEN: "dev-auth-token",
  // Dev-only first-admin password for startup seeding (overridden by any
  // ADMIN_PASSWORD in .env.app / the shell, which the spreads below apply).
  // Used only when the auth DB has no accounts; an existing admin keeps its
  // password (wipe data/auth to reset).
  ADMIN_PASSWORD: "admin-password",
  ...withoutEmpty({ ...shared, ...appFile, ...process.env }),
  // Deployment files point at the Docker hostnames; local dev talks to the
  // services on loopback unless the shell explicitly overrides them.
  MEDIA_SERVICE_URL: process.env.MEDIA_SERVICE_URL || "http://127.0.0.1:8081",
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || "http://127.0.0.1:8082",
};

const mediaRoot = path.resolve("data", "media");
const mediaEnv = {
  MEDIA_API_TOKEN: "dev-media-token",
  MEDIA_SIGNING_SECRET: "dev-media-secret",
  ...withoutEmpty({ ...shared, ...mediaFile, ...process.env }),
  // npm --prefix runs the media server with the package as cwd, and deployment
  // files use container paths; pin the local roots to this project's media/.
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

function start(command, args, env) {
  const child = spawn(command, args, { env, stdio: "inherit" });
  children.add(child);
  child.on("exit", (code) => {
    children.delete(child);
    for (const other of children) other.kill("SIGTERM");
    process.exit(code ?? 0);
  });
  return child;
}

function startService(label, dir, env) {
  if (fs.existsSync(path.join(dir, "node_modules"))) {
    start("npm", ["--prefix", dir, "run", "dev"], env);
  } else {
    console.warn(`[dev] ${dir}/node_modules missing; skipping ${label} (run: npm install --prefix ${dir})`);
  }
}

if (mode === "all" || mode === "app") {
  start(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "dev"], appEnv);
}

if (mode === "all" || mode === "media") {
  startService("media server", path.join("web-deploy-env", "media-server"), mediaEnv);
}

if (mode === "all" || mode === "auth") {
  startService("auth server", path.join("web-deploy-env", "auth-server"), authEnv);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
    process.exit(0);
  });
}
