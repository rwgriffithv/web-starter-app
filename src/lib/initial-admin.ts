import {
  AuthServiceError,
  configuredClientId,
  createUser,
  findClient,
  findDeletedUserByUsername,
  findUserByUsername,
  listUsers,
  resetUserPassword,
  setUserActive,
  upsertClient,
  type AuthClient,
} from "./auth-client";
import { setUserRole } from "./db";

/**
 * First-boot initialization (not a migration): if the auth service has no
 * accounts at all, create the first admin from env credentials and grant
 * this app's admin role. If the env username already exists, enforce it:
 * reset its password (which revokes sessions when it changes), then reactivate
 * it and ensure its admin role. The auth service's reset
 * is idempotent, so a matching password changes nothing and never revokes
 * sessions. A
 * tombstone or active ban fails with instructions instead of being laundered;
 * other existing accounts are respected untouched. The deployment
 * administrator owns ADMIN_USERNAME and ADMIN_PASSWORD, so a demotion or
 * password change of that account does not stick across restarts.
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

/** Return the ban expiry when the ban is still in force, otherwise null. */
function activeBanExpiry(bannedUntil: number | null): string | null {
  if (bannedUntil === null || bannedUntil <= Math.floor(Date.now() / 1000)) {
    return null;
  }
  return new Date(bannedUntil * 1000).toISOString();
}

/**
 * Register this app's first-party client only when it is absent. Login rejects
 * unknown clients, so a fresh auth database needs this before the first
 * account can sign in. Once created, the client belongs to the operator: a
 * deploy must not re-enable it, change its audiences, or overwrite its scopes.
 *
 * Exported for the seed job so client registration is independent of account
 * seeding (for example, a deployment without ADMIN_PASSWORD still needs the
 * client to exist before the media contract adds it as a minter).
 */
export async function ensureFirstPartyClient(): Promise<void> {
  const clientId = configuredClientId();
  const configuredAudiences = process.env.AUTH_CLIENT_AUDIENCES?.split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const audiences = configuredAudiences && configuredAudiences.length > 0
    ? configuredAudiences
    : [clientId];
  const name = process.env.APP_NAME?.trim() || "Web app";
  const existing = await findClient(clientId);
  if (existing) {
    const drift = clientDrift(existing, name, audiences);
    if (drift.length > 0) {
      console.warn(
        `[initial-admin] Client "${clientId}" already exists; leaving operator-managed settings unchanged (${drift.join("; ")}).`,
      );
    }
    return;
  }
  await upsertClient(clientId, {
    name,
    kind: "first_party",
    enabled: true,
    audiences,
    // The BFF only needs login/session today. Add per-audience scopes here
    // before minting access tokens for a resource service.
    scopes: {},
  });
  console.log(`[initial-admin] Registered first-party client "${clientId}".`);
}

function clientDrift(existing: AuthClient, name: string, audiences: string[]): string[] {
  const drift: string[] = [];
  if (existing.name !== name) drift.push(`name is "${existing.name}"`);
  if (existing.kind !== "first_party") drift.push(`kind is "${existing.kind}"`);
  if (!existing.enabled) drift.push("client is disabled");
  if (!sameSet(existing.audiences, audiences)) {
    drift.push(`audiences are [${existing.audiences.join(", ")}]`);
  }
  if (Object.keys(existing.scopes).length > 0) drift.push("scopes are configured");
  return drift;
}

function sameSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const values = new Set(left);
  return right.every((value) => values.has(value));
}

/**
 * Make the env-configured admin's password authoritative. The auth service's
 * admin reset is idempotent: it only revokes sessions and audits when the
 * password actually changes, so calling it repeatedly is safe.
 */
async function enforceAdminPassword(sub: string, username: string): Promise<void> {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return;
  const { changed } = await resetUserPassword(sub, password);
  console.log(
    changed
      ? `[initial-admin] Reset "${username}" password to the .env.seed value.`
      : `[initial-admin] "${username}" password already matches the .env.seed value.`,
  );
}

type SeedOperation = "client" | "lookup" | "create" | "reactivate" | "password" | "role";

