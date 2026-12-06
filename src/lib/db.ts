import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { hashPassword } from "./password";
import { DDL } from "./schema";

const DB_PATH = process.env.DATABASE_URL?.replace(/^file:/, "") || path.join(process.cwd(), "data", "dev.db");

let db: Database.Database | null = null;
let warnedMissingAdminSeed = false;

export function getDb(): Database.Database {
  if (!db) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");

    db.exec(DDL);

    seedDefaults(db);
  }
  return db;
}

function seedDefaults(database: Database.Database): void {
  const existingAdmin = database.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get() as { count: number };

  if (existingAdmin.count === 0) {
    const adminUsername = process.env.ADMIN_USERNAME;
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (!adminUsername || !adminPassword) {
      if (!warnedMissingAdminSeed) {
        warnedMissingAdminSeed = true;
        console.warn(
          "[db] No admin user exists and ADMIN_USERNAME/ADMIN_PASSWORD are unset; " +
          "no admin can sign in until one is created (run `npm run db:seed` or set the seed variables).",
        );
      }
      return;
    }
    database.prepare(
      "INSERT INTO users (username, name, role, password) VALUES (?, ?, ?, ?)"
    ).run(adminUsername, "Admin", "admin", hashPassword(adminPassword));
  }
}

export interface User {
  id: number;
  username: string;
  name: string;
  role: "admin" | "user";
  password: string;
  createdAt: string;
}

interface UserRow {
  id: number;
  username: string;
  name: string;
  role: "admin" | "user";
  password: string;
  created_at: string;
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: row.role,
    password: row.password,
    createdAt: row.created_at,
  };
}

export function getUserById(id: number): User | undefined {
  const row = getDb().prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
  return row ? toUser(row) : undefined;
}

export function getUserByUsername(username: string): User | undefined {
  const row = getDb().prepare("SELECT * FROM users WHERE username = ?").get(username) as UserRow | undefined;
  return row ? toUser(row) : undefined;
}

export function countUsers(): number {
  return (getDb().prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count;
}

export function countAdmins(): number {
  return (getDb().prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get() as { count: number }).count;
}

export function listUsers(): User[] {
  const rows = getDb().prepare("SELECT * FROM users ORDER BY created_at DESC").all() as UserRow[];
  return rows.map(toUser);
}

export function listRecentUsers(limit = 5): User[] {
  const rows = getDb()
    .prepare("SELECT * FROM users ORDER BY created_at DESC LIMIT ?")
    .all(limit) as UserRow[];
  return rows.map(toUser);
}

export interface PageView {
  id: number;
  path: string;
  viewed_at: string;
}
