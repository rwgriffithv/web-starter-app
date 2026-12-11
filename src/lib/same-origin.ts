/**
 * The public host as seen by the browser. Next.js standalone builds its
 * `request.url` from `HOSTNAME`/`PORT`, not from the incoming Host header, so
 * the URL can be `http://0.0.0.0:3000` behind Caddy. Caddy preserves the
 * original Host and sets X-Forwarded-Host, which are the values a browser's
 * Origin must match.
 */
function publicHost(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.toLowerCase();
  const host = request.headers.get("host")?.trim();
  if (host) return host.toLowerCase();
  try {
    return new URL(request.url).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Cookie-authenticated POST routes are reachable from a cross-site form unless
 * the browser enforces SameSite. This check is the explicit server-side
 * boundary: when a browser sends Origin, its host must match the public host
 * of this request. Non-browser clients that omit Origin remain allowed.
 *
 * The scheme is deliberately not compared. TLS terminates at Cloudflare and
 * Caddy forwards the request to the app over HTTP, so the request URL is
 * `http://<internal>` while the browser's Origin is `https://<public>`.
 */
export function isCrossOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  try {
    const host = publicHost(request);
    return host === null || new URL(origin).host.toLowerCase() !== host;
  } catch {
    return true;
  }
}
