#!/usr/bin/env node
// Verifies the sole toolchain-version ownership contracts:
// - parent package.json + package-lock.json own Vue/Vite/TS7 bridge/Oxc/Vitest pins
// - root Dockerfile selects the expected toolkit template
// - app-server Go version and Dockerfile base-image args agree with toolkit pins
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
function fail(message) {
  failures.push(message);
}
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}
function readJson(rel) {
  return JSON.parse(read(rel));
}

const BRIDGE_PIN = "npm:typescript-native-bridge@6.0.3-tsgo.7.1.2.bridge.3";
const BRIDGE_VERSION = "6.0.3-tsgo.7.1.2.bridge.3";

const pkg = readJson("package.json");
const lock = readJson("package-lock.json");

const expectedDeps = {
  pinia: "4.1.1",
  "tus-js-client": "4.3.1",
  vue: "3.5.48",
  "vue-router": "5.7.7",
};
const expectedDevDeps = {
  "@playwright/test": "^1.66.1",
  "@types/node": "^26.6.12",
  "@vitejs/plugin-vue": "6.1.2",
  "@vue/test-utils": "2.6.0",
  jsdom: "31.3.0",
  oxfmt: "0.85.0",
  oxlint: "1.100.0",
  tsrs: "7.1.0",
  typescript: BRIDGE_PIN,
  vite: "8.4.6",
  vitest: "5.1.2",
  "vue-tsc": "3.4.5",
};

for (const [name, version] of Object.entries(expectedDeps)) {
  if (pkg.dependencies?.[name] !== version)
    fail(`package.json dependency ${name} must be ${version}`);
  if (lock.packages?.[""]?.dependencies?.[name] !== version)
    fail(`package-lock root dependency ${name} must be ${version}`);
}
for (const [name, version] of Object.entries(expectedDevDeps)) {
  if (pkg.devDependencies?.[name] !== version)
    fail(`package.json devDependency ${name} must be ${version}`);
  if (lock.packages?.[""]?.devDependencies?.[name] !== version)
    fail(`package-lock root devDependency ${name} must be ${version}`);
}
for (const removed of [
  "next",
  "react",
  "react-dom",
  "eslint",
  "eslint-config-next",
  "better-sqlite3",
  "@types/react",
  "@types/react-dom",
  "@testing-library/react",
  "@testing-library/jest-dom",
  "@vitejs/plugin-react",
  "@types/better-sqlite3",
]) {
  if (pkg.dependencies?.[removed] || pkg.devDependencies?.[removed])
    fail(`removed dependency still present: ${removed}`);
}
if (pkg.overrides?.typescript !== "$typescript")
  fail("package.json overrides.typescript must be $typescript");
if (lock.packages?.["node_modules/typescript"]?.version !== BRIDGE_VERSION) {
  fail(`package-lock node_modules/typescript must resolve the bridge alias ${BRIDGE_VERSION}`);
}
for (const [name, version] of Object.entries({
  tsrs: "7.1.0",
  "vue-tsc": "3.4.5",
  vite: "8.4.6",
  vue: "3.5.48",
  "vue-router": "5.7.7",
  pinia: "4.1.1",
  oxlint: "1.100.0",
  oxfmt: "0.85.0",
  vitest: "5.1.2",
  "@vitejs/plugin-vue": "6.1.2",
  "@vue/test-utils": "2.6.0",
  jsdom: "31.3.0",
  "tus-js-client": "4.3.1",
})) {
  const resolved = lock.packages?.[`node_modules/${name}`]?.version;
  if (resolved !== version)
    fail(
      `package-lock node_modules/${name} resolved ${resolved ?? "missing"}, expected ${version}`,
    );
}

// Root Dockerfile selection.
const dockerfilePath = path.join(ROOT, "Dockerfile");
let dockerfileStat;
try {
  dockerfileStat = fs.lstatSync(dockerfilePath);
} catch {
  fail("root Dockerfile is missing");
  process.exitCode = 1;
}
let dockerfileText = "";
if (dockerfileStat?.isSymbolicLink()) {
  const target = fs.readlinkSync(dockerfilePath);
  const resolved = path.resolve(ROOT, path.dirname("Dockerfile"), target);
  const expected = path.join(ROOT, "web-deploy-env/templates/Dockerfile.vite-go");
  if (resolved !== expected)
    fail(
      `root Dockerfile symlink must point to web-deploy-env/templates/Dockerfile.vite-go (got ${target})`,
    );
  if (!fs.existsSync(resolved)) fail("root Dockerfile symlink target does not exist");
  dockerfileText = read("web-deploy-env/templates/Dockerfile.vite-go");
} else if (dockerfileStat?.isFile()) {
  dockerfileText = fs.readFileSync(dockerfilePath, "utf8");
  if (!dockerfileText.startsWith("# dockerfile-selection: parent-owned")) {
    fail(
      "root Dockerfile must be a symlink to the selected toolkit template or declare '# dockerfile-selection: parent-owned'",
    );
  }
} else if (dockerfileStat) {
  fail("root Dockerfile must be a symlink or regular file");
}

