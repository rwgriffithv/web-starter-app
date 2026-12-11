/** Log a server-side failure without payloads or secrets. */
export function logServerFailure(operation: string, error: unknown): void {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.warn(`[server] ${operation} failed: ${detail}`);
}

/**
 * Explain a rejected Origin without logging cookies, bodies, or query values.
 * Useful when a reverse proxy terminates TLS and the app sees a different
 * scheme than the browser.
 */
export function logOriginRejection(operation: string, request: Request): void {
  const origin = request.headers.get("origin") ?? "missing";
  const host = request.headers.get("host") ?? "missing";
  const forwardedHost = request.headers.get("x-forwarded-host") ?? "missing";
  let requestOrigin = "invalid";
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    // Keep the invalid marker; the request URL is diagnostic only.
  }
  console.warn(
    `[server] ${operation} rejected cross-origin request: origin=${origin} ` +
      `host=${host} forwarded_host=${forwardedHost} request_origin=${requestOrigin}`,
  );
}
