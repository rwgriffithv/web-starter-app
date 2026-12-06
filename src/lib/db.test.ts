import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { DDL } from "./schema";

const TEST_DB_PATH = path.join(process.cwd(), "data", "app", "test.db");

describe("db", () => {
  let db: Database.Database;

  beforeAll(() => {
    fs.mkdirSync(path.dirname(TEST_DB_PATH), { recursive: true });
    db = new Database(TEST_DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    db.exec(DDL);
  });

  it("creates user_roles table and inserts a row keyed by auth sub", () => {
    db.prepare("INSERT INTO user_roles (auth_sub, role) VALUES (?, ?)").run("sub-1", "admin");
    const row = db.prepare("SELECT * FROM user_roles WHERE auth_sub = ?").get("sub-1") as Record<string, unknown>;
    expect(row).toBeTruthy();
    expect(row.role).toBe("admin");
  });

  it("enforces unique auth_sub", () => {
    expect(() => {
      db.prepare("INSERT INTO user_roles (auth_sub, role) VALUES (?, ?)").run("sub-1", "guest");
    }).toThrow();
  });

  it("enforces role check constraint", () => {
    expect(() => {
      db.prepare("INSERT INTO user_roles (auth_sub, role) VALUES (?, ?)").run("sub-2", "superadmin");
    }).toThrow();
  });

  it("does not create a users table (identities live in the auth service)", () => {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .get() as Record<string, unknown> | undefined;
    expect(row).toBeUndefined();
  });

  it("creates verified_identities keyed by auth sub", () => {
    db.prepare("INSERT INTO verified_identities (auth_sub) VALUES (?)").run("sub-1");
    const row = db.prepare("SELECT * FROM verified_identities WHERE auth_sub = ?").get("sub-1") as Record<string, unknown>;
    expect(row).toBeTruthy();
    expect(row.verified_at).toBeTruthy();
    expect(() => {
      db.prepare("INSERT INTO verified_identities (auth_sub) VALUES (?)").run("sub-1");
    }).toThrow();
  });

  afterAll(() => {
    db.close();
    fs.unlinkSync(TEST_DB_PATH);
    try { fs.unlinkSync(TEST_DB_PATH + "-wal"); } catch { /* ignore */ }
    try { fs.unlinkSync(TEST_DB_PATH + "-shm"); } catch { /* ignore */ }
  });
});
