/** Log an optional external-dependency failure without payloads or secrets. */
export function logOptionalFailure(operation: string, error: unknown): void {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.warn(`[optional] ${operation} failed: ${detail}`);
}
