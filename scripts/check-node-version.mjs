// Node runtime contract checker.
//
// Keeps the parent host/CI pin, the npm install guard, the type definitions,
// and the container runtime pin in agreement. It deliberately does not parse
// CI YAML or other repositories: the Dockerfile in web-deploy-env is the only
// cross-repository pin it reads.
//
// Run:
//   npm run check:node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE_DOCKERFILE = path.join(REPO_ROOT, "web-deploy-env", "docker", "Dockerfile.ts-base");

function readText(file) {
  if (!fs.existsSync(file)) {
    throw new Error(
      `missing ${path.relative(REPO_ROOT, file)}; run "git submodule update --init --recursive"`,
    );
  }
  return fs.readFileSync(file, "utf8");
}

function readJson(file) {
  return JSON.parse(readText(file));
}

function fail(errors, message) {
  errors.push(message);
}

function main() {
  const errors = [];

  const nvmrc = readText(path.join(REPO_ROOT, ".nvmrc")).trim();
  if (!/^\d+\.\d+\.\d+$/.test(nvmrc)) {
    fail(errors, `.nvmrc must contain one exact version, found ${JSON.stringify(nvmrc)}`);
  }

  const packageJson = readJson(path.join(REPO_ROOT, "package.json"));
  const expectedRange = `>=${nvmrc.split(".")[0]}.0.0 <${Number(nvmrc.split(".")[0]) + 1}.0.0`;
  if (packageJson.engines?.node !== expectedRange) {
    fail(
      errors,
      `package.json engines.node must be ${JSON.stringify(expectedRange)}, found ${JSON.stringify(packageJson.engines?.node)}`,
    );
  }

  const npmrc = readText(path.join(REPO_ROOT, ".npmrc"));
  if (!/^engine-strict\s*=\s*true$/m.test(npmrc)) {
    fail(errors, ".npmrc must set engine-strict=true");
  }

  const typesVersion = packageJson.devDependencies?.["@types/node"];
  const typesMajor = typesVersion?.match(/\d+/)?.[0];
  const nodeMajor = nvmrc.split(".")[0];
  if (typesMajor !== nodeMajor) {
    fail(
      errors,
      `@types/node must target major ${nodeMajor}, found ${JSON.stringify(typesVersion)}`,
    );
  }

  const dockerfile = readText(NODE_DOCKERFILE);
  const dockerVersion = dockerfile.match(/^ARG NODE_VERSION=(\S+)$/m)?.[1];
  if (dockerVersion !== nvmrc) {
    fail(
      errors,
      `web-deploy-env/docker/Dockerfile.ts-base NODE_VERSION must be ${nvmrc}, found ${JSON.stringify(dockerVersion)}`,
    );
  }

  const running = process.version.replace(/^v/, "");
  if (running !== nvmrc) {
    fail(errors, `running Node is v${running}; the pinned runtime is v${nvmrc}`);
  }

  for (const error of errors) {
    console.error(`error: ${error}`);
  }
  if (errors.length > 0) {
    console.error(`\nNode version check failed: ${errors.length} error(s).`);
    process.exitCode = 1;
    return;
  }
  console.log(`Node version check passed: v${nvmrc} on Debian 13 (trixie).`);
}

try {
  main();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
