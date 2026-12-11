/**
 * Cookie-authenticated POST routes are reachable from a cross-site form unless
 * the browser enforces SameSite. This check is the explicit server-side
 * boundary: when a browser sends Origin, its host must match this request's
 * host. Non-browser clients that omit Origin remain allowed.
 *
 * The scheme is deliberately not compared. TLS terminates at Cloudflare and
 * Caddy forwards the request to the app over HTTP, so `request.url` is
 * `http://<host>` while the browser's Origin is `https://<host>`. Comparing
 * full origins would reject every same-host upload in the deployed stack.
 */
export function isCrossOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  try {
    return new URL(origin).host !== new URL(request.url).host;
  } catch {
    return true;
  }
}
