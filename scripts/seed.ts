import { ensureInitialAdminWithRetry } from "../src/lib/initial-admin";

/**
 * One-shot account initialization. Runs from the app image after auth is
 * healthy and before the app starts (see web-deploy-env/scripts/deploy.sh).
 * It reuses the same reconciliation function as the dev-only startup fallback;
 * there is no second implementation of the auth calls or role mapping.
 */
async function main(): Promise<void> {
  const result = await ensureInitialAdminWithRetry();
  console.log(`[seed] ${result.status}: ${result.username}`);
  if (result.status === "unavailable") {
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(
    `[seed] failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
