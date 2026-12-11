/** Log a server-side failure without payloads or secrets. */
export function logServerFailure(operation: string, error: unknown): void {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.warn(`[server] ${operation} failed: ${detail}`);
}
