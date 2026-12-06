import net from "node:net";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import {
  getIdentity,
  logout as authLogout,
  refreshTokens,
  type IdentityUser,
  type TokenPair,
} from "./auth-client";
import { getUserRole, type AppRole } from "./db";

export const ACCESS_COOKIE = "session";
const REFRESH_COOKIE = "refresh_token";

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
  const store = await cookies();
  const token = store.get(ACCESS_COOKIE)?.value;
  if (!token) return null;
  try {
    return toAppUser(await getIdentity(token));
  } catch {
    return null;
  }
});

export async function isAdmin(): Promise<boolean> {
  const user = await getCurrentUser();
  return user?.role === "admin";
}

/** Persist a token pair from the auth service as httpOnly cookies. */
export async function setSessionCookies(pair: TokenPair): Promise<void> {
  const store = await cookies();
  const now = Math.floor(Date.now() / 1000);
  store.set(ACCESS_COOKIE, pair.accessToken, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.max(pair.accessExpiresAt - now, 0),
  });
  store.set(REFRESH_COOKIE, pair.refreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.max(pair.refreshExpiresAt - now, 0),
  });
}

/**
 * Rotate the refresh token and rewrite both cookies. Only callable from
 * Server Actions / route handlers (cookie writes are rejected in RSC).
 */
export async function refreshSession(): Promise<boolean> {
  const store = await cookies();
  const refreshToken = store.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) return false;
  try {
    const pair = await refreshTokens(refreshToken, await forwardedClientIp());
    await setSessionCookies(pair);
    return true;
  } catch {
    return false;
  }
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const refreshToken = store.get(REFRESH_COOKIE)?.value;
  if (refreshToken) {
    try {
      await authLogout(refreshToken);
    } catch {
      // Best effort: clearing the cookies below still ends the local session.
    }
  }
  const cleared = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/", maxAge: 0 };
  store.set(ACCESS_COOKIE, "", cleared);
  store.set(REFRESH_COOKIE, "", cleared);
}
