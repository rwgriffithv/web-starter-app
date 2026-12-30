const FALLBACK_REDIRECT = "/";

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function pathnameOf(value: string): string {
  const end = value.search(/[?#]/);
  return end === -1 ? value : value.slice(0, end);
}

function isRestrictedTarget(pathname: string): boolean {
  return (
    pathname === "/auth-unavailable" ||
    pathname.startsWith("/auth-unavailable/") ||
    pathname === "/login" ||
    pathname.startsWith("/login/")
  );
}

function isUnsafeDecodedPath(rawPath: string): boolean {
  let current = rawPath;
  for (let pass = 0; pass < 5; pass += 1) {
    if (
      !current.startsWith("/") ||
      current.startsWith("//") ||
      current.includes("\\") ||
      hasControlCharacters(current) ||
      isRestrictedTarget(current)
    ) {
      return true;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return true;
    }
    if (decoded === current) return false;
    current = decoded;
  }
  return true;
}

/**
 * Sanitize an internal redirect value already decoded from a router query.
 * Only a string starting with a single `/` is accepted; protocol-relative,
 * backslash, control-character, auth-unavailable, and login targets fall back
 * to `/`. Query and hash components are allowed on safe paths.
 */
export function sanitizeRedirect(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return FALLBACK_REDIRECT;
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    hasControlCharacters(value)
  ) {
    return FALLBACK_REDIRECT;
  }
  const pathname = pathnameOf(value);
  if (isRestrictedTarget(pathname) || isUnsafeDecodedPath(pathname)) {
    return FALLBACK_REDIRECT;
  }
  return value;
}
