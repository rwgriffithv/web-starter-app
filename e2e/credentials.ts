/**
 * E2E sign-in credentials come from the wrapper's effective env merge. The
 * wrapper applies `.env.seed`/shell credentials (or the documented dev
 * defaults when both are absent) to the test process. There is deliberately no
 * per-spec hardcoded fallback: a missing value must fail with an actionable
 * message instead of silently testing a different account than the app
 * bootstrapped.
 */
export interface E2ECredentials {
  username: string;
  password: string;
}

function required(name: "ADMIN_USERNAME" | "ADMIN_PASSWORD"): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `E2E cannot sign in: ${name} is not set. Add ADMIN_USERNAME/ADMIN_PASSWORD to .env.seed or export them in the shell.`,
    );
  }
  return value;
}

export function adminCredentials(): E2ECredentials {
  return { username: required("ADMIN_USERNAME"), password: required("ADMIN_PASSWORD") };
}

/**
 * Media specs may target a separate account; the standard admin is the
 * default so one `.env.app` configures both suites.
 */
export function mediaAdminCredentials(): E2ECredentials {
  const fallback = adminCredentials();
  return {
    username: process.env.MEDIA_E2E_ADMIN_USERNAME?.trim() || fallback.username,
    password: process.env.MEDIA_E2E_ADMIN_PASSWORD || fallback.password,
  };
}
