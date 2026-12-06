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

export function deleteSiteConfig(key: string): void {
  getDb().prepare("DELETE FROM site_config WHERE key = ?").run(key);
}
