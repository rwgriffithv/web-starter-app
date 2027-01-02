#!/usr/bin/env node
// Verifies the sole toolchain-version ownership contracts:
// - parent package.json + package-lock.json own Vue/Vite/TS7 bridge/Oxc/Vitest pins
// - root Dockerfile selects the expected toolkit template
// - app-server Go version and Dockerfile base-image args agree with toolkit pins
import { spawnSync } from "node:child_process";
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
  "tus-js-client",
]) {
  if (pkg.dependencies?.[removed] || pkg.devDependencies?.[removed])
    fail(`removed dependency still present: ${removed}`);
  if (lock.packages?.[`node_modules/${removed}`])
    fail(`removed dependency remains in package-lock.json: ${removed}`);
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

// Node pin agreement: .nvmrc and parent package engines. Toolkit Node/Go
// owners and derived declarations are verified by validators/image-lineage.sh.
const nvmrc = read(".nvmrc").trim();
const major = nvmrc.split(".")[0];
if (!/^\d+$/.test(major)) fail(".nvmrc must pin a Node major version");
else if (pkg.engines?.node !== `>=${major}.0.0 <${Number(major) + 1}.0.0`) {
  fail(`package.json engines.node must agree with Node ${major}`);
}

// Shared image-lineage/derived-declaration owner check.
const lineageScript = path.join(ROOT, "web-deploy-env/scripts/validators/image-lineage.sh");
if (!fs.existsSync(lineageScript)) {
  fail("missing web-deploy-env/scripts/validators/image-lineage.sh");
} else {
  const result = spawnSync(
    "bash",
    [
      lineageScript,
      "--root",
      path.join(ROOT, "web-deploy-env"),
      "--parent-root",
      ROOT,
      "--agent-root",
      path.join(ROOT, "agent-dev-env"),
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (result.error) {
    fail(`image-lineage check could not run: ${result.error.message}`);
  } else if (result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter((part) => typeof part === "string" && part.trim() !== "")
      .join("\n")
      .trim();
    fail(`image-lineage check failed${output ? `: ${output}` : ""}`);
  }
}

if (failures.length > 0) {
  for (const message of failures) console.error(`toolchain check failed: ${message}`);
  process.exit(1);
}
console.log("Toolchain pin check passed.");
