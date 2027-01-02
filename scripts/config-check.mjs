// Configuration contract checker.
//
// This script validates the deployment configuration without changing runtime
// behavior. It is tooling only: the services keep reading their existing env
// files, Compose keeps owning topology, and the database keeps owning live
// policy after first boot.
//
// Run:
//   npm run config:check
//   npm run config:check -- --allow-incomplete
//
// `--allow-incomplete` is for a fresh checkout or CI, where real env files may
// be absent and required operator values are intentionally empty.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnvFile } from "./env.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ENV_CONTRACTS = [
  {
    name: ".env",
    real: ".env",
    examples: ["web-deploy-env/deploy/compose/.env.example"],
    required: ["DOMAIN", "TUNNEL_TOKEN"],
    strictUnknown: true,
    requiredFile: true,
  },
  {
    name: ".env.app",
    real: ".env.app",
    examples: ["web-deploy-env/deploy/compose/.env.app.example", ".env.example"],
    required: [],
    strictUnknown: false,
    requiredFile: false,
  },
  {
    name: ".env.seed",
    real: ".env.seed",
    examples: ["web-deploy-env/deploy/compose/.env.seed.example", ".env.seed.example"],
    required: ["ADMIN_USERNAME", "ADMIN_PASSWORD"],
    strictUnknown: false,
    requiredFile: true,
  },
  {
    name: ".env.media",
    optionalService: "media",
    real: ".env.media",
    examples: ["web-deploy-env/deploy/compose/.env.media.example"],
    required: [],
    strictUnknown: true,
    requiredFile: true,
  },
  {
    name: ".env.auth",
    real: ".env.auth",
    examples: ["web-deploy-env/deploy/compose/.env.auth.example"],
    required: [],
    strictUnknown: true,
    requiredFile: true,
  },
  {
    name: ".env.speech",
    optionalService: "speech",
    real: ".env.speech",
    examples: ["web-deploy-env/deploy/compose/.env.speech.example"],
    required: [],
    strictUnknown: true,
    requiredFile: true,
  },
  {
    name: ".env.message",
    optionalService: "message",
    real: ".env.message",
    examples: ["web-deploy-env/deploy/compose/.env.message.example"],
    required: [],
    strictUnknown: true,
    requiredFile: true,
  },
  {
    name: ".env.remote-dev",
    real: ".env.remote-dev",
    examples: ["agent-dev-env/remote-dev/.env.remote-dev.example"],
    required: [
      "REMOTE_DEV_DOMAIN",
      "REMOTE_DEV_TUNNEL_TOKEN",
      "REMOTE_DEV_USERNAME",
      "REMOTE_DEV_PASSWORD",
    ],
    strictUnknown: true,
    requiredFile: false,
  },
];

const PRIMARY_COMPOSE_FILES = [
  "web-deploy-env/deploy/compose/docker-compose.yml",
  "web-deploy-env/deploy/compose/base.yml",
  "web-deploy-env/deploy/compose/services/auth-keys.yml",
  "web-deploy-env/deploy/compose/services/auth.yml",
  "web-deploy-env/deploy/compose/services/media.yml",
  "web-deploy-env/deploy/compose/services/message.yml",
  "web-deploy-env/deploy/compose/services/seed.yml",
  "web-deploy-env/deploy/compose/services/speech.yml",
];

const COMPOSE_CONTRACTS = [
  {
    name: "primary Compose",
    file: "web-deploy-env/deploy/compose/docker-compose.yml",
    files: PRIMARY_COMPOSE_FILES,
    example: "web-deploy-env/deploy/compose/.env.example",
    allow: [],
  },
  {
    name: "remote-dev Compose",
    file: "agent-dev-env/remote-dev/docker-compose.yml",
    example: "agent-dev-env/remote-dev/.env.remote-dev.example",
    // Derived by remote-dev.sh from the parent path; it is a shell override,
    // not a value in the env file.
    allow: ["REMOTE_DEV_WORKSPACE_DIR"],
  },
];

const SOURCE_CONTRACTS = [
  {
    name: "auth service",
    file: "web-deploy-env/services/auth-server/internal/config/config.go",
    examples: [
      "web-deploy-env/deploy/compose/.env.auth.example",
      "web-deploy-env/deploy/compose/.env.example",
    ],
    // Compose supplies the container key directory and API token.
    allow: [],
  },
  {
    name: "media service",
    file: "web-deploy-env/services/media-server/internal/config/config.go",
    examples: [
      "web-deploy-env/deploy/compose/.env.media.example",
      "web-deploy-env/deploy/compose/.env.example",
    ],
    // Compose owns the container paths and the backend auth origin.
    allow: ["AUTH_SERVICE_URL"],
  },
  {
    name: "speech service",
    file: "web-deploy-env/services/speech-server/internal/config/config.go",
    examples: [
      "web-deploy-env/deploy/compose/.env.speech.example",
      "web-deploy-env/deploy/compose/.env.example",
    ],
    // Compose owns the public origin and the backend auth origin.
    allow: ["PUBLIC_ORIGIN", "SPEECH_AUTH_SERVICE_URL"],
  },
  {
    name: "message service",
    file: "web-deploy-env/services/message-server/internal/config/config.go",
    examples: [
      "web-deploy-env/deploy/compose/.env.message.example",
      "web-deploy-env/deploy/compose/.env.example",
    ],
    // Compose owns the shared public origin and backend auth base URL.
    allow: ["PUBLIC_ORIGIN", "AUTH_SERVICE_URL"],
  },
  {
    name: "app server",
    dir: "server",
    examples: [
      "web-deploy-env/deploy/compose/.env.example",
      "web-deploy-env/deploy/compose/.env.app.example",
      "web-deploy-env/deploy/compose/.env.seed.example",
      ".env.example",
      ".env.seed.example",
    ],
    // Compose and the local dev runner supply runtime wiring.
    allow: [
      "DATABASE_URL",
      "DATABASE_MAX_OPEN_CONNS",
      "DATABASE_MAX_IDLE_CONNS",
      "DATABASE_LOCK_MAX_CONNS",
      "APP_SERVER_PORT",
      "PUBLIC_ORIGIN",
      "APP_NAME",
      "AUTH_CLIENT_ID",
      "AUTH_SERVICE_URL",
      "MEDIA_SERVICE_URL",
      "SPEECH_SERVICE_URL",
      "MESSAGE_SERVICE_URL",
      // Test-only harness connection; skipped when unset.
      "TEST_DATABASE_URL",
    ],
  },
  {
    name: "remote-dev service",
    file: "agent-dev-env/remote-dev/internal/config/config.go",
    examples: ["agent-dev-env/remote-dev/.env.remote-dev.example"],
    // Compose maps these names or supplies the container paths.
    allow: ["AUTH_API_TOKEN", "AUTH_URL", "LOG_LEVEL", "REMOTE_DEV_PORT", "REMOTE_DEV_WORKDIR"],
  },
];

