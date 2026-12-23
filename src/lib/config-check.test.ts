import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkConfiguration,
  extractComposeVars,
  extractGoEnvKeys,
  extractJsEnvKeys,
  parseExample,
} from "../../scripts/config-check.mjs";
import { parseEnvFile } from "../../scripts/env.mjs";

const fixture = path.resolve("scripts/testdata/env-grammar.env");

describe("parseExample", () => {
  it("separates active and commented assignments", () => {
    const parsed = parseExample(
      [
        "# comment",
        "REQUIRED=",
        "# OPTIONAL=default",
        "ACTIVE=value",
        "# GENERATED=<openssl rand -hex 32>",
      ].join("\n"),
    );

    expect(Object.fromEntries(parsed.active)).toEqual({
      REQUIRED: "",
      ACTIVE: "value",
    });
    expect([...parsed.documented.keys()]).toEqual([
      "REQUIRED",
      "OPTIONAL",
      "ACTIVE",
      "GENERATED",
    ]);
  });

  it("accepts an export prefix", () => {
    const parsed = parseExample(
      [
        "export EXPORTED=value",
        "# export GENERATED=<openssl rand -hex 32>",
      ].join("\n"),
    );

    expect(Object.fromEntries(parsed.active)).toEqual({ EXPORTED: "value" });
    expect([...parsed.documented.keys()]).toEqual(["EXPORTED", "GENERATED"]);
  });
});

describe("extractGoEnvKeys", () => {
  it("reads helper call keys and ignores error strings", () => {
    const keys = extractGoEnvKeys(
      [
        'port, err := intEnv(getenv, "AUTH_PORT", 8082)',
        'host := stringEnv(getenv, "AUTH_HOST", "0.0.0.0")',
        'apiToken := strings.TrimSpace(getenv("AUTH_API_TOKEN"))',
        'return fmt.Errorf("AUTH_PORT must be a positive integer")',
        '// port := intEnv(getenv, "IGNORED_PORT", 1)',
        '/* host := stringEnv(getenv, "IGNORED_HOST", "") */',
      ].join("\n"),
    );

    expect(keys).toEqual(["AUTH_API_TOKEN", "AUTH_HOST", "AUTH_PORT"]);
  });
});

describe("extractJsEnvKeys", () => {
  it("reads dot and bracket access and skips full-line comments", () => {
    const keys = extractJsEnvKeys(
      [
        "const a = process.env.ADMIN_USERNAME;",
        'const b = process.env["MEDIA_API_TOKEN"];',
        "const c = process.env[name];",
        "// const d = process.env.IGNORED_DOT;",
        "/* const e = process.env.IGNORED_BLOCK; */",
      ].join("\n"),
    );

    expect(keys).toEqual(["ADMIN_USERNAME", "MEDIA_API_TOKEN"]);
  });
});

describe("message service fixtures", () => {
  it("extracts MESSAGE_* reads from the representative source fixture", () => {
    const keys = extractGoEnvKeys(
      readFileSync(path.resolve("scripts/testdata/message-source.go"), "utf8"),
    );

    expect(keys).toEqual([
      "LOG_LEVEL",
      "MESSAGE_API_TOKEN",
      "MESSAGE_PORT",
      "MESSAGE_RATE_LIMIT_SEND",
      "MESSAGE_SMTP_FROM",
      "MESSAGE_SMTP_HOST",
      "MESSAGE_SMTP_PORT",
      "MESSAGE_SMTP_TLS",
      "PUBLIC_ORIGIN",
    ]);
  });
});

describe("extractComposeVars", () => {
  it("reads braced interpolation names and skips full-line comments", () => {
    const vars = extractComposeVars(
      [
        'name: "${DEPLOYMENT_NAME:?required}"',
        'image: "${IMAGE_REGISTRY:-local}/app:latest"',
        "port: ${PORT:-3000}",
        '# legacy: "${IGNORED_VAR}"',
      ].join("\n"),
    );

    expect(vars).toEqual(["DEPLOYMENT_NAME", "IMAGE_REGISTRY", "PORT"]);
  });
});