function argDefaults(text) {
  const args = {};
  for (const match of text.matchAll(/^ARG\s+([A-Z0-9_]+)=(.+)$/gm)) {
    args[match[1]] = match[2].trim();
  }
  return args;
}

const templateArgs = argDefaults(dockerfileText ?? "");
if (templateArgs.IMAGE_REGISTRY !== "local")
  fail("Dockerfile selected template must default IMAGE_REGISTRY=local");
if (templateArgs.APP_DEV_BASE_IMAGE !== "web-deploy-ts-base:latest")
  fail("Dockerfile selected template must default APP_DEV_BASE_IMAGE=web-deploy-ts-base:latest");
if (templateArgs.APP_PROD_BASE_IMAGE !== "web-deploy-go-base:latest")
  fail("Dockerfile selected template must default APP_PROD_BASE_IMAGE=web-deploy-go-base:latest");
if (!/^golang:\d+\.\d+\.\d+-trixie$/.test(templateArgs.GO_IMAGE ?? ""))
  fail("Dockerfile selected template must pin GO_IMAGE as golang:<version>-trixie");
if (!/^caddy:[0-9]+\.[0-9]+\.[0-9]+-alpine$/.test(templateArgs.CADDY_IMAGE ?? ""))
  fail("Dockerfile selected template must pin CADDY_IMAGE as caddy:<version>-alpine");

const goMod = read("server/go.mod");
const goVersionMatch = goMod.match(/^go\s+(\d+\.\d+\.\d+)$/m);
const goVersion = goVersionMatch?.[1];
const devBaseGo = read("web-deploy-env/docker/Dockerfile.dev-base").match(
  /^ARG\s+GO_VERSION=(\d+\.\d+\.\d+)$/m,
)?.[1];
if (!goVersion) fail("server/go.mod must pin a full go X.Y.Z version");
if (goVersion && devBaseGo && goVersion !== devBaseGo)
  fail(`server/go.mod Go ${goVersion} does not match toolkit GO_VERSION ${devBaseGo}`);
if (goVersion && templateArgs.GO_IMAGE !== `golang:${goVersion}-trixie`) {
  fail(
    `Dockerfile GO_IMAGE ${templateArgs.GO_IMAGE ?? "missing"} must match server/go.mod Go ${goVersion}`,
  );
}

// Compose caddy base arg must agree with the selected template.
const compose = read("web-deploy-env/deploy/compose/docker-compose.yml");
const caddyArg = compose.match(/CADDY_IMAGE=\$\{CADDY_IMAGE:-([^}]+)\}/)?.[1];
if (!caddyArg || caddyArg !== templateArgs.CADDY_IMAGE) {
  fail(
    `toolkit Compose CADDY_IMAGE default ${caddyArg ?? "missing"} must match template default ${templateArgs.CADDY_IMAGE ?? "missing"}`,
  );
}

// Node pin agreement: .nvmrc / engines / toolkit ts-base.
const nvmrc = read(".nvmrc").trim();
const nodePin = read("web-deploy-env/docker/Dockerfile.ts-base").match(
  /^ARG\s+NODE_VERSION=(\S+)$/m,
)?.[1];
if (!nodePin) fail("toolkit Dockerfile.ts-base must declare NODE_VERSION");
if (nvmrc !== nodePin) fail(`.nvmrc ${nvmrc} does not match toolkit NODE_VERSION ${nodePin}`);
const major = nvmrc.split(".")[0];
if (pkg.engines?.node !== `>=${major}.0.0 <${Number(major) + 1}.0.0`) {
  fail(`package.json engines.node must agree with Node ${major}`);
}

if (failures.length > 0) {
  for (const message of failures) console.error(`toolchain check failed: ${message}`);
  process.exit(1);
}
console.log("Toolchain pin check passed.");
