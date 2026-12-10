import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEnv, parseEnvFile, withoutEmpty } from "../../scripts/env.mjs";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "env-loader-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function envFile(name: string, contents: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, contents);
  return file;
}

describe("parseEnvFile", () => {
  it("parses plain, exported, and quoted values", () => {
    const file = envFile(
      ".env",
      [
        "# comment",
        "PLAIN=value",
        "export EXPORTED=value",
        'DOUBLE="quoted value"',
        "SINGLE='quoted value'",
        "TRAILING=value   ",
        "INLINE=value # note",
        "EMPTY=",
        "COMMENT_ONLY= # note",
        "CRLF=value\r",
        "not a valid line",
      ].join("\n"),
    );

    expect(parseEnvFile(file)).toEqual({
      PLAIN: "value",
      EXPORTED: "value",
      DOUBLE: "quoted value",
      SINGLE: "quoted value",
      TRAILING: "value",
      INLINE: "value",
      EMPTY: "",
      COMMENT_ONLY: "",
      CRLF: "value",
    });
  });

  it("returns an empty record for a missing file", () => {
    expect(parseEnvFile(path.join(dir, "missing.env"))).toEqual({});
  });

  it("uses the last assignment, including a later empty assignment", () => {
    const file = envFile(
      ".env",
      "DUPLICATE=first\nDUPLICATE=second\nCLEARED=first\nCLEARED=\n",
    );

    expect(parseEnvFile(file)).toEqual({ DUPLICATE: "second", CLEARED: "" });
  });
});

describe("withoutEmpty", () => {
  it("drops empty and undefined values", () => {
    expect(withoutEmpty({ A: "1", B: "", C: undefined })).toEqual({ A: "1" });
  });
});

describe("loadEnv", () => {
  it("layers defaults, files in order, then the process environment", () => {
    const base = envFile("base.env", "A=base\nB=base\nC=base\n");
    const override = envFile("override.env", "B=override\nC=override\n");

    expect(
      loadEnv([base, override], { A: "default", D: "default" }, {
        C: "shell",
        D: "shell",
      }),
    ).toEqual({ A: "base", B: "override", C: "shell", D: "shell" });
  });

  it("treats empty values as unset so they never override", () => {
    const base = envFile("base.env", "A=base\n");
    const override = envFile("override.env", "A=\n");

    expect(loadEnv([base, override], {}, { A: "" })).toEqual({ A: "base" });
  });
});