// Framework, CI, and local-development-only values that are not deployment
// configuration. Keep this list small and explain each group.
const GLOBAL_SOURCE_ALLOW = new Set([
  // Framework/runtime selectors.
  "NODE_ENV",
  // CI switch used by Playwright.
  "CI",
  // Test-only process wiring for the disposable E2E stack. These never belong
  // in deployment env files.
  "E2E_PORT",
  "E2E_SERVER_PORT",
  "E2E_MEDIA_PORT",
  "E2E_AUTH_PORT",
  "E2E_SPEECH_PORT",
  "E2E_MESSAGE_PORT",
  "E2E_SMTP_PORT",
  "E2E_SMTP_HTTP_PORT",
  "E2E_POSTGRES_PORT",
  "E2E_APP_DATABASE_URL",
  "E2E_AUTH_DATABASE_URL",
  "E2E_MEDIA_DATABASE_URL",
  "E2E_MESSAGE_DATABASE_URL",
  "DEV_BIN_DIR",
  "VITE_CACHE_DIR",
  "AUTH_KEY_DIR",
  // Parent-local dev-server port; production uses Compose-owned
  // APP_SERVER_PORT and never reads APP_VITE_PORT.
  "APP_VITE_PORT",
  // Compose-owned container paths, runtime URLs, and shared public origin,
  // overridden by the dev runner.
  "PUBLIC_ORIGIN",
  "AUTH_SERVICE_URL",
  "MEDIA_DATA_DIR",
  "MEDIA_TMP_DIR",
  "MEDIA_SERVICE_URL",
  "MESSAGE_SERVICE_URL",
  "SPEECH_SERVICE_URL",
  "DATABASE_URL",
  "DATABASE_MAX_OPEN_CONNS",
  "DATABASE_MAX_IDLE_CONNS",
  "DATABASE_LOCK_MAX_CONNS",
  "AUTH_DATABASE_URL",
  "MEDIA_DATABASE_URL",
  "MESSAGE_DATABASE_URL",
]);

// Service-only keys that the shared local stack runner wires to a child
// process from that service's env file/shell. This exception is limited to
// scripts/local-stack.mjs; app code must never read these keys.
const DEV_RUNNER_SOURCE_ALLOW = new Set(["MESSAGE_CURSOR_KEY", "AUTH_JWKS_URL", "AUTH_ISSUER"]);

// Values consumed only by host lifecycle scripts, not by a service or by
// Compose interpolation. Keep this list explicit; an unused documented key is
// otherwise a sign of drift.
const SCRIPT_ONLY_KEYS = new Set([
  "BACKUP_DIR",
  "BACKUP_DRY_RUN",
  "BACKUP_MAX_BYTES",
  "BACKUP_PERIOD",
  "BACKUP_RETENTION_DAYS",
  "REMOTE_DEV_LOG_TAIL",
]);

const ENV_GRAMMAR_FIXTURE = "scripts/testdata/env-grammar.env";
const ENV_GRAMMAR_EXPECTED = "scripts/testdata/env-grammar.expected";

function readText(file) {
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, "utf8");
}

function relative(root, file) {
  return path.relative(root, file) || ".";
}

