/** Log a server-side failure without payloads or secrets. */
export function logServerFailure(operation: string, error: unknown): void {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.warn(`[server] ${operation} failed: ${detail}`);
}

const MAX_LOG_VALUE_LENGTH = 200;

/**
 * Header values are untrusted. Keep them single-line and bounded so a client
 * cannot inject log entries or write unbounded data through them.
 */
function logValue(value: string | null): string {
  if (value === null) return "missing";
  const singleLine = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");
  return singleLine.length > MAX_LOG_VALUE_LENGTH
    ? `${singleLine.slice(0, MAX_LOG_VALUE_LENGTH)}...`
    : singleLine;
}

/**
 * Explain a rejected Origin without logging cookies, bodies, or query values.
 * Useful when a reverse proxy terminates TLS and the app sees a different
 * scheme than the browser.
 */
export function logOriginRejection(operation: string, request: Request): void {
  const origin = logValue(request.headers.get("origin"));
  const host = logValue(request.headers.get("host"));
  const forwardedHost = logValue(request.headers.get("x-forwarded-host"));
  let requestOrigin = "invalid";
  try {
    requestOrigin = logValue(new URL(request.url).origin);
  } catch {
    // Keep the invalid marker; the request URL is diagnostic only.
  }
  console.warn(
    `[server] ${operation} rejected cross-origin request: origin=${origin} ` +
      `host=${host} forwarded_host=${forwardedHost} request_origin=${requestOrigin}`,
  );
}
