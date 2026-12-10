/**
 * Development-only startup fallback. Production uses the one-shot seed job
 * (`dist/scripts/seed.js`) so the long-running app never receives the admin
 * password and a seed failure stops the deploy. Local `npm run dev` keeps the
 * best-effort path so the dev server works without running a separate job.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV === "production") return;
  const { ensureInitialAdminWithRetry } = await import("./lib/initial-admin");
  await ensureInitialAdminWithRetry();
}
