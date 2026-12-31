export function formatUtcTimestamp(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds)) return "Unknown time";
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "Unknown time";
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function formatInstant(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString();
}

export function formatLocalDate(isoTimestamp: string): string {
  return new Date(isoTimestamp).toLocaleDateString();
}

export function formatLocalDateTime(isoTimestamp: string): string {
  return new Date(isoTimestamp).toLocaleString();
}

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return "—";
  return `${(durationMs / 1000).toFixed(1)} s`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}