function isRecordedValueEmpty(raw) {
  let value = raw.trim();
  if (value === "" || value.startsWith("#")) return true;
  if (value.startsWith('"')) {
    const end = value.indexOf('"', 1);
    return end === -1 ? false : value.slice(1, end).trim() === "";
  }
  if (value.startsWith("'")) {
    const end = value.indexOf("'", 1);
    return end === -1 ? false : value.slice(1, end).trim() === "";
  }
  value = value.replace(/\s+#.*$/, "").trim();
  return value === "";
}

/**
 * Parse an example file, preserving both active and commented assignments.
 * An optional `export` prefix is accepted because the runtime shell loader
 * accepts it.
 * @param {string} contents
 * @returns {{active: Map<string, string>, documented: Map<string, string[]>}}
 */
export function parseExample(contents) {
  const active = new Map();
  const documented = new Map();
  for (const rawLine of contents.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    const match = line.match(/^\s*(#)?\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!match) continue;
    const commented = Boolean(match[1]);
    const key = match[2];
    const value = match[3] ?? "";
    const entries = documented.get(key) ?? [];
    entries.push(value);
    documented.set(key, entries);
    if (!commented) {
      active.set(key, value);
    }
  }
  return { active, documented };
}

// Full-line comments only. An inline comment that happens to contain a
// reference is still counted; these extractors are a cheap heuristic for
// configuration sources, not a language parser.
function isSlashCommentLine(line) {
  const trimmed = line.trimStart();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("*/")
  );
}

/**
 * Extract uppercase env-key string literals from a Go config file. Only lines
 * that call the known env helpers are considered, so error strings are ignored.
 * Full-line comments are skipped; the helper is a source heuristic, not a Go
 * parser.
 * @param {string} contents
 * @returns {string[]}
 */
export function extractGoEnvKeys(contents) {
  const keys = new Set();
  for (const line of contents.split("\n")) {
    if (isSlashCommentLine(line)) continue;
    if (!/\b[A-Za-z0-9_]*[Ee]nv[A-Za-z0-9_]*\s*\(/.test(line)) {
      continue;
    }
    for (const match of line.matchAll(/"([A-Z][A-Z0-9_]{2,})"/g)) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort((a, b) => a.localeCompare(b));
}

/**
 * Extract static process.env keys from JavaScript/TypeScript source.
 * Dynamic access such as process.env[name] is intentionally not guessed.
 * Full-line comments are skipped; an inline commented-out read is still
 * counted because the extractor does not parse JavaScript strings.
 * @param {string} contents
 * @returns {string[]}
 */
export function extractJsEnvKeys(contents) {
  const keys = new Set();
  for (const line of contents.split("\n")) {
    if (isSlashCommentLine(line)) continue;
    for (const match of line.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
      keys.add(match[1]);
    }
    for (const match of line.matchAll(/process\.env\[["']([A-Z][A-Z0-9_]*)["']\]/g)) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort((a, b) => a.localeCompare(b));
}

/**
 * Extract `${VAR...}` interpolation names from a Compose file. Full-line YAML
 * comments are skipped; an inline commented-out interpolation is still counted.
 * @param {string} contents
 * @returns {string[]}
 */
export function extractComposeVars(contents) {
  const vars = new Set();
  for (const line of contents.split("\n")) {
    if (line.trimStart().startsWith("#")) continue;
    for (const match of line.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)([^}]*)\}/g)) {
      vars.add(match[1]);
    }
  }
  return [...vars].sort((a, b) => a.localeCompare(b));
}

const DURATION_UNIT_MS = {
  ns: 1 / 1_000_000,
  us: 1 / 1_000,
  µs: 1 / 1_000,
  μs: 1 / 1_000,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

function parseGoDurationMilliseconds(raw) {
  const value = String(raw ?? "").trim();
  if (value === "") return null;
  let offset = 0;
  let total = 0;
  const pattern = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|s|m|h)/gy;
  let match;
  while ((match = pattern.exec(value)) !== null) {
    total += Number(match[1]) * DURATION_UNIT_MS[match[2]];
    offset = pattern.lastIndex;
  }
  return offset === value.length ? total : null;
}

function parseGoTimeoutConstantMilliseconds(source, constant) {
  const match = source.match(new RegExp(`\\b${constant}\\s*=\\s*([^\\n]+)`));
  if (!match) return null;
  const expr = match[1].trim();
  const multiplied = expr.match(
    /^(\d+)\s*\*\s*time\.(Nanosecond|Microsecond|Millisecond|Second|Minute|Hour)$/,
  );
  if (multiplied) {
    const unitMs = {
      Nanosecond: 1 / 1_000_000,
      Microsecond: 1 / 1_000,
      Millisecond: 1,
      Second: 1_000,
      Minute: 60_000,
      Hour: 3_600_000,
    };
    return Number(multiplied[1]) * unitMs[multiplied[2]];
  }
  const duration = expr.match(/^time\.ParseDuration\("([^"]+)"\)$/);
  return duration ? parseGoDurationMilliseconds(duration[1]) : null;
}

function parseGoIntConstant(source, constant) {
  const match = source.match(new RegExp(`\\b${constant}\\s*=\\s*(\\d+)\\b`));
  return match ? Number(match[1]) : null;
}

export function checkAppDefaultDrift(root, errors) {
  const source = readText(path.join(root, "server/internal/config/config.go"));
  if (source === null) {
    addIssue(errors, "app defaults: missing server/internal/config/config.go");
    return;
  }
  const parentExample = readText(path.join(root, ".env.example"));
  const toolkitExample = readText(path.join(root, "web-deploy-env/deploy/compose/.env.example"));
  const durationDefaults = [
    ["APP_HTTP_READ_HEADER_TIMEOUT", "DefaultHTTPReadHeaderTimeout", parentExample, ".env.example"],
    ["APP_HTTP_READ_TIMEOUT", "DefaultHTTPReadTimeout", parentExample, ".env.example"],
    ["APP_HTTP_WRITE_TIMEOUT", "DefaultHTTPWriteTimeout", parentExample, ".env.example"],
    ["APP_HTTP_IDLE_TIMEOUT", "DefaultHTTPIdleTimeout", parentExample, ".env.example"],
    ["MEDIA_UPLOAD_TIMEOUT", "DefaultMediaUploadTimeout", parentExample, ".env.example"],
  ];
  for (const [key, constant, example, exampleName] of durationDefaults) {
    const expected = parseGoTimeoutConstantMilliseconds(source, constant);
    const documented = example === null ? null : parseExample(example).documented.get(key);
    const documentedValue = documented?.at(-1)?.trim().split(/\s+/)[0] ?? "";
    const actual = parseGoDurationMilliseconds(documentedValue);
    if (expected === null) {
      addIssue(errors, `app defaults: could not parse ${constant} from config.go`);
    } else if (actual === null) {
      addIssue(errors, `app defaults: ${key} is not documented with a duration in ${exampleName}`);
    } else if (actual !== expected) {
      addIssue(
        errors,
        `app defaults: ${key}=${documentedValue} in ${exampleName} does not match ${constant} (${expected}ms)`,
      );
    }
  }
  const intDefaults = [
    [
      "MEDIA_UPLOAD_CAPABILITIES_PER_USER",
      "DefaultMediaUploadCapabilitiesPerUser",
      parentExample,
      ".env.example",
    ],
    ["MEDIA_UPLOAD_WINDOW_MS", "DefaultMediaUploadWindowMillis", parentExample, ".env.example"],
    ["MEDIA_UPLOAD_MAX_PARALLEL", "DefaultMediaUploadMaxParallel", parentExample, ".env.example"],
  ];
  for (const [key, constant, example, exampleName] of intDefaults) {
    const expected = parseGoIntConstant(source, constant);
    const documented = example === null ? null : parseExample(example).documented.get(key);
    const documentedValue = documented?.at(-1)?.trim().split(/\s+/)[0] ?? "";
    const actual = /^\d+$/.test(documentedValue) ? Number(documentedValue) : null;
    if (expected === null) {
      addIssue(errors, `app defaults: could not parse ${constant} from config.go`);
    } else if (actual === null) {
      addIssue(errors, `app defaults: ${key} is not documented with an integer in ${exampleName}`);
    } else if (actual !== expected) {
      addIssue(
        errors,
        `app defaults: ${key}=${documentedValue} in ${exampleName} does not match ${constant} (${expected})`,
      );
    }
  }
  if (toolkitExample === null) {
    addIssue(errors, "app defaults: missing web-deploy-env/deploy/compose/.env.example");
  } else {
    const expected = parseGoIntConstant(source, "DefaultMessageContentMaxKeys");
    const documented = parseExample(toolkitExample).documented.get("MESSAGE_CONTENT_MAX_KEYS");
    const documentedValue = documented?.at(-1)?.trim().split(/\s+/)[0] ?? "";
    const actual = /^\d+$/.test(documentedValue) ? Number(documentedValue) : null;
    if (expected === null) {
      addIssue(errors, "app defaults: could not parse DefaultMessageContentMaxKeys from config.go");
    } else if (actual !== expected) {
      addIssue(
        errors,
        `app defaults: MESSAGE_CONTENT_MAX_KEYS=${documentedValue} in web-deploy-env/deploy/compose/.env.example does not match DefaultMessageContentMaxKeys (${expected})`,
      );
    }
  }
}

export function composeForwardsOnlyToApp(compose, key) {
  const matches = [
    ...compose.matchAll(new RegExp(`^[ \\t]*-?[ \\t]*"?${key}=\\$\\{${key}:-\\}"?$`, "gm")),
  ];
  if (matches.length !== 1 || matches[0]?.index === undefined) return false;
  const before = compose.slice(0, matches[0].index);
  const serviceHeaders = [...before.matchAll(/^  ([a-zA-Z0-9_-]+):$/gm)];
  return serviceHeaders.at(-1)?.[1] === "app";
}

export function checkKeyRingConfiguration(root, errors) {
  const keys = ["MESSAGE_CONTENT_PREVIOUS_KEYS", "MESSAGE_CONTENT_MAX_KEYS"];
  const source = readText(path.join(root, "server/internal/config/config.go")) ?? "";
  const defaultMaxKeys = parseGoIntConstant(source, "DefaultMessageContentMaxKeys");
  const toolkitExample = readText(path.join(root, "web-deploy-env/deploy/compose/.env.example"));
  if (toolkitExample !== null) {
    const documented = parseExample(toolkitExample).documented;
    for (const key of keys) {
      if (!documented.has(key)) {
        addIssue(
          errors,
          `key ring: ${key} is not documented in web-deploy-env/deploy/compose/.env.example`,
        );
      }
    }
  }
  const compose = readPrimaryComposeBundle(root) ?? "";
  const catalogPath = path.join(root, "web-deploy-env/deploy/service-catalog.json");
  let catalog = null;
  if (fs.existsSync(catalogPath)) {
    try {
      catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    } catch {
      catalog = null;
    }
  }
  const selection = catalog ? loadCatalogSelection(root) : null;
  const renderedSelection =
    selection && selection.optional !== null ? selectionYamlFor(root, selection) : null;
  for (const key of keys) {
    if (catalog) {
      const targets = catalog?.wiring?.[key]?.selectionTargets ?? {};
      const targetNames = Object.keys(targets).sort();
      if (targetNames.length !== 1 || targetNames[0] !== "app") {
        addIssue(errors, `catalog wiring.${key}.selectionTargets must target only the app service`);
      }
      const staticState = composeForwardsKeyOnlyToApp(compose, key);
      if (staticState === "invalid") {
        addIssue(errors, `primary Compose: ${key} must not be forwarded to a non-app service`);
      }
      if (renderedSelection !== null) {
        const selected = new Set(selection.optional);
        if (selected.has("message")) {
          if (composeForwardsKeyOnlyToApp(renderedSelection, key) !== "app") {
            addIssue(
              errors,
              `generated Compose selection: ${key} must be forwarded once to the app service when message is selected`,
            );
          }
        } else if (composeForwardsKeyOnlyToApp(renderedSelection, key) !== "absent") {
          addIssue(
            errors,
            `generated Compose selection: ${key} must not be forwarded when message is not selected`,
          );
        }
      }
    } else if (!composeForwardsOnlyToApp(compose, key)) {
      addIssue(
        errors,
        `primary Compose: ${key} must be forwarded exactly once and only to the app service`,
      );
    }
  }
  const parentExample = readText(path.join(root, ".env.example")) ?? "";
  for (const key of keys) {
    if (
      new RegExp(`^[ \\t]*(?:#)?[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=`, "m").test(parentExample)
    ) {
      addIssue(
        errors,
        `.env.example: ${key} must be documented only by pointer; toolkit .env.example owns its assignment comment`,
      );
    }
  }
  const forbiddenExamples = [
    "web-deploy-env/deploy/compose/.env.app.example",
    "web-deploy-env/deploy/compose/.env.seed.example",
    "web-deploy-env/deploy/compose/.env.media.example",
    "web-deploy-env/deploy/compose/.env.auth.example",
    "web-deploy-env/deploy/compose/.env.speech.example",
    "web-deploy-env/deploy/compose/.env.message.example",
    ".env.seed.example",
  ];
  for (const file of forbiddenExamples) {
    const contents = readText(path.join(root, file));
    if (contents === null) continue;
    for (const key of keys) {
      if (new RegExp(`^[ \\t]*(?:#)?[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=`, "m").test(contents)) {
        addIssue(errors, `${file}: must not document or assign app-only ${key}`);
      }
    }
  }
  const forbiddenRealFiles = [
    ".env.app",
    ".env.seed",
    ".env.media",
    ".env.auth",
    ".env.speech",
    ".env.message",
    ".env.remote-dev",
  ];
  for (const file of forbiddenRealFiles) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) continue;
    const parsed = parseEnvFile(full);
    for (const key of keys) {
      if (Object.hasOwn(parsed, key)) {
        addIssue(errors, `${file}: app-only ${key} must live only in .env; remove it from ${file}`);
      }
    }
  }

  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) return;
  const envValues = parseEnvFile(envPath);
  const previousRaw = envValues.MESSAGE_CONTENT_PREVIOUS_KEYS ?? "";
  const maxRaw = (envValues.MESSAGE_CONTENT_MAX_KEYS ?? "").trim();
  let maxKeys = defaultMaxKeys;
  if (maxRaw !== "") {
    if (!/^\d+$/.test(maxRaw) || Number(maxRaw) < 1) {
      addIssue(errors, ".env: MESSAGE_CONTENT_MAX_KEYS must be a positive integer");
      maxKeys = null;
    } else {
      maxKeys = Number(maxRaw);
    }
  }
  const active = envValues.MESSAGE_CONTENT_KEY ?? "";
  const trimmedPrevious = previousRaw.trim();
  if (trimmedPrevious === "") return;
  if (
    trimmedPrevious.endsWith(",") ||
    trimmedPrevious.startsWith(",") ||
    trimmedPrevious.includes(",,")
  ) {
    addIssue(errors, ".env: MESSAGE_CONTENT_PREVIOUS_KEYS must not contain empty segments");
    return;
  }
  const previous = trimmedPrevious.split(",").map((part) => part.trim());
  const seen = new Set();
  if (active !== "") seen.add(active);
  for (const key of previous) {
    if (!/^[0-9a-f]{64}$/.test(key)) {
      addIssue(
        errors,
        ".env: MESSAGE_CONTENT_PREVIOUS_KEYS must contain only 64 lowercase hex keys",
      );
      return;
    }
    if (seen.has(key)) {
      addIssue(errors, ".env: MESSAGE_CONTENT_PREVIOUS_KEYS must not duplicate a key");
      return;
    }
    seen.add(key);
  }
  if (maxKeys !== null && 1 + previous.length > maxKeys) {
    addIssue(
      errors,
      `.env: managed content key ring has ${1 + previous.length} keys, exceeding MESSAGE_CONTENT_MAX_KEYS (${maxKeys})`,
    );
  }
}

function walkFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".cache") continue;
      files.push(...walkFiles(file, predicate));
    } else if (predicate(file)) {
      files.push(file);
    }
  }
  return files;
}

