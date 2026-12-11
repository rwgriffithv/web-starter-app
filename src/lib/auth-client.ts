const DEFAULT_AUTH_SERVICE_URL = "http://auth:8082";
const AUTH_REQUEST_TIMEOUT_MS = 15_000;
const AUTH_HEALTH_TIMEOUT_MS = 10_000;
/** Optional admin-page reads fail fast instead of holding a hint for 15 s. */
const AUTH_OPTIONAL_READ_TIMEOUT_MS = 3_000;

import {
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isNullableNumber,
  isNullableString,
  isNumberRecord,
  isRecord,
  isString,
} from "./guards";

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
  /** Null for live accounts; set for tombstones returned by the deleted listing. */
  deletedAt: string | null;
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

/** One active refresh family ("session") for the signed-in identity. */
export interface SessionSummary {
  familyId: string;
  jti: string;
  createdAt: string;
  expiresAt: number;
  tokenVersion: number;
}

export interface SessionList {
  items: SessionSummary[];
}

export interface IdentityList {
  items: IdentityUser[];
  total: number;
  limit: number;
  offset: number;
}

export interface CountPair {
  total: number;
  active: number;
}

export interface AuthCounterSnapshot {
  requests: number;
  logins: number;
  loginFailures: number;
  refreshes: number;
  rateLimited: number;
}

export interface AuthStats {
  uptimeSeconds: number;
  counters: AuthCounterSnapshot;
  users: CountPair;
  refreshTokens: CountPair;
  settings: Record<string, number>;
}

export interface MeResponse {
  user: IdentityUser;
  expiresAt: number;
}

export interface SuccessResult {
  success: boolean;
}

export interface ChangedResult {
  success: boolean;
  changed: boolean;
}

export interface DeleteUserResult {
  success: boolean;
  purged: boolean;
}

export interface SettingsUpdateResult {
  settings: Record<string, number>;
}

export interface AuthHealth {
  status: string;
}

export interface IntrospectionResult {
  active: boolean;
  sub?: string;
  username?: string;
  name?: string;
  expiresAt?: number;
}

function isIdentityUser(value: unknown): value is IdentityUser {
  if (!isRecord(value)) return false;
  return (
    isString(value.sub) &&
    isString(value.username) &&
    isString(value.name) &&
    isBoolean(value.isActive) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isNullableNumber(value.bannedUntil) &&
    isNullableString(value.banReason) &&
    isNullableString(value.deletedAt)
  );
}

function isTokenPair(value: unknown): value is TokenPair {
  if (!isRecord(value)) return false;
  return (
    isString(value.accessToken) &&
    isFiniteNumber(value.accessExpiresAt) &&
    isString(value.refreshToken) &&
    isFiniteNumber(value.refreshExpiresAt) &&
    isIdentityUser(value.user)
  );
}

function isSessionSummary(value: unknown): value is SessionSummary {
  if (!isRecord(value)) return false;
  return (
    isString(value.familyId) &&
    isString(value.jti) &&
    isString(value.createdAt) &&
    isFiniteNumber(value.expiresAt) &&
    isFiniteNumber(value.tokenVersion)
  );
}

function isSessionList(value: unknown): value is SessionList {
  return isRecord(value) && isArrayOf(value.items, isSessionSummary);
}

function isIdentityList(value: unknown): value is IdentityList {
  if (!isRecord(value)) return false;
  return (
    isArrayOf(value.items, isIdentityUser) &&
    isFiniteNumber(value.total) &&
    isFiniteNumber(value.limit) &&
    isFiniteNumber(value.offset)
  );
}

function isAuthConfig(value: unknown): value is AuthConfig {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.passwordMinLength) &&
    isFiniteNumber(value.accessTtlSeconds) &&
    isFiniteNumber(value.refreshTtlSeconds) &&
    isFiniteNumber(value.tokenTtlSeconds)
  );
}

function isSettingDefinition(value: unknown): value is SettingDefinition {
  if (!isRecord(value)) return false;
  return (
    isString(value.key) &&
    isString(value.label) &&
    isFiniteNumber(value.default) &&
    isFiniteNumber(value.min) &&
    isFiniteNumber(value.max) &&
    (value.unit === undefined || isString(value.unit))
  );
}

