import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { DDL } from "./schema";

const DB_PATH =
  process.env.DATABASE_URL?.replace(/^file:/, "") || path.join(process.cwd(), "data", "app", "sqlite", "dev.db");

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    // Keep app-owned SQLite files no-world-bit (README runtime permission
    // policy); bootstrap/restore repair pre-existing host paths only.
    process.umask(0o007);
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");

    db.exec(DDL);
  }
  return db;
}

/**
 * App-owned roles. Identities live in the auth service; this app only stores
 * which role (if any) an auth `sub` holds *here*. A missing row means the
 * default role, `guest`; `admin` is the only privileged role.
 */
export type AppRole = "admin" | "guest";

interface RoleRow {
  auth_sub: string;
  role: AppRole;
}

export function getUserRole(authSub: string): AppRole {
  const row = getDb()
    .prepare("SELECT role FROM user_roles WHERE auth_sub = ?")
    .get(authSub) as RoleRow | undefined;
  return row?.role ?? "guest";
}

export function setUserRole(authSub: string, role: AppRole): void {
  getDb()
    .prepare(
      `INSERT INTO user_roles (auth_sub, role) VALUES (?, ?)
       ON CONFLICT(auth_sub) DO UPDATE SET role = excluded.role`,
    )
    .run(authSub, role);
}

export function deleteUserRole(authSub: string): void {
  getDb().prepare("DELETE FROM user_roles WHERE auth_sub = ?").run(authSub);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** Roles for the identities visible on one page, not the whole table. */
export function getUserRoles(authSubs: string[]): Record<string, AppRole> {
  if (authSubs.length === 0) return {};
  const rows = getDb()
    .prepare(
      `SELECT auth_sub, role FROM user_roles WHERE auth_sub IN (${placeholders(authSubs.length)})`,
    )
    .all(...authSubs) as RoleRow[];
  return Object.fromEntries(rows.map((row) => [row.auth_sub, row.role]));
}

/** Admin rows only; used by the last-admin guard, not for page badges. */
export function getAdminRoles(): Record<string, AppRole> {
  const rows = getDb()
    .prepare("SELECT auth_sub, role FROM user_roles WHERE role = 'admin'")
    .all() as RoleRow[];
  return Object.fromEntries(rows.map((row) => [row.auth_sub, row.role]));
}

/** App-owned record that an identity proved control of a one-time token. */
export interface IdentityVerification {
  authSub: string;
  verifiedAt: string;
}

interface VerificationRow {
  auth_sub: string;
  verified_at: string;
}

function toVerification(row: VerificationRow): IdentityVerification {
  return { authSub: row.auth_sub, verifiedAt: row.verified_at };
}

export function markIdentityVerified(authSub: string): void {
  getDb()
    .prepare(
      `INSERT INTO verified_identities (auth_sub) VALUES (?)
       ON CONFLICT(auth_sub) DO UPDATE SET verified_at = datetime('now')`,
    )
    .run(authSub);
}

export function deleteIdentityVerification(authSub: string): void {
  getDb().prepare("DELETE FROM verified_identities WHERE auth_sub = ?").run(authSub);
}

/**
 * Remove every auth-sub-keyed app row before an auth contract/data wipe is
 * re-seeded. New auth subjects cannot inherit identities, backups, wraps,
 * roles, verifications, or prepared sends from discarded accounts. Only
 * non-auth-keyed settings (site_config) survive.
 */
export function wipeAuthKeyedAppData(): void {
  const database = getDb();
  const wipe = database.transaction(() => {
    database.prepare("DELETE FROM message_prepared_sends").run();
    database.prepare("DELETE FROM message_crypto_group_wraps").run();
    database.prepare("DELETE FROM message_crypto_backups").run();
    database.prepare("DELETE FROM message_crypto_identities").run();
    database.prepare("DELETE FROM verified_identities").run();
    database.prepare("DELETE FROM user_roles").run();
  });
  wipe();
}

/** Verifications for the identities visible on one page, not the whole table. */
export function getVerifiedIdentities(authSubs: string[]): Record<string, string> {
  if (authSubs.length === 0) return {};
  const rows = getDb()
    .prepare(
      `SELECT auth_sub, verified_at FROM verified_identities WHERE auth_sub IN (${placeholders(authSubs.length)})`,
    )
    .all(...authSubs) as VerificationRow[];
  return Object.fromEntries(rows.map((row) => {
    const verification = toVerification(row);
    return [verification.authSub, verification.verifiedAt];
  }));
}

