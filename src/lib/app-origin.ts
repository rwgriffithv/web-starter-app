const MAX_PUBLIC_ORIGIN_LENGTH = 512;
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Validate and canonicalize PUBLIC_ORIGIN: one absolute http(s) origin with no
 * credentials, path, query, fragment, whitespace, or list syntax. Returns the
 * canonical `scheme://host[:port]` form (`URL.origin`) or null.
 *
 * This is the only source of the verification-link origin; request headers
 * such as Origin or X-Forwarded-Proto are never consulted.
 */
export function parseAppOrigin(raw: string): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length === 0 || raw.length > MAX_PUBLIC_ORIGIN_LENGTH) return null;
  if (!/^https?:\/\//i.test(raw)) return null;
  if (WHITESPACE_OR_CONTROL.test(raw)) return null;
  if (raw.includes(",") || raw.includes("?") || raw.includes("#") || raw.includes("\\")) {
    return null;
  }
  const schemeEnd = raw.indexOf("://");
  const rest = raw.slice(schemeEnd + 3);
  const slash = rest.indexOf("/");
  if (slash !== -1 && slash !== rest.length - 1) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.hostname === "") return null;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null;
  const origin = url.origin;
  if (origin === "null") return null;
  return origin;
}

/**
 * Read PUBLIC_ORIGIN from the environment, trimming only outer whitespace. There
 * is no fallback to DOMAIN or request headers.
 */
export function getAppOrigin(): string | null {
  const raw = process.env.PUBLIC_ORIGIN;
  if (raw === undefined) return null;
  return parseAppOrigin(raw.trim());
}