function isAuthSettings(value: unknown): value is AuthSettings {
  if (!isRecord(value)) return false;
  return isNumberRecord(value.settings) && isArrayOf(value.definitions, isSettingDefinition);
}

function isCountPair(value: unknown): value is CountPair {
  return isRecord(value) && isFiniteNumber(value.total) && isFiniteNumber(value.active);
}

function isAuthCounterSnapshot(value: unknown): value is AuthCounterSnapshot {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.requests) &&
    isFiniteNumber(value.logins) &&
    isFiniteNumber(value.loginFailures) &&
    isFiniteNumber(value.refreshes) &&
    isFiniteNumber(value.rateLimited)
  );
}

function isSuccessResult(value: unknown): value is SuccessResult {
  return isRecord(value) && isBoolean(value.success);
}

function isChangedResult(value: unknown): value is ChangedResult {
  return isRecord(value) && isBoolean(value.success) && isBoolean(value.changed);
}

function isDeleteUserResult(value: unknown): value is DeleteUserResult {
  return isRecord(value) && isBoolean(value.success) && isBoolean(value.purged);
}

function isSettingsUpdateResult(value: unknown): value is SettingsUpdateResult {
  return isRecord(value) && isNumberRecord(value.settings);
}

function isMeResponse(value: unknown): value is MeResponse {
  return isRecord(value) && isIdentityUser(value.user) && isFiniteNumber(value.expiresAt);
}

function isIssuedAccountToken(value: unknown): value is IssuedAccountToken {
  if (!isRecord(value)) return false;
  return isString(value.token) && isFiniteNumber(value.expiresAt) && isString(value.purpose);
}

function isConfirmedAccountToken(value: unknown): value is ConfirmedAccountToken {
  if (!isRecord(value)) return false;
  return isString(value.sub) && isString(value.username) && isString(value.purpose);
}

function isIntrospectionResult(value: unknown): value is IntrospectionResult {
  if (!isRecord(value) || !isBoolean(value.active)) return false;
  for (const key of ["sub", "username", "name"] as const) {
    if (value[key] !== undefined && !isString(value[key])) return false;
  }
  return value.expiresAt === undefined || isFiniteNumber(value.expiresAt);
}

function isAuthStats(value: unknown): value is AuthStats {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.uptimeSeconds) &&
    isAuthCounterSnapshot(value.counters) &&
    isCountPair(value.users) &&
    isCountPair(value.refreshTokens) &&
    isNumberRecord(value.settings)
  );
}

function isAuthHealth(value: unknown): value is AuthHealth {
  return isRecord(value) && isString(value.status);
}

export class AuthServiceError extends Error {
  readonly status: number;
  /** Parsed JSON error body, when the service returned one. */
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "AuthServiceError";
    this.status = status;
    this.details = details;
  }
}

/** A 403 from login that carries the ban expiry. */
export class BannedLoginError extends AuthServiceError {
  /** Unix seconds; null when the service did not include an expiry. */
  readonly bannedUntil: number | null;

  constructor(status: number, message: string, bannedUntil: number | null) {
    super(status, message);
    this.name = "BannedLoginError";
    this.bannedUntil = bannedUntil;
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
  /** Abort the request after this many milliseconds. */
  timeoutMs?: number;
}

type Guard<T> = (value: unknown) => value is T;

/** Map a response-body read failure without leaking a raw DOMException. */
function responseBodyError(error: unknown): AuthServiceError {
  return error instanceof SyntaxError
    ? new AuthServiceError(0, "invalid auth service response")
    : new AuthServiceError(0, "auth service unavailable");
}

async function authFetch<T>(
  path: string,
  init: AuthFetchInit,
  guard: Guard<T>,
): Promise<T> {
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
    const requestInit: RequestInit = {
      method: init.method ?? "GET",
      headers: init.body !== undefined ? { ...headers, "content-type": "application/json" } : headers,
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS),
    };
    if (init.body !== undefined) requestInit.body = JSON.stringify(init.body);
    response = await fetch(`${serviceUrl()}${path}`, requestInit);
  } catch {
    throw new AuthServiceError(0, "auth service unavailable");
  }
  if (!response.ok) {
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new AuthServiceError(0, "auth service unavailable");
    }
    let message = text;
    let details: unknown;
    try {
      const parsed: unknown = JSON.parse(text);
      details = parsed;
      if (isRecord(parsed) && isString(parsed.error)) message = parsed.error;
    } catch {
      // Keep the raw body as the message.
    }
    throw new AuthServiceError(response.status, message, details);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw responseBodyError(error);
  }
  if (!guard(payload)) {
    throw new AuthServiceError(0, "invalid auth service response");
  }
  return payload;
}

