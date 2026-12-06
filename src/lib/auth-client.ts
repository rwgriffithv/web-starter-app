const DEFAULT_AUTH_SERVICE_URL = "http://auth:8082";

/** Identity claims owned by the auth service. Roles are the app's own data. */
export interface IdentityUser {
  sub: string;
  username: string;
  bannedUntil: number | null;
  banReason: string | null;
  name: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthConfig {
  passwordMinLength: number;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
  tokenTtlSeconds: number;
}

export interface TokenPair {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
  user: IdentityUser;
}

export interface IdentityList {
  items: IdentityUser[];
  total: number;
  limit: number;
  offset: number;
}

export interface AuthStats {
  users: { total: number; active: number };
  refreshTokens: { total: number; active: number };
}

export class AuthServiceError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AuthServiceError";
    this.status = status;
  }
}

function serviceUrl(): string {
  return process.env.AUTH_SERVICE_URL || DEFAULT_AUTH_SERVICE_URL;
}

function apiToken(): string {
  const token = process.env.AUTH_API_TOKEN;
  if (!token) {
    throw new AuthServiceError(0, "AUTH_API_TOKEN is not configured");
  }
  return token;
}

interface AuthFetchInit {
  method?: string;
  body?: unknown;
  /** Attach the shared service token (management/introspection calls). */
  service?: boolean;
  /** Attach a user access token (/me calls). */
  accessToken?: string;
  /**
   * Client IP to assert to a backend-only service (login/refresh), derived
   * from the edge header by the app. Services trust it only from a private
   * peer; it is never read from a browser-supplied value.
   */
  clientIp?: string;
}

async function authFetch<T>(path: string, init: AuthFetchInit = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.service) {
    headers.authorization = `Bearer ${apiToken()}`;
  }
  if (init.accessToken) {
    headers.authorization = `Bearer ${init.accessToken}`;
  }
  if (init.clientIp) {
    headers["x-client-ip"] = init.clientIp;
  }
  let response: Response;
  try {
    response = await fetch(`${serviceUrl()}${path}`, {
      method: init.method ?? "GET",
      headers: init.body !== undefined ? { ...headers, "content-type": "application/json" } : headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new AuthServiceError(0, "auth service unavailable");
  }
  if (!response.ok) {
    const text = await response.text();
    let message = text;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      // Keep the raw body as the message.
    }
    throw new AuthServiceError(response.status, message);
  }
  return (await response.json()) as T;
}

export function login(identifier: string, password: string, clientIp?: string): Promise<TokenPair> {
  return authFetch<TokenPair>("/auth/api/v1/login", {
    method: "POST",
    body: { identifier, password },
    clientIp,
  });
}

export function refreshTokens(refreshToken: string, clientIp?: string): Promise<TokenPair> {
  return authFetch<TokenPair>("/auth/api/v1/refresh", {
    method: "POST",
    body: { refreshToken },
    clientIp,
  });
}

export function logout(refreshToken: string): Promise<{ success: boolean }> {
  return authFetch<{ success: boolean }>("/auth/api/v1/logout", {
    method: "POST",
    body: { refreshToken },
  });
}

export async function getIdentity(accessToken: string): Promise<IdentityUser> {
  const result = await authFetch<{ user: IdentityUser }>("/auth/api/v1/me", { accessToken });
  return result.user;
}

export function introspect(
  accessToken: string,
): Promise<{ active: boolean; sub?: string; username?: string; name?: string }> {
  return authFetch("/auth/api/v1/introspect", {
    method: "POST",
    body: { accessToken },
    service: true,
  });
}

export function listUsers(limit = 50, offset = 0): Promise<IdentityList> {
  return authFetch<IdentityList>(`/auth/api/v1/users?limit=${limit}&offset=${offset}`, {
    service: true,
  });
}

/** Exact username lookup via the management list filter (case-insensitive). */
export async function findUserByUsername(username: string): Promise<IdentityUser | null> {
  const result = await authFetch<IdentityList>(
    `/auth/api/v1/users?username=${encodeURIComponent(username)}&limit=1`,
    { service: true },
  );
  return result.items[0] ?? null;
}

