import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkAppDefaultDrift,
  checkKeyRingConfiguration,
  composeForwardsOnlyToApp,
} from "./config-check.mjs";

const tempDirs = [];
const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);
const KEY_C = "c".repeat(64);

function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "config-check-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeFile(root, relative, contents) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

function appRoot() {
  const root = tempRoot();
  writeFile(
    root,
    "server/internal/config/config.go",
    [
      "package config",
      "const (",
      "\tDefaultHTTPReadHeaderTimeout = 10 * time.Second",
      "\tDefaultHTTPReadTimeout = 45 * time.Second",
      "\tDefaultHTTPWriteTimeout = 4 * time.Minute",
      "\tDefaultHTTPIdleTimeout = 120 * time.Second",
      "\tDefaultMediaUploadTimeout = 10 * time.Minute",
      "\tDefaultMediaUploadCapabilitiesPerUser = 10",
      "\tDefaultMediaUploadWindowMillis = 60000",
      "\tDefaultMediaUploadMaxParallel = 3",
      "\tDefaultMessageContentMaxKeys = 4",
      ")",
    ].join("\n"),
  );
  writeFile(
    root,
    ".env.example",
    [
      "# APP_HTTP_READ_HEADER_TIMEOUT=10s",
      "# APP_HTTP_READ_TIMEOUT=45s",
      "# APP_HTTP_WRITE_TIMEOUT=4m",
      "# APP_HTTP_IDLE_TIMEOUT=120s",
      "# MEDIA_UPLOAD_TIMEOUT=10m",
      "# MEDIA_UPLOAD_CAPABILITIES_PER_USER=10",
      "# MEDIA_UPLOAD_WINDOW_MS=60000",
      "# MEDIA_UPLOAD_MAX_PARALLEL=3",
      "# MESSAGE_CONTENT_PREVIOUS_KEYS and MESSAGE_CONTENT_MAX_KEYS are documented in the toolkit template.",
    ].join("\n"),
  );
  writeFile(
    root,
    "web-deploy-env/deploy/compose/.env.example",
    ["# MESSAGE_CONTENT_PREVIOUS_KEYS=", "# MESSAGE_CONTENT_MAX_KEYS=4"].join("\n"),
  );
  return root;
}

function keyRingRoot() {
  const root = tempRoot();
  writeFile(
    root,
    "server/internal/config/config.go",
    "package config\nconst DefaultMessageContentMaxKeys = 4\n",
  );
  writeFile(
    root,
    "web-deploy-env/deploy/compose/.env.example",
    ["# MESSAGE_CONTENT_PREVIOUS_KEYS=", "# MESSAGE_CONTENT_MAX_KEYS=4"].join("\n"),
  );
  writeFile(
    root,
    "web-deploy-env/deploy/compose/docker-compose.yml",
    [
      "services:",
      "  app:",
      "    environment:",
      "      - MESSAGE_CONTENT_PREVIOUS_KEYS=${MESSAGE_CONTENT_PREVIOUS_KEYS:-}",
      "      - MESSAGE_CONTENT_MAX_KEYS=${MESSAGE_CONTENT_MAX_KEYS:-}",
      "  message:",
      "    environment:",
      "      - MESSAGE_API_TOKEN=${MESSAGE_API_TOKEN:-}",
    ].join("\n"),
  );
  for (const fragment of [
    "base.yml",
    "services/auth-keys.yml",
    "services/auth.yml",
    "services/media.yml",
    "services/message.yml",
    "services/seed.yml",
    "services/speech.yml",
  ]) {
    writeFile(root, `web-deploy-env/deploy/compose/${fragment}`, "# fragment\n");
  }
  writeFile(root, ".env.example", "# Pointer only; see toolkit template.\n");
  return root;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("config-check app default drift", () => {
  it("accepts examples that match the Go defaults", () => {
    const errors = [];
    checkAppDefaultDrift(appRoot(), errors);
    expect(errors).toEqual([]);
  });

  it("reports duration and key-ring default drift", () => {
    const root = appRoot();
    writeFile(
      root,
      ".env.example",
      [
        "# APP_HTTP_READ_HEADER_TIMEOUT=10s",
        "# APP_HTTP_READ_TIMEOUT=45s",
        "# APP_HTTP_WRITE_TIMEOUT=3m",
        "# APP_HTTP_IDLE_TIMEOUT=120s",
        "# MEDIA_UPLOAD_TIMEOUT=9m",
        "# MEDIA_UPLOAD_CAPABILITIES_PER_USER=10",
        "# MEDIA_UPLOAD_WINDOW_MS=60000",
        "# MEDIA_UPLOAD_MAX_PARALLEL=4",
      ].join("\n"),
    );
    writeFile(root, "web-deploy-env/deploy/compose/.env.example", "# MESSAGE_CONTENT_MAX_KEYS=5\n");
    const errors = [];
    checkAppDefaultDrift(root, errors);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("APP_HTTP_WRITE_TIMEOUT=3m"),
        expect.stringContaining("MEDIA_UPLOAD_TIMEOUT=9m"),
        expect.stringContaining("MEDIA_UPLOAD_MAX_PARALLEL=4"),
        expect.stringContaining("MESSAGE_CONTENT_MAX_KEYS=5"),
      ]),
    );
  });

  it("reports missing or malformed duration and integer documentation", () => {
    const root = appRoot();
    writeFile(
      root,
      ".env.example",
      [
        "# APP_HTTP_READ_TIMEOUT=not-a-duration",
        "# MEDIA_UPLOAD_CAPABILITIES_PER_USER=ten",
        "# MEDIA_UPLOAD_WINDOW_MS=60000",
        "# MEDIA_UPLOAD_MAX_PARALLEL=3",
      ].join("\n"),
    );
    const errors = [];
    checkAppDefaultDrift(root, errors);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("APP_HTTP_READ_TIMEOUT is not documented with a duration"),
        expect.stringContaining("APP_HTTP_READ_HEADER_TIMEOUT"),
        expect.stringContaining(
          "MEDIA_UPLOAD_CAPABILITIES_PER_USER is not documented with an integer",
        ),
      ]),
    );
  });
});

