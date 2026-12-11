/**
 * Cookie-authenticated POST routes are reachable from a cross-site form unless
 * the browser enforces SameSite. This check is the explicit server-side
 * boundary: when a browser sends Origin, it must match this request's origin.
 * Non-browser clients that omit Origin remain allowed.
 */
export function isCrossOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  try {
    return new URL(origin).origin !== new URL(request.url).origin;
  } catch {
    return true;
  }
}
