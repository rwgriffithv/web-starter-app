import { checkHealth } from "../src/lib/auth-client";
import { ensureInitialAdminWithRetry } from "../src/lib/initial-admin";

const HEALTH_ATTEMPTS = 30;
const HEALTH_DELAY_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Compose already gates the seed on auth health. Re-check anyway so a manual
 * `npm run seed` or a stale health state fails with a clear timeout instead of
 * retrying account calls against a service that is still starting.
 */
async function waitForAuth(): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1) {
    try {
      await checkHealth();
      return;
    } catch (error) {
      lastError = error;
      if (attempt < HEALTH_ATTEMPTS) {
        await sleep(HEALTH_DELAY_MS);
      }
    }
  }
  throw new Error(
    `auth health check failed after ${HEALTH_ATTEMPTS} attempts: ` +
      `${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

/**
 * One-shot account initialization. Runs from the app image after auth is
 * healthy and before the new app release starts (see
 * web-deploy-env/scripts/deploy.sh).
 * It reuses the same reconciliation function as the dev-only startup fallback;
 * there is no second implementation of the auth calls or role mapping.
 */
async function main(): Promise<void> {
  await waitForAuth();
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