describe("config-check key ring contract", () => {
  it("accepts documented, app-only forwarding and a valid configured ring", () => {
    const root = keyRingRoot();
    writeFile(
      root,
      ".env",
      [
        `MESSAGE_CONTENT_KEY=${KEY_A}`,
        `MESSAGE_CONTENT_PREVIOUS_KEYS=${KEY_B}, ${KEY_C}`,
        "MESSAGE_CONTENT_MAX_KEYS=4",
      ].join("\n"),
    );
    const errors = [];
    checkKeyRingConfiguration(root, errors);
    expect(errors).toEqual([]);
  });

  it("requires key-ring comments in the toolkit example and app-only Compose forwarding", () => {
    const root = keyRingRoot();
    writeFile(root, "web-deploy-env/deploy/compose/.env.example", "# unrelated\n");
    writeFile(
      root,
      "web-deploy-env/deploy/compose/docker-compose.yml",
      [
        "services:",
        "  app:",
        "    environment:",
        "      - MESSAGE_API_TOKEN=${MESSAGE_API_TOKEN:-}",
        "  message:",
        "    environment:",
        "      - MESSAGE_CONTENT_PREVIOUS_KEYS=${MESSAGE_CONTENT_PREVIOUS_KEYS:-}",
        "      - MESSAGE_CONTENT_MAX_KEYS=${MESSAGE_CONTENT_MAX_KEYS:-}",
      ].join("\n"),
    );
    const errors = [];
    checkKeyRingConfiguration(root, errors);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("MESSAGE_CONTENT_PREVIOUS_KEYS is not documented"),
        expect.stringContaining("MESSAGE_CONTENT_MAX_KEYS is not documented"),
        expect.stringContaining("MESSAGE_CONTENT_PREVIOUS_KEYS must be forwarded exactly once"),
        expect.stringContaining("MESSAGE_CONTENT_MAX_KEYS must be forwarded exactly once"),
      ]),
    );
  });

  it("rejects key-ring documentation outside the toolkit template", () => {
    const root = keyRingRoot();
    writeFile(root, ".env.example", "# MESSAGE_CONTENT_MAX_KEYS=4\n");
    writeFile(
      root,
      "web-deploy-env/deploy/compose/.env.seed.example",
      "MESSAGE_CONTENT_PREVIOUS_KEYS=\n",
    );
    writeFile(root, ".env.seed", `MESSAGE_CONTENT_MAX_KEYS=4\n`);
    const errors = [];
    checkKeyRingConfiguration(root, errors);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          ".env.example: MESSAGE_CONTENT_MAX_KEYS must be documented only by pointer",
        ),
        expect.stringContaining(".env.seed.example: must not document or assign app-only"),
        expect.stringContaining(
          ".env.seed: app-only MESSAGE_CONTENT_MAX_KEYS must live only in .env",
        ),
      ]),
    );
  });

  it.each([
    ["positive integer max", "MESSAGE_CONTENT_MAX_KEYS=0\n", "must be a positive integer"],
    [
      "empty previous segment",
      `MESSAGE_CONTENT_KEY=${KEY_A}\nMESSAGE_CONTENT_PREVIOUS_KEYS=${KEY_B},\n`,
      "must not contain empty segments",
    ],
    [
      "malformed previous key",
      `MESSAGE_CONTENT_KEY=${KEY_A}\nMESSAGE_CONTENT_PREVIOUS_KEYS=${"A".repeat(64)}\n`,
      "must contain only 64 lowercase hex keys",
    ],
    [
      "duplicate active key",
      `MESSAGE_CONTENT_KEY=${KEY_A}\nMESSAGE_CONTENT_PREVIOUS_KEYS=${KEY_A}\n`,
      "must not duplicate a key",
    ],
    [
      "over-limit ring",
      `MESSAGE_CONTENT_KEY=${KEY_A}\nMESSAGE_CONTENT_PREVIOUS_KEYS=${KEY_B},${KEY_C}\nMESSAGE_CONTENT_MAX_KEYS=2\n`,
      "exceeding MESSAGE_CONTENT_MAX_KEYS (2)",
    ],
  ])("reports invalid .env ring: %s", (_name, envContents, expected) => {
    const root = keyRingRoot();
    writeFile(root, ".env", envContents);
    const errors = [];
    checkKeyRingConfiguration(root, errors);
    expect(errors).toEqual(expect.arrayContaining([expect.stringContaining(expected)]));
  });

  it("checks single app-service Compose interpolation", () => {
    const key = "MESSAGE_CONTENT_MAX_KEYS";
    const app = `services:\n  app:\n    environment:\n      - ${key}=\${${key}:-}\n`;
    const message = `services:\n  message:\n    environment:\n      - ${key}=\${${key}:-}\n`;
    expect(composeForwardsOnlyToApp(app, key)).toBe(true);
    expect(composeForwardsOnlyToApp(message, key)).toBe(false);
    expect(composeForwardsOnlyToApp(`${app}      - ${key}=\${${key}:-}\n`, key)).toBe(false);
    expect(
      composeForwardsOnlyToApp(
        `services:\n  app:\n    environment:\n      - ${key}=\${${key}}\n`,
        key,
      ),
    ).toBe(false);
  });
});
