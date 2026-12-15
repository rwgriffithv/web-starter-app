import net from "node:net";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import {
  AuthServiceError,
  getCurrentSession,
  logout as authLogout,
  type IdentityUser,
} from "./auth-client";
import { getUserRole, type AppRole } from "./db";
import { logServerFailure } from "./observability";

/**
 * One opaque auth session credential. The `__Host-` prefix requires Secure,
 * Path=/, and no Domain; it also prevents a subdomain from setting the cookie.
 */
export const SESSION_COOKIE = "__Host-app_session";

/** The signed-in user as this app sees them: auth identity + app-owned role. */
export interface AppUser {
  sub: string;
  username: string;
  bannedUntil: number | null;
  banReason: string | null;
  name: string;
  role: AppRole;
  createdAt: string;
}

/**
 * The original client IP to assert to backend-only services: Cloudflare's
 * CF-Connecting-IP (passed through by Caddy), validated as an IP literal.
 * X-Forwarded-For is deliberately not used - its leftmost entry is
 * client-controlled. Only callable where `headers()` is available
 * (Server Actions / route handlers).
 */
export async function forwardedClientIp(): Promise<string | undefined> {
  const h = await headers();
  const candidate = h.get("cf-connecting-ip")?.split(",")[0]?.trim();
  return candidate && net.isIP(candidate) ? candidate : undefined;
}

function toAppUser(identity: IdentityUser): AppUser {
  return {
    sub: identity.sub,
    username: identity.username,
    bannedUntil: identity.bannedUntil,
    banReason: identity.banReason,
    name: identity.name,
    role: getUserRole(identity.sub),
    createdAt: identity.createdAt,
  };
}

// Request-scoped memoization (React cache): the admin layout and page both
// resolve the user, but this makes it one auth-service call per request and
// never shares a result across requests.
export const getCurrentUser = cache(async (): Promise<AppUser | null> => {
  const token = await getSessionToken();
  if (!token) return null;
  try {
    const current = await getCurrentSession(token);
    return toAppUser(current.user);
  } catch (error) {
    // A 401 is the normal expired/revoked-session path; log every other
    // failure so an auth outage is not silently indistinguishable from a
    // signed-out visitor.
    if (!(error instanceof AuthServiceError) || error.status !== 401) {
      logServerFailure("current session lookup", error);
    }
    return null;
  }
});

/**
 * The opaque session credential from the app's HttpOnly cookie. Server-only:
 * never pass this to a Client Component, and never expose it to browser
 * JavaScript. Used when the app server requests a scoped capability from auth.
 */
export async function getSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(SESSION_COOKIE)?.value ?? null;
}

export async function isAdmin(): Promise<boolean> {
  const user = await getCurrentUser();
  return user?.role === "admin";
}

/** Persist the opaque session token as the app's only auth cookie. */
export async function setSessionCookie(
  sessionToken: string,
  absoluteExpiresAt: number,
): Promise<void> {
  const store = await cookies();
  const now = Math.floor(Date.now() / 1000);
  store.set(SESSION_COOKIE, sessionToken, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.max(absoluteExpiresAt - now, 0),
  });
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) {
    try {
      await authLogout(token);
    } catch (error) {
      // Clearing the cookie below still ends this browser's session, but the
      // opaque token may remain valid at auth until its TTL. Surface the
      // revocation failure instead of hiding a security-relevant event.
      logServerFailure("session revocation", error);
    }
  }
  store.set(SESSION_COOKIE, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}