/** Auth liveness check used by the one-shot seed before account work. */
export function checkHealth(): Promise<AuthHealth> {
  return authFetch<AuthHealth>("/healthz", { timeoutMs: AUTH_HEALTH_TIMEOUT_MS }, isAuthHealth);
}

export async function login(
  identifier: string,
  password: string,
  clientIp?: string,
): Promise<TokenPair> {
  try {
    return await authFetch<TokenPair>(
      "/auth/api/v1/login",
      {
        method: "POST",
        body: { identifier, password },
        ...(clientIp ? { clientIp } : {}),
      },
      isTokenPair,
    );
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 403 && error.message === "account_banned") {
      const bannedUntil =
        isRecord(error.details) && isFiniteNumber(error.details.bannedUntil)
          ? error.details.bannedUntil
          : null;
      throw new BannedLoginError(error.status, error.message, bannedUntil);
    }
    throw error;
  }
}

export function refreshTokens(refreshToken: string, clientIp?: string): Promise<TokenPair> {
  return authFetch<TokenPair>(
    "/auth/api/v1/refresh",
    {
      method: "POST",
      body: { refreshToken },
      ...(clientIp ? { clientIp } : {}),
    },
    isTokenPair,
  );
}

export function logout(refreshToken: string): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    "/auth/api/v1/logout",
    {
      method: "POST",
      body: { refreshToken },
    },
    isSuccessResult,
  );
}

/** List the signed-in user's active refresh families. */
export function listSessions(accessToken: string): Promise<SessionList> {
  return authFetch<SessionList>(
    "/auth/api/v1/sessions",
    { accessToken },
    isSessionList,
  );
}

/** Revoke one of the signed-in user's sessions by refresh family. */
export function revokeSession(
  accessToken: string,
  familyId: string,
): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    `/auth/api/v1/sessions/${encodeURIComponent(familyId)}`,
    { method: "DELETE", accessToken },
    isSuccessResult,
  );
}

export async function getIdentity(accessToken: string): Promise<IdentityUser> {
  const result = await authFetch<MeResponse>(
    "/auth/api/v1/me",
    { accessToken },
    isMeResponse,
  );
  return result.user;
}

export function introspect(accessToken: string): Promise<IntrospectionResult> {
  return authFetch<IntrospectionResult>(
    "/auth/api/v1/introspect",
    {
      method: "POST",
      body: { accessToken },
      service: true,
    },
    isIntrospectionResult,
  );
}

export function listUsers(limit = 50, offset = 0): Promise<IdentityList> {
  return authFetch<IdentityList>(
    `/auth/api/v1/users?limit=${limit}&offset=${offset}`,
    { service: true },
    isIdentityList,
  );
}

/** Tombstones: soft-deleted accounts whose usernames are still reserved. */
export function listDeletedUsers(limit = 50, offset = 0): Promise<IdentityList> {
  return authFetch<IdentityList>(
    `/auth/api/v1/users?deleted=true&limit=${limit}&offset=${offset}`,
    { service: true },
    isIdentityList,
  );
}

/** Exact username lookup via the management list filter (case-insensitive). */
export async function findUserByUsername(username: string): Promise<IdentityUser | null> {
  const result = await authFetch<IdentityList>(
    `/auth/api/v1/users?username=${encodeURIComponent(username)}&limit=1`,
    { service: true },
    isIdentityList,
  );
  return result.items[0] ?? null;
}

/**
 * Exact lookup among tombstones. A soft-deleted account keeps its username
 * reserved, so the seed must refuse rather than silently create a new one.
 */
export async function findDeletedUserByUsername(username: string): Promise<IdentityUser | null> {
  const result = await authFetch<IdentityList>(
    `/auth/api/v1/users?deleted=true&username=${encodeURIComponent(username)}&limit=1`,
    { service: true },
    isIdentityList,
  );
  return result.items[0] ?? null;
}

/** Set active state through the management API (PATCH returns the identity). */
export function setUserActive(sub: string, active: boolean): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    `/auth/api/v1/users/${encodeURIComponent(sub)}`,
    {
      method: "PATCH",
      body: { isActive: active },
      service: true,
    },
    isIdentityUser,
  );
}

