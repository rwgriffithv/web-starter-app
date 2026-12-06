// Development wrapper: loads .env + .env.app for Next.js and .env + .env.media
// for the media server, then runs both (or one, with `app` / `media`).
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
if (!["all", "app", "media"].includes(mode)) {
  console.error(`[dev] unknown mode '${mode}' (use app, media, or all)`);
  process.exit(1);
}

const shared = parseEnvFile(".env");
const appFile = parseEnvFile(".env.app");
const mediaFile = parseEnvFile(".env.media");

const appEnv = {
  MEDIA_API_TOKEN: "dev-media-token",
  ...withoutEmpty({ ...shared, ...appFile, ...process.env }),
  // Deployment files point at the Docker hostname; local dev talks to the
  // media server on loopback unless the shell explicitly overrides it.
  MEDIA_SERVICE_URL: process.env.MEDIA_SERVICE_URL || "http://127.0.0.1:8081",
};

const mediaRoot = path.resolve("media");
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

if (mode !== "media") {
  start(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "dev"], appEnv);
}

if (mode !== "app") {
  const mediaDir = path.join("web-deploy-env", "media-server");
  if (fs.existsSync(path.join(mediaDir, "node_modules"))) {
    start("npm", ["--prefix", mediaDir, "run", "dev"], mediaEnv);
  } else {
    console.warn(
      `[dev] ${mediaDir}/node_modules missing; skipping media server (run: npm install --prefix ${mediaDir})`,
    );
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
    process.exit(0);
  });
}
