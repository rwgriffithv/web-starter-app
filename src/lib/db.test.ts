import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import Database from "better-sqlite3";
import os from "os";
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

  it("creates the DB directory and SQLite files without world bits", async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "app-db-permissions-"));
    const tempDb = path.join(tempRoot, "sqlite", "permissions.db");
    const previousUmask = process.umask();
    const previousDatabaseUrl = process.env.DATABASE_URL;
    try {
      process.umask(0o022);
      process.env.DATABASE_URL = `file:${tempDb}`;
      vi.resetModules();
      const { getDb, setUserRole } = await import("./db");
      const appDb = getDb();
      setUserRole("umask-test", "guest");

      const dbDir = path.dirname(tempDb);
      expect(fs.statSync(dbDir).mode & 0o777).toBe(0o770);
      expect(fs.statSync(tempDb).mode & 0o007).toBe(0);
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${tempDb}${suffix}`;
        expect(fs.existsSync(sidecar)).toBe(true);
        expect(fs.statSync(sidecar).mode & 0o007).toBe(0);
      }
      appDb.close();
    } finally {
      process.umask(previousUmask);
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
      vi.resetModules();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    db.close();
    fs.unlinkSync(TEST_DB_PATH);
    try { fs.unlinkSync(TEST_DB_PATH + "-wal"); } catch { /* ignore */ }
    try { fs.unlinkSync(TEST_DB_PATH + "-shm"); } catch { /* ignore */ }
  });
});
