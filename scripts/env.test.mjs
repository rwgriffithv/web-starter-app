import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildScopedEnv } from "./env.mjs";

const tempDirs = [];

function tempEnvFile(name, contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "env-test-"));
  tempDirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("buildScopedEnv", () => {
  it("keeps system keys, owned files, allowed shell overrides, and explicit wiring only", () => {
    const file = tempEnvFile(
      ".env.media",
      [
        "MEDIA_RATE_LIMIT_API=500",
        "AUTH_VERIFIER_CLIENT_SECRET=file-verifier",
        "MEDIA_PORT=9999",
        "ADMIN_PASSWORD=file-seed-leak",
      ].join("\n"),
    );
    const env = buildScopedEnv({
      env: {
        PATH: "/usr/bin",
        HOME: "/home/developer",
        MEDIA_PORT: "8181",
        MEDIA_E2E_ADMIN_PASSWORD: "e2e-secret",
        ADMIN_PASSWORD: "shell-seed-secret",
        MESSAGE_CONTENT_KEY: "content-secret",
        TUNNEL_TOKEN: "tunnel-secret",
        MESSAGE_API_TOKEN: "message-service-token",
      },
      files: [file],
      defaults: { MEDIA_RATE_LIMIT_API: "1000", AUTH_LOGIN_RATE_LIMIT: "50" },
      shellKeys: ["AUTH_SERVICE_URL"],
      shellPrefixes: ["MEDIA_"],
      explicit: {
        MEDIA_PORT: "8181",
        AUTH_SERVICE_URL: "http://127.0.0.1:8082",
      },
      exclude: [
        "MEDIA_E2E_ADMIN_PASSWORD",
        "ADMIN_PASSWORD",
        "MESSAGE_CONTENT_KEY",
        "TUNNEL_TOKEN",
        "MESSAGE_API_TOKEN",
      ],
    });

    expect(env).toMatchObject({
      PATH: "/usr/bin",
      HOME: "/home/developer",
      MEDIA_RATE_LIMIT_API: "500",
      AUTH_LOGIN_RATE_LIMIT: "50",
      AUTH_VERIFIER_CLIENT_SECRET: "file-verifier",
      MEDIA_PORT: "8181",
      AUTH_SERVICE_URL: "http://127.0.0.1:8082",
    });
    for (const key of [
      "MEDIA_E2E_ADMIN_PASSWORD",
      "ADMIN_PASSWORD",
      "MESSAGE_CONTENT_KEY",
      "TUNNEL_TOKEN",
      "MESSAGE_API_TOKEN",
    ]) {
      expect(env).not.toHaveProperty(key);
    }
  });

  it("keeps app-only key-ring keys out of non-app children and allows app timeout shell overrides", () => {
    const appFile = tempEnvFile(
      ".env.app",
      ["APP_NAME=FromAppFile", "APP_HTTP_READ_TIMEOUT=45s", "MEDIA_UPLOAD_TIMEOUT=10m"].join("\n"),
    );
    const shared = {
      PATH: "/usr/bin",
      APP_HTTP_READ_TIMEOUT: "30s",
      MEDIA_UPLOAD_TIMEOUT: "2m",
      MESSAGE_CONTENT_KEY: "active-key",
      MESSAGE_CONTENT_PREVIOUS_KEYS: "previous-key",
      MESSAGE_CONTENT_MAX_KEYS: "4",
    };
    const appKeys = [
      "APP_NAME",
      "APP_HTTP_READ_TIMEOUT",
      "MEDIA_UPLOAD_TIMEOUT",
      "MESSAGE_CONTENT_KEY",
      "MESSAGE_CONTENT_PREVIOUS_KEYS",
      "MESSAGE_CONTENT_MAX_KEYS",
    ];
    const appOnlyExclude = [
      "MESSAGE_CONTENT_KEY",
      "MESSAGE_CONTENT_PREVIOUS_KEYS",
      "MESSAGE_CONTENT_MAX_KEYS",
    ];
    const appBase = buildScopedEnv({
      env: shared,
      files: [appFile],
      shellKeys: ["APP_NAME", "APP_HTTP_READ_TIMEOUT", "MEDIA_UPLOAD_TIMEOUT"],
      exclude: ["APP_VITE_PORT", ...appOnlyExclude],
    });
    const app = {
      ...appBase,
      MESSAGE_CONTENT_KEY: shared.MESSAGE_CONTENT_KEY,
      MESSAGE_CONTENT_PREVIOUS_KEYS: shared.MESSAGE_CONTENT_PREVIOUS_KEYS,
      MESSAGE_CONTENT_MAX_KEYS: shared.MESSAGE_CONTENT_MAX_KEYS,
    };
    expect(app).toMatchObject({
      APP_HTTP_READ_TIMEOUT: "30s",
      MEDIA_UPLOAD_TIMEOUT: "2m",
      MESSAGE_CONTENT_KEY: "active-key",
      MESSAGE_CONTENT_PREVIOUS_KEYS: "previous-key",
      MESSAGE_CONTENT_MAX_KEYS: "4",
    });

    const nonApp = buildScopedEnv({
      env: shared,
      shellKeys: appKeys.filter((key) => !appOnlyExclude.includes(key)),
      shellPrefixes: ["MESSAGE_", "MEDIA_", "APP_"],
      exclude: appOnlyExclude,
    });
    expect(nonApp).toMatchObject({
      APP_HTTP_READ_TIMEOUT: "30s",
      MEDIA_UPLOAD_TIMEOUT: "2m",
    });
    for (const key of appOnlyExclude) expect(nonApp).not.toHaveProperty(key);
  });

  it("treats empty shell values as unset and lets explicit wiring win over shell", () => {
    const file = tempEnvFile("service.env", "APP_NAME=FromFile\n");
    const env = buildScopedEnv({
      env: {
        PATH: "/usr/bin",
        APP_NAME: "",
        APP_SERVER_PORT: "9999",
        SECRET_TOKEN: "not-owned",
      },
      files: [file],
      shellKeys: ["APP_NAME"],
      explicit: { APP_SERVER_PORT: "3001" },
    });

    expect(env.APP_NAME).toBe("FromFile");
    expect(env.APP_SERVER_PORT).toBe("3001");
    expect(env).not.toHaveProperty("SECRET_TOKEN");
  });
});