export function getUser(sub: string): Promise<IdentityUser> {
  return authFetch<IdentityUser>(`/auth/api/v1/users/${sub}`, { service: true });
}

export interface CreateUserInput {
  username: string;
  name: string;
  password: string;
}

export function createUser(input: CreateUserInput): Promise<IdentityUser> {
  return authFetch<IdentityUser>("/auth/api/v1/users", {
    method: "POST",
    body: input,
    service: true,
  });
}

/** Soft-delete at the auth service (also revokes all of the user's tokens). */
export function deleteUser(sub: string): Promise<{ success: boolean }> {
  return authFetch<{ success: boolean }>(`/auth/api/v1/users/${sub}`, {
    method: "DELETE",
    service: true,
  });
}

/**
 * Admin password reset (validates policy, bumps token_version, revokes
 * sessions). Idempotent: `changed` is false when the password already matched.
 */
export function resetUserPassword(
  sub: string,
  password: string,
): Promise<{ success: boolean; changed: boolean }> {
  return authFetch<{ success: boolean; changed: boolean }>(`/auth/api/v1/users/${sub}/password`, {
    method: "POST",
    body: { password },
    service: true,
  });
}

export function getAuthConfig(): Promise<AuthConfig> {
  return authFetch<AuthConfig>("/auth/api/v1/config");
}

export interface SettingDefinition {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  unit?: string;
}

export interface AuthSettings {
  settings: Record<string, number>;
  definitions: SettingDefinition[];
}

export function getAuthSettings(): Promise<AuthSettings> {
  return authFetch<AuthSettings>("/auth/api/v1/settings", { service: true });
}

export function updateAuthSettings(patch: Record<string, number>): Promise<{ settings: Record<string, number> }> {
  return authFetch<{ settings: Record<string, number> }>("/auth/api/v1/settings", {
    method: "PATCH",
    body: patch,
    service: true,
  });
}

export interface BanUserInput {
  /** Seconds until the ban lifts. Required — there is no permanent ban. */
  durationSeconds: number;
  reason?: string;
}

/** Ban (block) a user without deleting them. Timed bans lift automatically. */
export function banUser(sub: string, input: BanUserInput): Promise<IdentityUser> {
  return authFetch<IdentityUser>(`/auth/api/v1/users/${sub}/ban`, {
    method: "POST",
    body: input,
    service: true,
  });
}

export function unbanUser(sub: string): Promise<IdentityUser> {
  return authFetch<IdentityUser>(`/auth/api/v1/users/${sub}/unban`, {
    method: "POST",
    body: {},
    service: true,
  });
}

export interface IssuedAccountToken {
  token: string;
  expiresAt: number;
  purpose: string;
}

/** Mint a one-time account token for an app-defined purpose (the app delivers it). */
export function issueAccountToken(sub: string, purpose: string, ttlSeconds?: number): Promise<IssuedAccountToken> {
  return authFetch<IssuedAccountToken>(`/auth/api/v1/users/${sub}/tokens`, {
    method: "POST",
    body: ttlSeconds === undefined ? { purpose } : { purpose, ttlSeconds },
    service: true,
  });
}

export interface ConfirmedAccountToken {
  sub: string;
  username: string;
  purpose: string;
}

/**
 * Consume a one-time token for the exact purpose it was minted for. The auth
 * service returns the identity; the app applies its own effect afterwards
 * (at most once - the effect must be idempotent).
 */
export function confirmAccountToken(
  token: string,
  purpose: string,
  clientIp?: string,
): Promise<ConfirmedAccountToken> {
  return authFetch<ConfirmedAccountToken>("/auth/api/v1/tokens/confirm", {
    method: "POST",
    body: { token, purpose },
    service: true,
    clientIp,
  });
}

export function getStats(): Promise<AuthStats> {
  return authFetch<AuthStats>("/auth/api/v1/stats", { service: true });
}
