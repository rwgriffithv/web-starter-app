import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-config-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;

const { deleteSiteConfig, getSiteConfig, setSiteConfig } = await import("./site-config");

describe("site-config", () => {
  it("round-trips and deletes values", () => {
    expect(getSiteConfig("missing")).toBeUndefined();
    setSiteConfig("k", "v");
    expect(getSiteConfig("k")).toBe("v");
    setSiteConfig("k", "v2");
    expect(getSiteConfig("k")).toBe("v2");
    deleteSiteConfig("k");
    expect(getSiteConfig("k")).toBeUndefined();
  });
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
