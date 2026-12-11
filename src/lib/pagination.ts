export const DEFAULT_PAGE_SIZE = 20;

/** Parse a `?page=` search param into a 1-based page number (invalid → 1). */
export function parsePageParam(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

export function pageCount(total: number, pageSize: number = DEFAULT_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function clampPage(
  page: number,
  total: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
): number {
  return Math.min(Math.max(page, 1), pageCount(total, pageSize));
}

export function offsetForPage(
  page: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
): number {
  return (page - 1) * pageSize;
}