function isProductionJs(file) {
  return (file.endsWith(".ts") || file.endsWith(".mjs")) && !file.endsWith(".test.ts");
}

function addIssue(list, message) {
  list.push(message);
}

function loadCatalogSelection(root) {
  const catalogPath = path.join(root, "web-deploy-env/deploy/service-catalog.json");
  if (!fs.existsSync(catalogPath)) {
    return { catalog: null, optional: null, source: "no catalog" };
  }
  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  } catch (error) {
    return {
      catalog: null,
      optional: null,
      source: `invalid catalog: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const helper = path.join(root, "web-deploy-env/scripts/lib/compose_state.py");
  if (!fs.existsSync(path.join(root, "docker-compose.yml")) || !fs.existsSync(helper)) {
    const starter = Array.isArray(catalog?.selection?.starter) ? catalog.selection.starter : [];
    return {
      catalog,
      optional: [...starter].sort((a, b) => a.localeCompare(b)),
      source: "catalog selection.starter (Compose root unavailable)",
    };
  }
  try {
    const out = execFileSync(
      "python3",
      [helper, "selected-optional", root, path.join(root, "web-deploy-env")],
      { cwd: root, encoding: "utf8" },
    );
    const optional = out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    return { catalog, optional, source: "Compose root include selection" };
  } catch (error) {
    return {
      catalog,
      optional: null,
      source: `Compose root selection invalid: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function selectionYamlFor(root, selection) {
  if (!selection.catalog || selection.optional === null) return null;
  const helper = path.join(root, "web-deploy-env/scripts/lib/compose_state.py");
  if (!fs.existsSync(helper)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "config-check-selection-"));
  try {
    const target = path.join(dir, "selection.yml");
    execFileSync(
      "python3",
      [helper, "emit-selection", root, path.join(root, "web-deploy-env"), target],
      { cwd: root, encoding: "utf8", stdio: "ignore" },
    );
    return fs.readFileSync(target, "utf8");
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function composeForwardsKeyOnlyToApp(compose, key) {
  const matches = [
    ...compose.matchAll(new RegExp(`^[ \\t]*-?[ \\t]*"?${key}=\\$\\{${key}:-\\}"?$`, "gm")),
  ];
  if (matches.length === 0) return "absent";
  if (matches.length !== 1 || matches[0]?.index === undefined) return "invalid";
  const before = compose.slice(0, matches[0].index);
  const serviceHeaders = [...before.matchAll(/^  ([a-zA-Z0-9_-]+):$/gm)];
  return serviceHeaders.at(-1)?.[1] === "app" ? "app" : "invalid";
}

function checkExampleShape(root, contract, errors) {
  const documented = new Set();
  const active = new Set();
  for (const example of contract.examples) {
    const file = path.join(root, example);
    const contents = readText(file);
    if (contents === null) {
      addIssue(errors, `${contract.name}: missing example ${example}`);
      continue;
    }
    const parsed = parseExample(contents);
    for (const key of parsed.documented.keys()) documented.add(key);
    for (const key of parsed.active.keys()) active.add(key);
    for (const [key, value] of parsed.active) {
      if (!isRecordedValueEmpty(value)) {
        addIssue(
          errors,
          `${example}: active assignment ${key} must be empty in a committed template`,
        );
      }
    }
  }

  for (const key of contract.required) {
    if (!documented.has(key)) {
      addIssue(
        errors,
        `${contract.name}: required key ${key} is not documented in ${contract.examples.join(" or ")}`,
      );
    } else if (!active.has(key)) {
      addIssue(
        errors,
        `${contract.name}: required key ${key} must be active and empty in ${contract.examples.join(" or ")}`,
      );
    }
  }
  return documented;
}

function checkRealFile(root, contract, documented, allowIncomplete, errors, warnings, selected) {
  const file = path.join(root, contract.real);
  const activeOptional =
    !contract.optionalService || !selected || selected.has(contract.optionalService);
  if (!fs.existsSync(file)) {
    if (contract.requiredFile && activeOptional && !allowIncomplete) {
      addIssue(
        errors,
        `${contract.name}: missing ${contract.real}; run the bootstrap/init command or pass --allow-incomplete`,
      );
    }
    return;
  }

  const parsed = parseEnvFile(file);
  for (const key of Object.keys(parsed)) {
    if (documented.has(key)) continue;
    const message = `${contract.name}: unknown key ${key} in ${contract.real}`;
    if (contract.strictUnknown) {
      addIssue(errors, message);
    } else {
      addIssue(warnings, message);
    }
  }
  if (contract.name !== ".env" && Object.hasOwn(parsed, "MESSAGE_CONTENT_KEY")) {
    addIssue(
      errors,
      `${contract.name}: MESSAGE_CONTENT_KEY must live only in .env (server-only app content key); remove it from ${contract.real}`,
    );
  }

  if (!allowIncomplete && activeOptional) {
    for (const key of contract.required) {
      if (!Object.hasOwn(parsed, key) || parsed[key] === "") {
        addIssue(
          errors,
          `${contract.name}: required key ${key} is missing or empty in ${contract.real}`,
        );
      }
    }
  }

  const mode = fs.statSync(file).mode & 0o777;
  if (mode !== 0o600) {
    addIssue(
      errors,
      `${contract.name}: ${contract.real} has mode ${mode.toString(8)}; real env files must be 600`,
    );
  }

  try {
    execFileSync("git", ["check-ignore", "-q", contract.real], {
      cwd: root,
      stdio: "ignore",
    });
  } catch (error) {
    if (error && typeof error === "object" && error.status === 1) {
      addIssue(errors, `${contract.name}: ${contract.real} is not ignored by Git`);
    } else {
      addIssue(
        warnings,
        `${contract.name}: could not verify Git ignore coverage for ${contract.real}`,
      );
    }
  }
}

function composeFilesFor(contract) {
  return contract.files ?? [contract.file];
}

function readComposeSource(root, contract) {
  const parts = [];
  for (const file of composeFilesFor(contract)) {
    const contents = readText(path.join(root, file));
    if (contents === null) return { contents: null, missing: file };
    parts.push(contents);
  }
  return { contents: parts.join("\n"), missing: null };
}

function readPrimaryComposeBundle(root) {
  const primary = COMPOSE_CONTRACTS.find((contract) => contract.name === "primary Compose");
  return readComposeSource(root, primary).contents;
}

function checkCompose(root, contract, errors) {
  const source = readComposeSource(root, contract);
  if (source.contents === null) {
    addIssue(errors, `${contract.name}: missing ${source.missing}`);
    return;
  }
  const example = readText(path.join(root, contract.example));
  if (example === null) {
    addIssue(errors, `${contract.name}: missing example ${contract.example}`);
    return;
  }
  const documented = new Set(parseExample(example).documented.keys());
  const allowed = new Set([...documented, ...contract.allow]);
  for (const variable of extractComposeVars(source.contents)) {
    if (!allowed.has(variable)) {
      addIssue(
        errors,
        `${contract.name}: interpolation variable ${variable} is not documented in ${contract.example} and is not an intentional exception`,
      );
    }
  }
}

function goSourceEntries(root, contract) {
  if (contract.dir) {
    const dir = path.join(root, contract.dir);
    if (!fs.existsSync(dir)) return [{ relativePath: contract.dir, contents: null }];
    return walkFiles(dir, (file) => file.endsWith(".go") && !file.endsWith("_test.go")).map(
      (file) => ({
        relativePath: relative(root, file),
        contents: fs.readFileSync(file, "utf8"),
      }),
    );
  }
  const contents = readText(path.join(root, contract.file));
  return [{ relativePath: contract.file, contents }];
}

function checkGoSource(root, contract, errors) {
  const entries = goSourceEntries(root, contract);
  const missing = entries.find((entry) => entry.contents === null);
  if (missing) {
    addIssue(errors, `${contract.name}: missing ${missing.relativePath}`);
    return;
  }
  const allowed = new Set(contract.allow);
  for (const example of contract.examples) {
    const exampleContents = readText(path.join(root, example));
    if (exampleContents === null) {
      addIssue(errors, `${contract.name}: missing example ${example}`);
      continue;
    }
    for (const key of parseExample(exampleContents).documented.keys()) allowed.add(key);
  }
  for (const entry of entries) {
    for (const key of extractGoEnvKeys(entry.contents)) {
      if (!allowed.has(key)) {
        addIssue(
          errors,
          `${contract.name}: ${key} is read by ${entry.relativePath} but is not documented in its examples and is not an intentional exception`,
        );
      }
    }
  }
}

function collectJsSourceKeys(root) {
  const files = [
    ...walkFiles(path.join(root, "client/src"), isProductionJs),
    path.join(root, "scripts/local-stack.mjs"),
    path.join(root, "client/vite.config.ts"),
    path.join(root, "playwright.config.ts"),
    path.join(root, "e2e/credentials.ts"),
  ].filter((file) => fs.existsSync(file));

  return files.map((file) => ({
    file,
    keys: extractJsEnvKeys(fs.readFileSync(file, "utf8")),
  }));
}

function checkJsSources(root, allowed, errors) {
  for (const { file, keys } of collectJsSourceKeys(root)) {
    const isDevRunner = relative(root, file) === "scripts/local-stack.mjs";
    for (const key of keys) {
      if (
        !allowed.has(key) &&
        !GLOBAL_SOURCE_ALLOW.has(key) &&
        !(isDevRunner && DEV_RUNNER_SOURCE_ALLOW.has(key))
      ) {
        addIssue(
          errors,
          `${relative(root, file)}: ${key} is read but is not documented in the app examples and is not an intentional exception`,
        );
      }
    }
  }
}

function parseShellEnv(root, fixture) {
  const script = [
    "set -euo pipefail",
    'source "$ROOT/web-deploy-env/scripts/lib/env.sh"',
    'while IFS= read -r line || [[ -n "$line" ]]; do',
    '  parse_env_line "$line" || continue',
    '  printf "%s\\t%s\\n" "$ENV_KEY" "$ENV_VALUE"',
    'done < "$FIXTURE"',
  ].join("\n");
  return execFileSync("bash", ["-c", script], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      ROOT: root,
      FIXTURE: fixture,
    },
  });
}

function parseTsv(contents) {
  const values = new Map();
  for (const line of contents.split("\n")) {
    if (line === "") continue;
    const index = line.indexOf("\t");
    if (index === -1) continue;
    values.set(line.slice(0, index), line.slice(index + 1));
  }
  return values;
}

function parseExpected(contents) {
  const values = new Map();
  for (const line of contents.split("\n")) {
    if (line === "") continue;
    const index = line.indexOf("=");
    if (index === -1) continue;
    values.set(line.slice(0, index), line.slice(index + 1));
  }
  return values;
}

function compareParsedMap(label, actual, expected, errors) {
  for (const [key, value] of expected) {
    if (actual.get(key) !== value) {
      addIssue(
        errors,
        `parser conformance: ${label} parser returned ${JSON.stringify(actual.get(key))} for ${key}, expected ${JSON.stringify(value)}`,
      );
    }
  }
  for (const key of actual.keys()) {
    if (!expected.has(key)) {
      addIssue(errors, `parser conformance: ${label} parser returned unexpected key ${key}`);
    }
  }
}

function checkParserConformance(root, errors, warnings) {
  const fixture = path.join(root, ENV_GRAMMAR_FIXTURE);
  const expectedFile = path.join(root, ENV_GRAMMAR_EXPECTED);
  const fixtureContents = readText(fixture);
  const expectedContents = readText(expectedFile);
  if (fixtureContents === null || expectedContents === null) {
    addIssue(
      errors,
      "parser conformance: missing scripts/testdata/env-grammar.env or env-grammar.expected",
    );
    return;
  }

  const expected = parseExpected(expectedContents);
  const nodeValues = new Map(Object.entries(parseEnvFile(fixture)));
  compareParsedMap("Node", nodeValues, expected, errors);

  try {
    const shellValues = parseTsv(parseShellEnv(root, fixture));
    compareParsedMap("shell", shellValues, expected, errors);
  } catch (error) {
    addIssue(
      warnings,
      `parser conformance: could not run the shell parser (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

/**
 * Run the full configuration contract check.
 * @param {{root?: string, allowIncomplete?: boolean}} [options]
 * @returns {{errors: string[], warnings: string[]}}
 */
export function checkConfiguration(options = {}) {
  const root = path.resolve(options.root ?? REPO_ROOT);
  const allowIncomplete = Boolean(options.allowIncomplete);
  const errors = [];
  const warnings = [];

  const documentedByContract = new Map();
  for (const contract of ENV_CONTRACTS) {
    documentedByContract.set(contract.name, checkExampleShape(root, contract, errors));
  }

  const selection = loadCatalogSelection(root);
  if (selection.catalog && selection.optional === null) {
    addIssue(errors, `Compose selection: ${selection.source}`);
  }
  const selectedOptional = selection.optional ? new Set(selection.optional) : null;
  for (const contract of ENV_CONTRACTS) {
    checkRealFile(
      root,
      contract,
      documentedByContract.get(contract.name),
      allowIncomplete,
      errors,
      warnings,
      selectedOptional,
    );
  }

  // The seed job loads .env.app then .env.seed. A duplicate key would shadow
  // the app value and split the configuration between the two processes.
  const appEnvPath = path.join(root, ".env.app");
  const seedEnvPath = path.join(root, ".env.seed");
  if (fs.existsSync(appEnvPath) && fs.existsSync(seedEnvPath)) {
    const appKeys = parseEnvFile(appEnvPath);
    const seedKeys = parseEnvFile(seedEnvPath);
    for (const key of Object.keys(seedKeys)) {
      if (Object.hasOwn(appKeys, key)) {
        addIssue(
          errors,
          `.env.seed: key ${key} is also defined in .env.app; seed-only keys must not be in both files`,
        );
      }
    }
  }

  // The app content key is generated in .env only and forwarded by Compose to
  // the app container alone. Missing/malformed fails closed outside
  // --allow-incomplete; any copy outside .env is always rejected above.
  const realEnvPath = path.join(root, ".env");
  if (fs.existsSync(realEnvPath)) {
    const envValues = parseEnvFile(realEnvPath);
    const contentKey = envValues.MESSAGE_CONTENT_KEY || "";
    if (contentKey !== "" && !/^[0-9a-f]{64}$/.test(contentKey)) {
      addIssue(
        errors,
        ".env: MESSAGE_CONTENT_KEY must be exactly 64 lowercase hex characters (32 bytes)",
      );
    } else if (contentKey === "" && !allowIncomplete) {
      addIssue(errors, ".env: required key MESSAGE_CONTENT_KEY is missing or empty in .env");
    }
  } else if (!allowIncomplete) {
    addIssue(
      errors,
      ".env: missing .env; run the bootstrap/init command or pass --allow-incomplete",
    );
  }

  // Redacted Compose key-isolation check: interpolation appears exactly once,
  // inside the app service block. Never prints Compose contents.
  const primaryCompose = readPrimaryComposeBundle(root);
  if (primaryCompose !== null) {
    const renderedSelection =
      selection && selection.optional !== null ? selectionYamlFor(root, selection) : null;
    if (selection.catalog) {
      const targets = selection.catalog?.wiring?.MESSAGE_CONTENT_KEY?.selectionTargets ?? {};
      const names = Object.keys(targets).sort();
      if (names.length !== 1 || names[0] !== "app") {
        addIssue(
          errors,
          "catalog wiring.MESSAGE_CONTENT_KEY.selectionTargets must target only the app service",
        );
      }
      if (composeForwardsKeyOnlyToApp(primaryCompose, "MESSAGE_CONTENT_KEY") === "invalid") {
        addIssue(
          errors,
          "primary Compose: MESSAGE_CONTENT_KEY must not be forwarded to a non-app service",
        );
      }
      if (renderedSelection !== null) {
        if (selectedOptional?.has("message")) {
          if (composeForwardsKeyOnlyToApp(renderedSelection, "MESSAGE_CONTENT_KEY") !== "app") {
            addIssue(
              errors,
              "generated Compose selection: MESSAGE_CONTENT_KEY must be forwarded once to the app service when message is selected",
            );
          }
        } else if (
          composeForwardsKeyOnlyToApp(renderedSelection, "MESSAGE_CONTENT_KEY") !== "absent"
        ) {
          addIssue(
            errors,
            "generated Compose selection: MESSAGE_CONTENT_KEY must not be forwarded when message is not selected",
          );
        }
      }
    } else if (composeForwardsOnlyToApp(primaryCompose, "MESSAGE_CONTENT_KEY")) {
      // Legacy/static root shape accepted by unit tests.
    } else if (composeForwardsKeyOnlyToApp(primaryCompose, "MESSAGE_CONTENT_KEY") !== "absent") {
      addIssue(
        errors,
        "primary Compose: MESSAGE_CONTENT_KEY must be forwarded exactly once and only to the app service",
      );
    }
  }
  for (const forbidden of [
    "web-deploy-env/deploy/compose/.env.app.example",
    "web-deploy-env/deploy/compose/.env.seed.example",
    "web-deploy-env/deploy/compose/.env.message.example",
  ]) {
    const contents = readText(path.join(root, forbidden));
    if (contents !== null && /MESSAGE_CONTENT_KEY/.test(contents)) {
      addIssue(
        errors,
        `${forbidden}: must not document or assign MESSAGE_CONTENT_KEY (app-only .env key)`,
      );
    }
  }

  checkAppDefaultDrift(root, errors);
  checkKeyRingConfiguration(root, errors);

  // Stale port names are a breaking configuration change (A8=A): every owner
  // uses APP_SERVER_PORT; reject PORT/APP_PORT assignments outright.
  for (const example of [
    "web-deploy-env/deploy/compose/.env.example",
    "web-deploy-env/deploy/compose/.env.app.example",
    ".env.example",
  ]) {
    const contents = readText(path.join(root, example));
    if (contents === null) continue;
    const { active, documented } = parseExample(contents);
    for (const stale of ["PORT", "APP_PORT"]) {
      if (active.has(stale) || documented.has(stale)) {
        addIssue(errors, `${example}: stale key ${stale} must be replaced by APP_SERVER_PORT`);
      }
    }
  }
  const caddyApp = path.join(root, "Caddyfile.app");
  if (!fs.existsSync(caddyApp)) {
    addIssue(errors, "parent Caddyfile.app is required; bootstrap never creates it");
  } else if (!/\bhandle\s+\/api\/\*/.test(readText(caddyApp) ?? "")) {
    addIssue(errors, "Caddyfile.app must route /api/* through the shared app_proxy snippet");
  }
  const toolkitCaddy = readText(path.join(root, "web-deploy-env/deploy/compose/Caddyfile")) ?? "";
  if (!/import\s+\/etc\/caddy\/Caddyfile\.app/.test(toolkitCaddy)) {
    addIssue(errors, "toolkit Caddyfile must import /etc/caddy/Caddyfile.app");
  }
  const composeText = readPrimaryComposeBundle(root) ?? "";
  if (!composeText.includes("./Caddyfile.app:/etc/caddy/Caddyfile.app:ro")) {
    addIssue(errors, "Compose must mount ./Caddyfile.app read-only at /etc/caddy/Caddyfile.app");
  }

  for (const contract of COMPOSE_CONTRACTS) {
    checkCompose(root, contract, errors);
  }
  for (const contract of SOURCE_CONTRACTS) {
    checkGoSource(root, contract, errors);
  }

  const appAllowed = new Set(
    SOURCE_CONTRACTS.find((contract) => contract.name === "app server")?.allow ?? [],
  );
  for (const example of [
    "web-deploy-env/deploy/compose/.env.example",
    "web-deploy-env/deploy/compose/.env.app.example",
    "web-deploy-env/deploy/compose/.env.seed.example",
    ".env.example",
    ".env.seed.example",
  ]) {
    const contents = readText(path.join(root, example));
    if (contents === null) {
      addIssue(errors, `app source: missing example ${example}`);
      continue;
    }
    for (const key of parseExample(contents).documented.keys()) appAllowed.add(key);
  }
  checkJsSources(root, appAllowed, errors);
  checkParserConformance(root, errors, warnings);

  const consumed = new Set(SCRIPT_ONLY_KEYS);
  for (const contract of COMPOSE_CONTRACTS) {
    for (const file of composeFilesFor(contract)) {
      const contents = readText(path.join(root, file));
      if (contents !== null) {
        for (const variable of extractComposeVars(contents)) consumed.add(variable);
      }
    }
  }
  for (const contract of SOURCE_CONTRACTS) {
    for (const entry of goSourceEntries(root, contract)) {
      if (entry.contents !== null) {
        for (const key of extractGoEnvKeys(entry.contents)) consumed.add(key);
      }
    }
  }
  for (const { keys } of collectJsSourceKeys(root)) {
    for (const key of keys) consumed.add(key);
  }
  if (selection.catalog) {
    for (const key of Object.keys(selection.catalog.wiring ?? {})) {
      // Wiring selection targets are service names, not env keys; the catalog key itself is consumed.
      consumed.add(key);
    }
    for (const entry of selection.catalog?.env?.generations ?? []) {
      if (entry?.key) consumed.add(entry.key);
    }
  }

  const documented = new Set();
  for (const keys of documentedByContract.values()) {
    for (const key of keys) documented.add(key);
  }
  for (const key of documented) {
    if (!consumed.has(key)) {
      addIssue(
        errors,
        `documented key ${key} is not consumed by Compose, a service, or an intentional script-only exception`,
      );
    }
  }

  return { errors, warnings, selection };
}

function main() {
  const allowIncomplete = process.argv.includes("--allow-incomplete");
  const { errors, warnings, selection } = checkConfiguration({ allowIncomplete });
  if (selection) {
    console.log(
      `Configuration selection: [${(selection.optional ?? []).join(", ")}] (${selection.source})`,
    );
  }
  for (const warning of warnings) {
    console.warn(`warning: ${warning}`);
  }
  for (const error of errors) {
    console.error(`error: ${error}`);
  }
  if (errors.length > 0) {
    console.error(
      `\nConfiguration check failed: ${errors.length} error(s), ${warnings.length} warning(s).`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`Configuration check passed: 0 errors, ${warnings.length} warning(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