/** Bump token_version and revoke all refresh tokens for one account. */
export function revokeUserTokens(sub: string): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    `/auth/api/v1/users/${encodeURIComponent(sub)}/revoke-tokens`,
    {
      method: "POST",
      body: {},
      service: true,
    },
    isSuccessResult,
  );
}

function userPath(sub: string): string {
  return `/auth/api/v1/users/${encodeURIComponent(sub)}`;
}

export function getUser(sub: string): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    userPath(sub),
    { service: true },
    isIdentityUser,
  );
}

export interface CreateUserInput {
  username: string;
  name: string;
  password: string;
}

export function createUser(input: CreateUserInput): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    "/auth/api/v1/users",
    {
      method: "POST",
      body: input,
      service: true,
    },
    isIdentityUser,
  );
}

/** Soft-delete at the auth service (also revokes all of the user's tokens). */
export function deleteUser(sub: string): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    userPath(sub),
    {
      method: "DELETE",
      service: true,
    },
    isSuccessResult,
  );
}

/** Hard-delete an already soft-deleted account (frees the username). */
export function purgeUser(sub: string): Promise<DeleteUserResult> {
  return authFetch<DeleteUserResult>(
    `${userPath(sub)}?purge=true`,
    {
      method: "DELETE",
      service: true,
    },
    isDeleteUserResult,
  );
}

/**
 * Admin password reset (validates policy, bumps token_version, revokes
 * sessions). Idempotent: `changed` is false when the password already matched.
 */
export function resetUserPassword(
  sub: string,
  password: string,
): Promise<ChangedResult> {
  return authFetch<ChangedResult>(
    `${userPath(sub)}/password`,
    {
      method: "POST",
      body: { password },
      service: true,
    },
    isChangedResult,
  );
}

export function getAuthConfig(): Promise<AuthConfig> {
  return authFetch<AuthConfig>(
    "/auth/api/v1/config",
    { timeoutMs: AUTH_OPTIONAL_READ_TIMEOUT_MS },
    isAuthConfig,
  );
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
  return authFetch<AuthSettings>(
    "/auth/api/v1/settings",
    { service: true, timeoutMs: AUTH_OPTIONAL_READ_TIMEOUT_MS },
    isAuthSettings,
  );
}

export function updateAuthSettings(patch: Record<string, number>): Promise<SettingsUpdateResult> {
  return authFetch<SettingsUpdateResult>(
    "/auth/api/v1/settings",
    {
      method: "PATCH",
      body: patch,
      service: true,
    },
    isSettingsUpdateResult,
  );
}

export interface BanUserInput {
  /** Seconds until the ban lifts. Required — there is no permanent ban. */
  durationSeconds: number;
  reason?: string;
}

/** Ban (block) a user without deleting them. Timed bans lift automatically. */
export function banUser(sub: string, input: BanUserInput): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    `${userPath(sub)}/ban`,
    {
      method: "POST",
      body: input,
      service: true,
    },
    isIdentityUser,
  );
}

export function unbanUser(sub: string): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    `${userPath(sub)}/unban`,
    {
      method: "POST",
      body: {},
      service: true,
    },
    isIdentityUser,
  );
}

export interface IssuedAccountToken {
  token: string;
  expiresAt: number;
  purpose: string;
}

/** Mint a one-time account token for an app-defined purpose (the app delivers it). */
export function issueAccountToken(sub: string, purpose: string, ttlSeconds?: number): Promise<IssuedAccountToken> {
  return authFetch<IssuedAccountToken>(
    `${userPath(sub)}/tokens`,
    {
      method: "POST",
      body: ttlSeconds === undefined ? { purpose } : { purpose, ttlSeconds },
      service: true,
    },
    isIssuedAccountToken,
  );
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
  return authFetch<ConfirmedAccountToken>(
    "/auth/api/v1/tokens/confirm",
    {
      method: "POST",
      body: { token, purpose },
      service: true,
      ...(clientIp ? { clientIp } : {}),
    },
    isConfirmedAccountToken,
  );
}

export function getStats(): Promise<AuthStats> {
  return authFetch<AuthStats>("/auth/api/v1/stats", { service: true }, isAuthStats);
}
