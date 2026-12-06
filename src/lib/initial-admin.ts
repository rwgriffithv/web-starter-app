import { AuthServiceError, createUser, findUserByUsername, listUsers, resetUserPassword } from "./auth-client";
import { setUserRole } from "./db";

/**
 * First-boot initialization (not a migration): if the auth service has no
 * accounts at all, create the first admin from env credentials and grant
 * this app's admin role. If the env username already exists, enforce it:
 * ensure its role row and reset its password to the env value (the auth
 * service's reset is idempotent, so a matching password changes nothing and
 * never revokes sessions). The deployment administrator owns ADMIN_USERNAME
 * and ADMIN_PASSWORD, so a demotion or password change of that account does
 * not stick across restarts. Other existing accounts are respected
 * untouched.
 */
export type EnsureInitialAdminStatus =
  | "created"
  | "exists"
  | "skipped-no-password"
  | "skipped-existing-users"
  | "unavailable";

export interface EnsureInitialAdminResult {
  status: EnsureInitialAdminStatus;
  username: string;
}

const DEFAULT_ATTEMPTS = 15;
const DEFAULT_DELAY_MS = 2000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Make the env-configured admin's password authoritative. The auth service's
 * admin reset is idempotent: it only revokes sessions and audits when the
 * password actually changes, so calling it on every boot is safe.
 */
async function enforceAdminPassword(sub: string, username: string): Promise<void> {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return;
  const { changed } = await resetUserPassword(sub, password);
  console.log(
    changed
      ? `[initial-admin] Reset "${username}" password to the .env.app value.`
      : `[initial-admin] "${username}" exists; admin role and password already enforced.`,
  );
}

export async function ensureInitialAdminWithRetry(
  attempts: number = DEFAULT_ATTEMPTS,
  delayMs: number = DEFAULT_DELAY_MS,
  sleepFn: (ms: number) => Promise<void> = sleep,
): Promise<EnsureInitialAdminResult> {
  const username = process.env.ADMIN_USERNAME?.trim() || "admin";
  if (!process.env.ADMIN_PASSWORD) {
    console.warn(
      "[initial-admin] ADMIN_PASSWORD is not set; skipping first-admin creation. " +
        "Set ADMIN_USERNAME/ADMIN_PASSWORD in .env.app (or create the first account via the auth management API).",
    );
    return { status: "skipped-no-password", username };
  }
  if (!process.env.AUTH_API_TOKEN) {
    // Local misconfiguration: retrying cannot fix it, unlike a service outage.
    console.error(
      "[initial-admin] AUTH_API_TOKEN is not set; cannot query or create accounts. Set it in .env.app.",
    );
    return { status: "unavailable", username };
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const existing = await findUserByUsername(username);
      if (existing) {
        setUserRole(existing.sub, "admin");
        await enforceAdminPassword(existing.sub, username);
        return { status: "exists", username };
      }
      const total = (await listUsers(1, 0)).total;
      if (total > 0) {
        console.log(
          `[initial-admin] Auth service already has ${total} account(s); skipping first-admin creation.`,
        );
        return { status: "skipped-existing-users", username };
      }
      const created = await createUser({
        username,
        name: process.env.ADMIN_NAME?.trim() || "Admin",
        password: process.env.ADMIN_PASSWORD,
      });
      setUserRole(created.sub, "admin");
      console.log(`[initial-admin] Created first admin "${username}" from environment credentials.`);
      return { status: "created", username };
    } catch (error) {
      lastError = error;
      // A 409 on create means the username is held by an account the list API
      // does not show (soft-deleted) or by a concurrent creation - retrying
      // and blaming the password policy would both be wrong.
      if (error instanceof AuthServiceError && error.status === 409) {
        console.error(
          `[initial-admin] Cannot create "${username}": the username is already taken by an ` +
            "account that is not visible (soft-deleted) or was created concurrently. " +
            "Restore or purge it via the auth management API, then restart.",
        );
        return { status: "unavailable", username };
      }
      // Validation/auth rejections (e.g. ADMIN_PASSWORD below the auth
      // service's minimum) will not fix themselves by retrying.
      if (error instanceof AuthServiceError && error.status >= 400 && error.status < 500) {
        console.error(
          `[initial-admin] First-admin creation rejected (${error.status}: ${error.message}); ` +
            "check ADMIN_USERNAME/ADMIN_PASSWORD against the auth service password policy.",
        );
        return { status: "unavailable", username };
      }
      if (attempt < attempts) {
        await sleepFn(delayMs);
      }
    }
  }

  console.error(
    `[initial-admin] Auth service unreachable after ${attempts} attempts; ` +
      `first-admin creation deferred (last error: ${lastError instanceof Error ? lastError.message : String(lastError)}). ` +
      "The app keeps serving; create the first account via the auth management API or restart once auth is up.",
  );
  return { status: "unavailable", username };
}