describe("parser conformance fixture", () => {
  it("matches the shared expected values", () => {
    const expected = readFileSync("scripts/testdata/env-grammar.expected", "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      });

    expect(Object.fromEntries(Object.entries(parseEnvFile(fixture)))).toEqual(
      Object.fromEntries(expected),
    );
  });
});

describe("checkConfiguration", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "config-check-"));
    writeFixture(root, ".env.example", "");
    writeFixture(
      root,
      "web-deploy-env/templates/.env.example",
      "# MESSAGE_CONTENT_KEY=<openssl rand -hex 32>\nDOMAIN=\nTUNNEL_TOKEN=\n# MESSAGE_API_TOKEN=\n",
    );
    writeFixture(
      root,
      "web-deploy-env/templates/.env.app.example",
      "# app runtime keys are appended from the parent example\n",
    );
    writeFixture(
      root,
      "web-deploy-env/templates/.env.seed.example",
      "# seed-only keys are appended from the parent example\n",
    );
    writeFixture(
      root,
      ".env.seed.example",
      "ADMIN_USERNAME=\nADMIN_PASSWORD=\n# ADMIN_NAME=Admin\n",
    );
    writeFixture(root, "web-deploy-env/templates/.env.media.example", "");
    writeFixture(root, "web-deploy-env/templates/.env.auth.example", "");
    writeFixture(root, "web-deploy-env/templates/.env.speech.example", "");
    writeFixture(
      root,
      "web-deploy-env/templates/.env.message.example",
      [
        "# LOG_LEVEL=info",
        "# MESSAGE_SMTP_HOST=smtp.example.com",
        "# MESSAGE_SMTP_PORT=587",
        "# MESSAGE_SMTP_FROM=noreply@example.com",
        "# MESSAGE_SMTP_TLS=starttls",
        "# MESSAGE_PORT=8084",
        "# MESSAGE_RATE_LIMIT_SEND=30",
        "# MESSAGE_API_TOKEN=",
        "",
      ].join("\n"),
    );
    writeFixture(
      root,
      "src/initial-admin.ts",
      [
        "process.env.ADMIN_USERNAME;",
        "process.env.ADMIN_PASSWORD;",
        "process.env.ADMIN_NAME;",
        "",
      ].join("\n"),
    );
    writeFixture(
      root,
      "agent-dev-env/remote-dev/.env.remote-dev.example",
      [
        "REMOTE_DEV_DOMAIN=",
        "REMOTE_DEV_TUNNEL_TOKEN=",
        "REMOTE_DEV_USERNAME=",
        "REMOTE_DEV_PASSWORD=",
        "",
      ].join("\n"),
    );
    writeFixture(
      root,
      "web-deploy-env/templates/docker-compose.yml",
      [
        "services:",
        "  app:",
        "    environment:",
        '      DOMAIN: "${DOMAIN}"',
        "      TUNNEL_TOKEN: \"${TUNNEL_TOKEN}\"",
        "      - MESSAGE_CONTENT_KEY=${MESSAGE_CONTENT_KEY:-}",
        "",
      ].join("\n"),
    );
    writeFixture(
      root,
      "agent-dev-env/remote-dev/docker-compose.yml",
      [
        "services:",
        "  remote-dev:",
        "    environment:",
        '      REMOTE_DEV_DOMAIN: "${REMOTE_DEV_DOMAIN}"',
        '      REMOTE_DEV_TUNNEL_TOKEN: "${REMOTE_DEV_TUNNEL_TOKEN}"',
        '      REMOTE_DEV_USERNAME: "${REMOTE_DEV_USERNAME}"',
        '      REMOTE_DEV_PASSWORD: "${REMOTE_DEV_PASSWORD}"',
        "",
      ].join("\n"),
    );
    for (const file of [
      "web-deploy-env/auth-server/internal/config/config.go",
      "web-deploy-env/media-server/internal/config/config.go",
      "web-deploy-env/speech-server/internal/config/config.go",
      "agent-dev-env/remote-dev/internal/config/config.go",
    ]) {
      writeFixture(root, file, "package config\n");
    }
    writeFixture(
      root,
      "web-deploy-env/message-server/internal/config/config.go",
      readFileSync(path.resolve("scripts/testdata/message-source.go"), "utf8"),
    );
    copyFixture(root, "scripts/testdata/env-grammar.env");
    copyFixture(root, "scripts/testdata/env-grammar.expected");
    copyFixture(root, "web-deploy-env/scripts/lib/env.sh");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("passes a consistent tree", () => {
    expect(checkConfiguration({ root, allowIncomplete: true })).toEqual({
      errors: [],
      warnings: [],
    });
  });

  it("accepts an exact 64-hex MESSAGE_CONTENT_KEY in .env only", () => {
    writeFixture(
      root,
      ".env",
      "DOMAIN=example.test\nTUNNEL_TOKEN=token\nMESSAGE_CONTENT_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n",
      0o600,
    );

    expect(errorsFor(root)).toEqual([]);
  });

  it("rejects a malformed MESSAGE_CONTENT_KEY in .env", () => {
    for (const value of [
      "0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef",
      "0123456789abcdef",
      "g123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ]) {
      writeFixture(
        root,
        ".env",
        `DOMAIN=example.test\nTUNNEL_TOKEN=token\nMESSAGE_CONTENT_KEY=${value}\n`,
        0o600,
      );
      expect(errorsFor(root)).toContain(
        ".env: MESSAGE_CONTENT_KEY must be exactly 64 lowercase hex characters (32 bytes)",
      );
    }
  });

  it("requires MESSAGE_CONTENT_KEY in .env when not allowing incomplete config", () => {
    writeFixture(
      root,
      ".env",
      "DOMAIN=example.test\nTUNNEL_TOKEN=token\n",
      0o600,
    );

    expect(checkConfiguration({ root, allowIncomplete: false }).errors).toContain(
      ".env: required key MESSAGE_CONTENT_KEY is missing or empty in .env",
    );
  });

  it("rejects MESSAGE_CONTENT_KEY outside .env", () => {
    writeFixture(
      root,
      ".env.media",
      "MESSAGE_CONTENT_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n",
      0o600,
    );
    expect(errorsFor(root)).toContain(
      ".env.media: MESSAGE_CONTENT_KEY must live only in .env (server-only app content key); remove it from .env.media",
    );

    writeFixture(
      root,
      ".env.app",
      "MESSAGE_CONTENT_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n",
      0o600,
    );
    expect(errorsFor(root)).toContain(
      ".env.app: MESSAGE_CONTENT_KEY must live only in .env (server-only app content key); remove it from .env.app",
    );
  });

  it("rejects MESSAGE_CONTENT_KEY documentation or assignment in service examples", () => {
    for (const file of [
      "web-deploy-env/templates/.env.app.example",
      "web-deploy-env/templates/.env.seed.example",
      "web-deploy-env/templates/.env.message.example",
    ]) {
      writeFixture(root, file, "# MESSAGE_CONTENT_KEY=secret\n");
      expect(errorsFor(root)).toContain(
        `${file}: must not document or assign MESSAGE_CONTENT_KEY (app-only .env key)`,
      );
    }
  });

  it("requires MESSAGE_CONTENT_KEY to be forwarded once and only to the app service", () => {
    writeFixture(
      root,
      "web-deploy-env/templates/docker-compose.yml",
      [
        "services:",
        "  app:",
        "    environment:",
        '      DOMAIN: "${DOMAIN}"',
        '      TUNNEL_TOKEN: "${TUNNEL_TOKEN}"',
        "      - MESSAGE_CONTENT_KEY=${MESSAGE_CONTENT_KEY:-}",
        "  message:",
        "    environment:",
        "      - MESSAGE_CONTENT_KEY=${MESSAGE_CONTENT_KEY:-}",
        "",
      ].join("\n"),
    );
    expect(errorsFor(root)).toContain(
      "primary Compose: MESSAGE_CONTENT_KEY must be forwarded exactly once and only to the app service",
    );

    writeFixture(
      root,
      "web-deploy-env/templates/docker-compose.yml",
      [
        "services:",
        "  app:",
        "    environment:",
        '      DOMAIN: "${DOMAIN}"',
        '      TUNNEL_TOKEN: "${TUNNEL_TOKEN}"',
        "  message:",
        "    environment:",
        "      - MESSAGE_CONTENT_KEY=${MESSAGE_CONTENT_KEY:-}",
        "",
      ].join("\n"),
    );
    expect(errorsFor(root)).toContain(
      "primary Compose: MESSAGE_CONTENT_KEY must be forwarded exactly once and only to the app service",
    );
  });

  it("rejects a non-empty active template value", () => {
    writeFixture(
      root,
      "web-deploy-env/templates/.env.example",
      "DOMAIN=example.com\nTUNNEL_TOKEN=\n",
    );

    expect(errorsFor(root)).toContain(
      "web-deploy-env/templates/.env.example: active assignment DOMAIN must be empty in a committed template",
    );
  });

  it("rejects a required key that is only documented in a comment", () => {
    writeFixture(
      root,
      "web-deploy-env/templates/.env.example",
      "# DOMAIN=\nTUNNEL_TOKEN=\n",
    );

    expect(errorsFor(root)).toContain(
      ".env: required key DOMAIN must be active and empty in web-deploy-env/templates/.env.example",
    );
  });

  it("rejects a first-admin key that is only documented in a comment", () => {
    writeFixture(
      root,
      "web-deploy-env/templates/.env.seed.example",
      "# ADMIN_USERNAME=\n# ADMIN_PASSWORD=\n",
    );
    writeFixture(
      root,
      ".env.seed.example",
      "# ADMIN_USERNAME=\n# ADMIN_PASSWORD=\n",
    );

    expect(errorsFor(root)).toContain(
      ".env.seed: required key ADMIN_USERNAME must be active and empty in web-deploy-env/templates/.env.seed.example or .env.seed.example",
    );
  });

  it("rejects an empty first-admin value in a configured .env.seed", () => {
    writeFixture(
      root,
      ".env.seed",
      "ADMIN_USERNAME=\nADMIN_PASSWORD=\n",
      0o600,
    );

    const result = checkConfiguration({ root, allowIncomplete: false });
    expect(result.errors).toContain(
      ".env.seed: required key ADMIN_USERNAME is missing or empty in .env.seed",
    );
  });

  it("rejects a seed-only key that is also defined in .env.app", () => {
    writeFixture(root, ".env.app", "ADMIN_USERNAME=admin\n", 0o600);
    writeFixture(
      root,
      ".env.seed",
      "ADMIN_USERNAME=admin\nADMIN_PASSWORD=test-password\n",
      0o600,
    );

    expect(errorsFor(root)).toContain(
      ".env.seed: key ADMIN_USERNAME is also defined in .env.app; seed-only keys must not be in both files",
    );
  });

  it("rejects an unknown key in a strict real env file", () => {
    writeFixture(root, ".env.media", "MEDIA_UNKNOWN=value\n", 0o600);

    expect(errorsFor(root)).toContain(
      ".env.media: unknown key MEDIA_UNKNOWN in .env.media",
    );
  });

  it("rejects an unknown key in .env.message", () => {
    writeFixture(root, ".env.message", "MESSAGE_UNKNOWN=value\n", 0o600);

    expect(errorsFor(root)).toContain(
      ".env.message: unknown key MESSAGE_UNKNOWN in .env.message",
    );
  });

  it("requires .env.message when a configured host is checked", () => {
    const result = checkConfiguration({ root, allowIncomplete: false });

    expect(result.errors).toContain(
      ".env.message: missing .env.message; run the bootstrap/init command or pass --allow-incomplete",
    );
  });

  it("accepts documented values in .env.message", () => {
    writeFixture(
      root,
      ".env.message",
      readFileSync(path.resolve("scripts/testdata/message.env"), "utf8"),
      0o600,
    );

    expect(errorsFor(root)).toEqual([]);
  });

  it("rejects an undocumented message service key", () => {
    writeFixture(
      root,
      "web-deploy-env/message-server/internal/config/config.go",
      'package config\n\nfunc load(getenv func(string) string) { _ = getenv("MESSAGE_UNKNOWN") }\n',
    );

    expect(errorsFor(root)).toContain(
      "message service: MESSAGE_UNKNOWN is read by web-deploy-env/message-server/internal/config/config.go but is not documented in its examples and is not an intentional exception",
    );
  });

  it("rejects a documented message key that no consumer reads", () => {
    appendFixture(
      root,
      "web-deploy-env/templates/.env.message.example",
      "# MESSAGE_ORPHAN=value\n",
    );

    expect(errorsFor(root)).toContain(
      "documented key MESSAGE_ORPHAN is not consumed by Compose, a service, or an intentional script-only exception",
    );
  });

  it("allows the dev runner to wire MESSAGE_CURSOR_KEY but not app sources", () => {
    writeFixture(root, "scripts/dev.mjs", "process.env.MESSAGE_CURSOR_KEY;\n");
    expect(errorsFor(root)).toEqual([]);

    writeFixture(root, "src/cursor-leak.ts", "process.env.MESSAGE_CURSOR_KEY;\n");
    expect(errorsFor(root)).toContain(
      "src/cursor-leak.ts: MESSAGE_CURSOR_KEY is read but is not documented in the app examples and is not an intentional exception",
    );
  });

  it("allows the Compose-owned message service URL in app sources", () => {
    writeFixture(
      root,
      "src/message-feature.ts",
      [
        "process.env.MESSAGE_SERVICE_URL;",
        "process.env.MESSAGE_API_TOKEN;",
        "",
      ].join("\n"),
    );

    expect(errorsFor(root)).toEqual([]);
  });

  it("allows the dev runner's message path overrides and Compose-owned PUBLIC_ORIGIN", () => {
    writeFixture(root, "src/app-origin.ts", "process.env.PUBLIC_ORIGIN;\n");
    writeFixture(
      root,
      "scripts/dev.mjs",
      "process.env.MESSAGE_DATA_DIR;\nprocess.env.MESSAGE_DB_PATH;\n",
    );

    expect(errorsFor(root)).toEqual([]);
  });

  it("rejects a removed media signing-secret keys with a removal instruction", () => {
    writeFixture(root, ".env.media", "MEDIA_SIGNING_SECRET=old\n", 0o600);

    expect(errorsFor(root)).toContain(
      ".env.media: MEDIA_SIGNING_SECRET is removed; delete it from .env.media. Media verifies auth-issued capabilities and has no signing secret.",
    );
  });

  it("rejects the removed MEDIA_POSTER_QUALITY key with a removal instruction", () => {
    writeFixture(root, ".env.media", "MEDIA_POSTER_QUALITY=80\n", 0o600);

    expect(errorsFor(root)).toContain(
      ".env.media: MEDIA_POSTER_QUALITY is removed; delete it from .env.media. Poster quality is a fixed code-owned preset; use MEDIA_POSTER_WIDTH and MEDIA_POSTER_SEEK_MS instead.",
    );
  });

  it("only warns about an unknown key in a non-strict env file", () => {
    writeFixture(root, ".env.app", "APP_UNKNOWN=value\n", 0o600);

    const result = checkConfiguration({ root, allowIncomplete: true });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toContain(
      ".env.app: unknown key APP_UNKNOWN in .env.app",
    );
  });

  it("rejects a real env file with the wrong mode", () => {
    writeFixture(root, ".env.media", "", 0o644);

    expect(errorsFor(root)).toContain(
      ".env.media: .env.media has mode 644; real env files must be 600",
    );
  });

  it("rejects a real env file that Git does not ignore", () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    writeFixture(root, ".gitignore", "");
    writeFixture(root, ".env.media", "", 0o600);

    expect(errorsFor(root)).toContain(
      ".env.media: .env.media is not ignored by Git",
    );
  });

  it("rejects an undocumented Compose interpolation variable", () => {
    appendFixture(
      root,
      "web-deploy-env/templates/docker-compose.yml",
      '      LEAK: "${UNDOCUMENTED_VAR}"\n',
    );

    expect(errorsFor(root)).toContain(
      "primary Compose: interpolation variable UNDOCUMENTED_VAR is not documented in web-deploy-env/templates/.env.example and is not an intentional exception",
    );
  });

  it("rejects an undocumented Go service key", () => {
    writeFixture(
      root,
      "web-deploy-env/auth-server/internal/config/config.go",
      'package config\n\nfunc load(getenv func(string) string) { _ = getenv("AUTH_UNKNOWN") }\n',
    );

    expect(errorsFor(root)).toContain(
      "auth service: AUTH_UNKNOWN is read by web-deploy-env/auth-server/internal/config/config.go but is not documented in its examples and is not an intentional exception",
    );
  });

  it("rejects an undocumented key read by next.config.mjs", () => {
    writeFixture(
      root,
      "next.config.mjs",
      "const value = process.env.APP_UNKNOWN;\n",
    );

    expect(errorsFor(root)).toContain(
      "next.config.mjs: APP_UNKNOWN is read but is not documented in the app examples and is not an intentional exception",
    );
  });

  it("rejects a documented key that no consumer reads", () => {
    appendFixture(
      root,
      "web-deploy-env/templates/.env.auth.example",
      "# AUTH_ORPHAN=value\n",
    );

    expect(errorsFor(root)).toContain(
      "documented key AUTH_ORPHAN is not consumed by Compose, a service, or an intentional script-only exception",
    );
  });

  it("reports parser keys the expected fixture does not contain", () => {
    appendFixture(root, "scripts/testdata/env-grammar.env", "UNEXPECTED=value\n");

    const errors = errorsFor(root);
    expect(errors).toContain(
      "parser conformance: Node parser returned unexpected key UNEXPECTED",
    );
    expect(errors).toContain(
      "parser conformance: shell parser returned unexpected key UNEXPECTED",
    );
  });
});

function errorsFor(root: string): string[] {
  return checkConfiguration({ root, allowIncomplete: true }).errors;
}

function writeFixture(
  root: string,
  relativePath: string,
  contents: string,
  mode?: number,
): void {
  const file = path.join(root, relativePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
  if (mode !== undefined) chmodSync(file, mode);
}

function appendFixture(
  root: string,
  relativePath: string,
  contents: string,
): void {
  appendFileSync(path.join(root, relativePath), contents);
}

function copyFixture(root: string, relativePath: string): void {
  const destination = path.join(root, relativePath);
  mkdirSync(path.dirname(destination), { recursive: true });
  copyFileSync(path.resolve(relativePath), destination);
}
