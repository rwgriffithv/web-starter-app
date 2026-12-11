import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";

const TEST_DB = path.join(process.cwd(), "data", "app", "db-helpers.test.db");
let db: typeof import("./db");

beforeAll(async () => {
  fs.mkdirSync(path.dirname(TEST_DB), { recursive: true });
  process.env.DATABASE_URL = `file:${TEST_DB}`;
  vi.resetModules();
  db = await import("./db");
});

afterAll(() => {
  delete process.env.DATABASE_URL;
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      fs.unlinkSync(TEST_DB + suffix);
    } catch {
      // The test process may still hold the handle; the temp file is disposable.
    }
  }
});

describe("scoped db reads", () => {
  it("returns roles only for the requested subs", () => {
    db.setUserRole("a", "admin");
    db.setUserRole("b", "guest");
    db.setUserRole("c", "admin");

    expect(db.getUserRoles(["a", "b", "missing"])).toEqual({ a: "admin", b: "guest" });
    expect(db.getUserRoles([])).toEqual({});
  });

  it("returns only admin roles for the last-admin guard", () => {
    db.setUserRole("a", "admin");
    db.setUserRole("b", "guest");
    db.setUserRole("c", "admin");

    expect(db.getAdminRoles()).toEqual({ a: "admin", c: "admin" });
  });

  it("returns verifications only for the requested subs", () => {
    db.markIdentityVerified("a");
    db.markIdentityVerified("b");

    expect(Object.keys(db.getVerifiedIdentities(["a", "missing"]))).toEqual(["a"]);
    expect(db.getVerifiedIdentities([])).toEqual({});
  });
});
