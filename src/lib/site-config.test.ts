import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-config-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;

const { getSiteConfig, insertSiteConfigIfAbsent, setSiteConfig } = await import("./site-config");

describe("site-config", () => {
  it("round-trips values", () => {
    expect(getSiteConfig("missing")).toBeUndefined();
    setSiteConfig("k", "v");
    expect(getSiteConfig("k")).toBe("v");
    setSiteConfig("k", "v2");
    expect(getSiteConfig("k")).toBe("v2");
  });

  it("inserts only when the key is absent", () => {
    expect(insertSiteConfigIfAbsent("once", "first")).toBe(true);
    expect(insertSiteConfigIfAbsent("once", "second")).toBe(false);
    expect(getSiteConfig("once")).toBe("first");
    setSiteConfig("once", "third");
    expect(insertSiteConfigIfAbsent("once", "fourth")).toBe(false);
    expect(getSiteConfig("once")).toBe("third");
  });
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
