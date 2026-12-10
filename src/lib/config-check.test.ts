import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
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
});

describe("extractGoEnvKeys", () => {
  it("reads helper call keys and ignores error strings", () => {
    const keys = extractGoEnvKeys(
      [
        'port, err := intEnv(getenv, "AUTH_PORT", 8082)',
        'host := stringEnv(getenv, "AUTH_HOST", "0.0.0.0")',
        'apiToken := strings.TrimSpace(getenv("AUTH_API_TOKEN"))',
        'return fmt.Errorf("AUTH_PORT must be a positive integer")',
      ].join("\n"),
    );

    expect(keys).toEqual(["AUTH_API_TOKEN", "AUTH_HOST", "AUTH_PORT"]);
  });
});

describe("extractJsEnvKeys", () => {
  it("reads dot and bracket access", () => {
    const keys = extractJsEnvKeys(
      [
        "const a = process.env.ADMIN_USERNAME;",
        'const b = process.env["MEDIA_API_TOKEN"];',
        "const c = process.env[name];",
      ].join("\n"),
    );

    expect(keys).toEqual(["ADMIN_USERNAME", "MEDIA_API_TOKEN"]);
  });
});

describe("extractComposeVars", () => {
  it("reads braced interpolation names", () => {
    const vars = extractComposeVars(
      [
        "name: \"${DEPLOYMENT_NAME:?required}\"",
        "image: \"${IMAGE_REGISTRY:-local}/app:latest\"",
        "port: ${PORT:-3000}",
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