/** Explain a non-transient rejection without blaming the wrong credential. */
function rejectionMessage(
  error: AuthServiceError,
  operation: SeedOperation,
  username: string,
): string {
  const action =
    operation === "client"
      ? "First-party client registration"
      : operation === "create"
        ? "First-admin creation"
        : operation === "password"
          ? "Password enforcement"
          : operation === "reactivate"
            ? "Account reactivation"
            : operation === "role"
              ? "Role assignment"
              : "Seed account lookup";
  const prefix =
    `[initial-admin] ${action} for "${username}" was rejected ` +
    `(${error.status}: ${error.message}); `;
  if (error.status === 401 || error.status === 403) {
    return `${prefix}check AUTH_API_TOKEN and its management permissions.`;
  }
  if (error.status === 404) {
    return `${prefix}the account changed during reconciliation; rerun the seed.`;
  }
  if (error.status === 429) {
    return `${prefix}the auth service is rate-limiting requests; wait and rerun the seed.`;
  }
  if (operation === "client") {
    return `${prefix}check AUTH_CLIENT_ID and AUTH_CLIENT_AUDIENCES.`;
  }
  if (operation === "password") {
    return `${prefix}check ADMIN_PASSWORD against the auth service password policy.`;
  }
  if (operation === "create") {
    return `${prefix}check ADMIN_USERNAME/ADMIN_PASSWORD against the auth service password policy.`;
  }
  return `${prefix}check the seed configuration and auth state.`;
}

export async function ensureInitialAdminWithRetry(
  attempts: number = DEFAULT_ATTEMPTS,
  delayMs: number = DEFAULT_DELAY_MS,
  sleepFn: (ms: number) => Promise<void> = sleep,
): Promise<EnsureInitialAdminResult> {
  const configuredUsername = process.env.ADMIN_USERNAME?.trim();
  if (!configuredUsername && process.env.NODE_ENV !== "development") {
    console.error(
      "[initial-admin] ADMIN_USERNAME is not set; refusing to seed an account. " +
        "Set ADMIN_USERNAME in .env.seed.",
    );
    return { status: "unavailable", username: "" };
  }
  const username = configuredUsername || "admin";
  if (!configuredUsername) {
    console.warn(
      '[initial-admin] ADMIN_USERNAME is not set; using the dev-only default "admin".',
    );
  }
  if (!process.env.ADMIN_PASSWORD) {
    console.warn(
      "[initial-admin] ADMIN_PASSWORD is not set; skipping first-admin creation. " +
        "Set ADMIN_USERNAME/ADMIN_PASSWORD in .env.seed (or create the first account via the auth management API).",
    );
    return { status: "skipped-no-password", username };
  }
  if (!process.env.AUTH_API_TOKEN) {
    // Local misconfiguration: retrying cannot fix it, unlike a service outage.
    console.error(
      "[initial-admin] AUTH_API_TOKEN is not set; cannot query or create accounts. Set it in .env.",
    );
    return { status: "unavailable", username };
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let operation: SeedOperation = "client";
    try {
      await ensureFirstPartyClient();
      operation = "lookup";
      const existing = await findUserByUsername(username);
      if (existing) {
        const bannedUntil = activeBanExpiry(existing.bannedUntil);
        if (bannedUntil) {
          console.error(
            `[initial-admin] Cannot seed "${username}": the account is banned until ${bannedUntil}. ` +
              "Unban it deliberately via the auth management API, then restart.",
          );
          return { status: "unavailable", username };
        }
        // Enforce the password before reactivation and role: a rejected policy
        // must not leave the account active with the old credential, and it
        // must not grant admin. Deactivation already revoked sessions.
        operation = "password";
        await enforceAdminPassword(existing.sub, username);
        if (!existing.isActive) {
          operation = "reactivate";
          await setUserActive(existing.sub, true);
          console.log(`[initial-admin] Reactivated "${username}".`);
        }
        operation = "role";
        setUserRole(existing.sub, "admin");
        return { status: "exists", username };
      }

      const tombstone = await findDeletedUserByUsername(username);
      if (tombstone) {
        console.error(
          `[initial-admin] Cannot seed "${username}": the username is held by a soft-deleted account. ` +
            "Restore it or purge it deliberately via the auth management API, then restart.",
        );
        return { status: "unavailable", username };
      }

      const total = (await listUsers(1, 0)).total;
      if (total > 0) {
        console.log(
          `[initial-admin] Auth service already has ${total} account(s); skipping first-admin creation.`,
        );
        return { status: "skipped-existing-users", username };
      }
      operation = "create";
      const created = await createUser({
        username,
        name: process.env.ADMIN_NAME?.trim() || "Admin",
        password: process.env.ADMIN_PASSWORD,
      });
      operation = "role";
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
      // service's minimum) will not fix themselves by retrying. Report the
      // operation that actually failed; a bad service token is not a password
      // policy problem.
      if (error instanceof AuthServiceError && error.status >= 400 && error.status < 500) {
        console.error(rejectionMessage(error, operation, username));
        return { status: "unavailable", username };
      }
      if (attempt < attempts) {
        await sleepFn(delayMs);
      }
    }
  }

  console.error(
    `[initial-admin] First-admin initialization did not complete after ${attempts} attempts ` +
      `(last error: ${lastError instanceof Error ? lastError.message : String(lastError)}). ` +
      "Check auth health and the app data mount, then rerun the seed or create the account via the auth management API.",
  );
  return { status: "unavailable", username };
}
