import { getDb } from "./db";

export interface SiteConfigRow {
  key: string;
  value: string;
}

interface SiteConfigDbRow {
  key: string;
  value: string;
}

function toSiteConfigRow(row: SiteConfigDbRow): SiteConfigRow {
  return { key: row.key, value: row.value };
}

export function getSiteConfig(key: string): string | undefined {
  const row = getDb()
    .prepare("SELECT key, value FROM site_config WHERE key = ?")
    .get(key) as SiteConfigDbRow | undefined;
  return row ? toSiteConfigRow(row).value : undefined;
}

export function setSiteConfig(key: string, value: string): void {
  getDb()
    .prepare("INSERT OR REPLACE INTO site_config (key, value) VALUES (?, ?)")
    .run(key, value);
}

/** Atomically write a bounded set of site_config keys in one transaction. */
export function setSiteConfigValues(entries: readonly SiteConfigRow[]): void {
  if (entries.length === 0) return;
  const db = getDb();
  const statement = db.prepare(
    "INSERT OR REPLACE INTO site_config (key, value) VALUES (?, ?)",
  );
  const writeAll = db.transaction((rows: SiteConfigRow[]) => {
    for (const row of rows) {
      statement.run(row.key, row.value);
    }
  });
  writeAll([...entries]);
}

/**
 * Insert a value only when the key is absent. Returns true when this call
 * inserted it. Used by one-shot seeds so an admin selection is never
 * overwritten.
 */
export function insertSiteConfigIfAbsent(key: string, value: string): boolean {
  const result = getDb()
    .prepare("INSERT OR IGNORE INTO site_config (key, value) VALUES (?, ?)")
    .run(key, value);
  return result.changes > 0;
}

export interface SiteConfigTransactionOutcome<T> {
  result: T;
  /**
   * Serialized next value for the key. Omit (undefined) to abort without a
   * write; null deletes the key. The read/verify/write runs synchronously in a
   * single SQLite IMMEDIATE transaction.
   */
  next?: string | null;
}

/**
 * Synchronous transactional compare-and-swap helper for bounded JSON records
 * stored in site_config. The callback sees the current committed value and
 * returns either the next serialized value or no write on a guard miss.
 */
export function transactSiteConfig<T>(
  key: string,
  mutate: (current: string | undefined) => SiteConfigTransactionOutcome<T>,
): T {
  const db = getDb();
  const run = db.transaction((): T => {
    const row = db
      .prepare("SELECT value FROM site_config WHERE key = ?")
      .get(key) as { value: string } | undefined;
    const outcome = mutate(row?.value);
    if (outcome.next === undefined) return outcome.result;
    if (outcome.next === null) {
      db.prepare("DELETE FROM site_config WHERE key = ?").run(key);
    } else {
      db.prepare(
        `INSERT INTO site_config (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(key, outcome.next);
    }
    return outcome.result;
  });
  return run.immediate();
}
