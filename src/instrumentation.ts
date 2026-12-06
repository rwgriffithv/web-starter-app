/**
 * Runs once when the server starts (Node runtime only). Ensures the first
 * admin exists (see src/lib/initial-admin.ts) before traffic is served;
 * compose ordering also gates webapp start on a healthy auth service.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureInitialAdminWithRetry } = await import("./lib/initial-admin");
  await ensureInitialAdminWithRetry();
}
