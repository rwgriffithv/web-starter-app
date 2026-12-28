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
  type JsonRecord,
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
  sessionIdleTtlSeconds: number;
  sessionAbsoluteTtlSeconds: number;
  accessTtlSeconds: number;
  tokenTtlSeconds: number;
  issuer: string;
  jwksUrl: string;
}

/** Session metadata returned by login and current-session reads. */
export interface SessionInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  idleExpiresAt: number;
  absoluteExpiresAt: number;
  clientId: string;
  userAgent: string | null;
  clientIp: string | null;
}

/** A session row as listed to a user or administrator. */
export interface SessionSummary extends SessionInfo {
  revokedAt: string | null;
  revokeReason: string | null;
  current: boolean;
}

export interface LoginResult {
  sessionToken: string;
  session: SessionInfo;
  user: IdentityUser;
}

export interface CurrentSession {
  session: SessionInfo;
  user: IdentityUser;
}

export interface AccessTokenResult {
  token: string;
  expiresAt: number;
  audience: string;
  scopes: string[];
  sessionId: string;
}

/** A scoped, short-lived credential issued by auth for a resource service. */
export interface CapabilityResult {
  token: string;
  jti: string;
  expiresAt: number;
  purpose: string;
  audience: string;
  sub: string;
}

/**
 * A purpose as stored by auth. `claimSchema` is parsed at this boundary: the
 * service returns the canonical schema as a JSON string.
 */
export interface CapabilityPurpose {
  name: string;
  audience: string;
  description: string;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  claimSchema: JsonRecord;
  revocable: boolean;
  requireIntrospection: boolean;
  maxMintsPerMinute: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  serviceMinters: string[];
  sessionMinters: string[];
}

export interface UpsertCapabilityPurposeInput {
  audience: string;
  description?: string;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  claimSchema: JsonRecord;
  revocable: boolean;
  requireIntrospection: boolean;
  maxMintsPerMinute: number;
  enabled: boolean;
  serviceMinters: string[];
  sessionMinters: string[];
}

export interface CapabilityPurposeMinters {
  serviceMinters: string[];
  sessionMinters: string[];
}

export interface MintCapabilityOptions {
  timeoutMs?: number;
}

export interface AuthReadOptions {
  timeoutMs?: number;
}

export interface UpdateOwnProfileOptions extends AuthReadOptions {
  clientIp?: string;
}

type CapabilityPurposeWire = Omit<CapabilityPurpose, "claimSchema"> & {
  claimSchema: string;
};

export interface SessionList {
  items: SessionSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface IdentityList {
  items: IdentityUser[];
  total: number;
  limit: number;
  offset: number;
  nextCursor?: string;
}

export interface IdentitySearchResult {
  items: IdentityUser[];
  total: number;
  limit: number;
  truncated: boolean;
}

export const AUTH_USER_SEARCH_MAX_LIMIT = 100;
export const AUTH_USER_SEARCH_MAX_QUERY_BYTES = 128;

export interface SearchUsersOptions extends AuthReadOptions {
  limit?: number;
}

export interface CountPair {
  total: number;
  active: number;
}

export interface AuthCounterSnapshot {
  requests: number;
  logins: number;
  loginFailures: number;
  sessionLookups: number;
  accessTokens: number;
  capabilities: number;
  rateLimited: number;
}

export interface AuthStats {
  uptimeSeconds: number;
  counters: AuthCounterSnapshot;
  users: CountPair;
  sessions: CountPair;
  clients: CountPair;
  purposes: CountPair;
  settings: Record<string, number>;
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

export interface AuthClient {
  clientId: string;
  name: string;
  kind: "first_party" | "service";
  enabled: boolean;
  canIntrospect: boolean;
  createdAt: string;
  updatedAt: string;
  audiences: string[];
  scopes: Record<string, string[]>;
}

export interface UpsertClientInput {
  name: string;
  kind: "first_party" | "service";
  enabled: boolean;
  canIntrospect?: boolean;
  audiences: string[];
  scopes: Record<string, string[]>;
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

function isStringArray(value: unknown): value is string[] {
  return isArrayOf(value, isString);
}

function isScopeMap(value: unknown): value is Record<string, string[]> {
  if (!isRecord(value)) return false;
  return Object.values(value).every(isStringArray);
}

function hasSessionInfoFields(value: Record<string, unknown>): boolean {
  return (
    isString(value.id) &&
    isString(value.createdAt) &&
    isString(value.lastSeenAt) &&
    isFiniteNumber(value.idleExpiresAt) &&
    isFiniteNumber(value.absoluteExpiresAt) &&
    isString(value.clientId) &&
    isNullableString(value.userAgent) &&
    isNullableString(value.clientIp)
  );
}

function isSessionInfo(value: unknown): value is SessionInfo {
  return isRecord(value) && hasSessionInfoFields(value);
}

function isSessionSummary(value: unknown): value is SessionSummary {
  if (!isRecord(value) || !hasSessionInfoFields(value)) return false;
  return (
    isNullableString(value.revokedAt) &&
    isNullableString(value.revokeReason) &&
    isBoolean(value.current)
  );
}

function isSessionList(value: unknown): value is SessionList {
  return (
    isRecord(value) &&
    isArrayOf(value.items, isSessionSummary) &&
    isFiniteNumber(value.total) &&
    isFiniteNumber(value.limit) &&
    isFiniteNumber(value.offset)
  );
}

function isLoginResult(value: unknown): value is LoginResult {
  if (!isRecord(value)) return false;
  return isString(value.sessionToken) && isSessionInfo(value.session) && isIdentityUser(value.user);
}

function isCurrentSession(value: unknown): value is CurrentSession {
  if (!isRecord(value)) return false;
  return isSessionInfo(value.session) && isIdentityUser(value.user);
}

function isAccessTokenResult(value: unknown): value is AccessTokenResult {
  if (!isRecord(value)) return false;
  return (
    isString(value.token) &&
    isFiniteNumber(value.expiresAt) &&
    isString(value.audience) &&
    isStringArray(value.scopes) &&
    isString(value.sessionId)
  );
}

function isCapabilityResult(value: unknown): value is CapabilityResult {
  if (!isRecord(value)) return false;
  return (
    isString(value.token) &&
    isString(value.jti) &&
    isFiniteNumber(value.expiresAt) &&
    isString(value.purpose) &&
    isString(value.audience) &&
    isString(value.sub)
  );
}

function isCapabilityPurposeWire(value: unknown): value is CapabilityPurposeWire {
  if (!isRecord(value)) return false;
  return (
    isString(value.name) &&
    isString(value.audience) &&
    isString(value.description) &&
    isFiniteNumber(value.defaultTtlSeconds) &&
    isFiniteNumber(value.maxTtlSeconds) &&
    isString(value.claimSchema) &&
    isBoolean(value.revocable) &&
    isBoolean(value.requireIntrospection) &&
    isFiniteNumber(value.maxMintsPerMinute) &&
    isBoolean(value.enabled) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isStringArray(value.serviceMinters) &&
    isStringArray(value.sessionMinters)
  );
}

function parseClaimSchema(raw: string): JsonRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AuthServiceError(0, "invalid auth service response");
  }
  if (!isRecord(parsed)) {
    throw new AuthServiceError(0, "invalid auth service response");
  }
  return parsed;
}

function capabilityPurposeFromWire(wire: CapabilityPurposeWire): CapabilityPurpose {
  return { ...wire, claimSchema: parseClaimSchema(wire.claimSchema) };
}

function isIdentityList(value: unknown): value is IdentityList {
  if (!isRecord(value)) return false;
  return (
    isArrayOf(value.items, isIdentityUser) &&
    isFiniteNumber(value.total) &&
    isFiniteNumber(value.limit) &&
    isFiniteNumber(value.offset) &&
    (value.nextCursor === undefined ||
      (isString(value.nextCursor) && parseAuthUserCursor(value.nextCursor) !== null))
  );
}

function isAuthConfig(value: unknown): value is AuthConfig {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.passwordMinLength) &&
    isFiniteNumber(value.sessionIdleTtlSeconds) &&
    isFiniteNumber(value.sessionAbsoluteTtlSeconds) &&
    isFiniteNumber(value.accessTtlSeconds) &&
    isFiniteNumber(value.tokenTtlSeconds) &&
    isString(value.issuer) &&
    isString(value.jwksUrl)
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
    isFiniteNumber(value.sessionLookups) &&
    isFiniteNumber(value.accessTokens) &&
    isFiniteNumber(value.capabilities) &&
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

function isIssuedAccountToken(value: unknown): value is IssuedAccountToken {
  if (!isRecord(value)) return false;
  return isString(value.token) && isFiniteNumber(value.expiresAt) && isString(value.purpose);
}

function isConfirmedAccountToken(value: unknown): value is ConfirmedAccountToken {
  if (!isRecord(value)) return false;
  return isString(value.sub) && isString(value.username) && isString(value.purpose);
}

function isAuthClient(value: unknown): value is AuthClient {
  if (!isRecord(value)) return false;
  return (
    isString(value.clientId) &&
    isString(value.name) &&
    (value.kind === "first_party" || value.kind === "service") &&
    isBoolean(value.enabled) &&
    isBoolean(value.canIntrospect) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isStringArray(value.audiences) &&
    isScopeMap(value.scopes)
  );
}

function isAuthStats(value: unknown): value is AuthStats {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.uptimeSeconds) &&
    isAuthCounterSnapshot(value.counters) &&
    isCountPair(value.users) &&
    isCountPair(value.sessions) &&
    isCountPair(value.clients) &&
    isCountPair(value.purposes) &&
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

/** The first-party client this app logs in as. */
export function configuredClientId(): string {
  return process.env.AUTH_CLIENT_ID?.trim() || "app";
}

interface AuthFetchInit {
  method?: string;
  body?: unknown;
  /** Attach the shared service token (management calls). */
  service?: boolean;
  /** Attach a user session token (self-service calls). */
  sessionToken?: string;
  /**
   * Client IP to assert to a backend-only service (login, token confirmation,
   * or account mutation), derived from the edge header by the app. Services
   * trust it only from a private peer; it is never read from a browser-supplied
   * value.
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
  if (init.sessionToken) {
    headers.authorization = `Bearer ${init.sessionToken}`;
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
  clientId: string = configuredClientId(),
  clientIp?: string,
): Promise<LoginResult> {
  try {
    return await authFetch<LoginResult>(
      "/auth/api/v1/sessions",
      {
        method: "POST",
        body: { identifier, password, clientId },
        ...(clientIp ? { clientIp } : {}),
      },
      isLoginResult,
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

/** Revoke the current session. Idempotent. */
export function logout(sessionToken: string): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    "/auth/api/v1/sessions/current",
    { method: "DELETE", sessionToken },
    isSuccessResult,
  );
}

/** Validate/touch the current session and return the identity. */
export function getCurrentSession(sessionToken: string): Promise<CurrentSession> {
  return authFetch<CurrentSession>(
    "/auth/api/v1/sessions/current",
    { sessionToken },
    isCurrentSession,
  );
}

/**
 * Update the signed-in user's display name only. The request body carries
 * `{ name }` and never `username`; auth retains ownership of the profile.
 */
export function updateOwnProfile(
  sessionToken: string,
  input: { name: string },
  options: UpdateOwnProfileOptions = {},
): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    "/auth/api/v1/me",
    {
      method: "PATCH",
      body: { name: input.name },
      sessionToken,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.clientIp === undefined ? {} : { clientIp: options.clientIp }),
    },
    isIdentityUser,
  );
}

/** List the signed-in user's active sessions. */
export function listSessions(
  sessionToken: string,
  limit = 50,
  offset = 0,
): Promise<SessionList> {
  return authFetch<SessionList>(
    `/auth/api/v1/sessions?limit=${limit}&offset=${offset}`,
    { sessionToken },
    isSessionList,
  );
}

/** Revoke one of the signed-in user's sessions by public session id. */
export function revokeSession(
  sessionToken: string,
  sessionId: string,
): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    `/auth/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE", sessionToken },
    isSuccessResult,
  );
}

/** Revoke every session except the current one. */
export function revokeOtherSessions(sessionToken: string): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    "/auth/api/v1/sessions/revoke-others",
    { method: "POST", body: {}, sessionToken },
    isSuccessResult,
  );
}

/**
 * Mint an audience/scope access token from the current session.
 *
 * This is a worked example of auth-server's access-token flow for a non-media
 * audience. Media authorization uses capabilities; see
 * `media-capabilities.ts` and `mintCapability`. Do not request a media
 * audience or use an access token as a media credential.
 */
export function mintAccessToken(
  sessionToken: string,
  audience: string,
  scopes: string[],
  ttlSeconds?: number,
): Promise<AccessTokenResult> {
  return authFetch<AccessTokenResult>(
    "/auth/api/v1/sessions/current/access-tokens",
    {
      method: "POST",
      body: ttlSeconds === undefined ? { audience, scopes } : { audience, scopes, ttlSeconds },
      sessionToken,
    },
    isAccessTokenResult,
  );
}

/**
 * Request a scoped capability from auth for a session minter. Auth is the only
 * signer; "mint" here means request issuance, not sign locally.
 */
export function mintCapability(
  sessionToken: string,
  purpose: string,
  claims: JsonRecord,
  ttlSeconds?: number,
  options: MintCapabilityOptions = {},
): Promise<CapabilityResult> {
  return authFetch<CapabilityResult>(
    "/auth/api/v1/capabilities",
    {
      method: "POST",
      body: ttlSeconds === undefined ? { purpose, claims } : { purpose, claims, ttlSeconds },
      sessionToken,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
    isCapabilityResult,
  );
}

/** Read a registered purpose; null when the deployment has not registered it. */
export async function getCapabilityPurpose(name: string): Promise<CapabilityPurpose | null> {
  try {
    const wire = await authFetch<CapabilityPurposeWire>(
      `/auth/api/v1/admin/capability-purposes/${encodeURIComponent(name)}`,
      { service: true },
      isCapabilityPurposeWire,
    );
    return capabilityPurposeFromWire(wire);
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/** Create or update an operator-owned capability purpose (seed/management). */
export async function upsertCapabilityPurpose(
  name: string,
  input: UpsertCapabilityPurposeInput,
): Promise<CapabilityPurpose> {
  const wire = await authFetch<CapabilityPurposeWire>(
    `/auth/api/v1/admin/capability-purposes/${encodeURIComponent(name)}`,
    { method: "PUT", body: input, service: true },
    isCapabilityPurposeWire,
  );
  return capabilityPurposeFromWire(wire);
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Add minters without removing any existing one. Auth's minter endpoint
 * replaces the set, so this is a read-modify-write union: run deployment seeds
 * serially to avoid losing a concurrent addition.
 */
export async function addCapabilityPurposeMinters(
  name: string,
  additions: CapabilityPurposeMinters,
): Promise<CapabilityPurpose> {
  const current = await getCapabilityPurpose(name);
  if (!current) {
    throw new AuthServiceError(404, "not_found");
  }
  const serviceMinters = uniqueStrings([...current.serviceMinters, ...additions.serviceMinters]);
  const sessionMinters = uniqueStrings([...current.sessionMinters, ...additions.sessionMinters]);
  if (
    serviceMinters.length === current.serviceMinters.length &&
    sessionMinters.length === current.sessionMinters.length
  ) {
    return current;
  }
  const wire = await authFetch<CapabilityPurposeWire>(
    `/auth/api/v1/admin/capability-purposes/${encodeURIComponent(name)}/minters`,
    {
      method: "PUT",
      body: { serviceMinters, sessionMinters },
      service: true,
    },
    isCapabilityPurposeWire,
  );
  return capabilityPurposeFromWire(wire);
}

/**
 * Register or update a client. Used only when the seed creates the app's
 * first-party client; existing operator-managed rows are never rewritten.
 */
export function upsertClient(clientId: string, input: UpsertClientInput): Promise<AuthClient> {
  return authFetch<AuthClient>(
    `/auth/api/v1/admin/clients/${encodeURIComponent(clientId)}`,
    {
      method: "PUT",
      body: input,
      service: true,
    },
    isAuthClient,
  );
}

/**
 * Read a client by id. Returns null when it does not exist, so the seed can
 * distinguish "create it" from "leave the operator's row alone".
 */
export async function findClient(clientId: string): Promise<AuthClient | null> {
  try {
    return await authFetch<AuthClient>(
      `/auth/api/v1/admin/clients/${encodeURIComponent(clientId)}`,
      { service: true },
      isAuthClient,
    );
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export interface AuthUserCursor {
  v: 1;
  deleted: boolean;
  at: number;
  sub: string;
}

const AUTH_USER_CURSOR_MAX_CHARS = 1_024;
const AUTH_CURSOR_SUB_PATTERN = /^[^\s\u0000-\u001f\u007f-\u009f]{1,128}$/;

/**
 * Strict opaque keyset cursor validator for the auth admin users API. Returns
 * the decoded cursor or null for malformed/canonicality-invalid input.
 */
export function parseAuthUserCursor(cursor: string): AuthUserCursor | null {
  if (
    typeof cursor !== "string" ||
    cursor.length === 0 ||
    cursor.length > AUTH_USER_CURSOR_MAX_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(cursor)
  ) {
    return null;
  }
  let decoded: Buffer;
  try {
    decoded = Buffer.from(cursor, "base64url");
  } catch {
    return null;
  }
  if (decoded.toString("base64url") !== cursor) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded.toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const keys = Object.keys(parsed);
  if (
    keys.length !== 4 ||
    !keys.every((key) => key === "v" || key === "deleted" || key === "at" || key === "sub")
  ) {
    return null;
  }
  if (
    parsed.v !== 1 ||
    !isBoolean(parsed.deleted) ||
    !isFiniteNumber(parsed.at) ||
    !Number.isSafeInteger(parsed.at) ||
    parsed.at <= 0 ||
    typeof parsed.sub !== "string" ||
    !AUTH_CURSOR_SUB_PATTERN.test(parsed.sub)
  ) {
    return null;
  }
  return {
    v: 1,
    deleted: parsed.deleted,
    at: parsed.at,
    sub: parsed.sub,
  };
}

export function isValidAuthUserCursor(
  cursor: unknown,
  deletedMode?: boolean,
): cursor is string {
  if (typeof cursor !== "string") return false;
  const parsed = parseAuthUserCursor(cursor);
  if (parsed === null) return false;
  return deletedMode === undefined || parsed.deleted === deletedMode;
}

export interface ListUsersPageOptions {
  limit?: number;
  deleted?: boolean;
  cursor?: string;
  timeoutMs?: number;
}

/**
 * Keyset-paginated admin user listing for broadcast scans. Existing offset
 * callers stay on listUsers/listDeletedUsers; cursor mode never combines with
 * offset or username filters.
 */
export function listUsersPage(options: ListUsersPageOptions = {}): Promise<IdentityList> {
  const limit = options.limit ?? 50;
  const deleted = options.deleted ?? false;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
    return Promise.reject(new AuthServiceError(0, "invalid auth user limit"));
  }
  const params = new URLSearchParams();
  if (deleted) params.set("deleted", "true");
  params.set("limit", String(limit));
  if (options.cursor !== undefined) {
    if (!isValidAuthUserCursor(options.cursor, deleted)) {
      return Promise.reject(new AuthServiceError(0, "invalid cursor"));
    }
    params.set("cursor", options.cursor);
  }
  return authFetch<IdentityList>(
    `/auth/api/v1/admin/users?${params.toString()}`,
    {
      service: true,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
    isIdentityList,
  );
}

export function listUsers(limit = 50, offset = 0): Promise<IdentityList> {
  return authFetch<IdentityList>(
    `/auth/api/v1/admin/users?limit=${limit}&offset=${offset}`,
    { service: true },
    isIdentityList,
  );
}

/**
 * Bounded admin user search over live (non-deleted) usernames/display names,
 * newest-first. Rejects blank or oversized UTF-8 queries before calling auth.
 */
export async function searchUsers(
  query: string,
  options: SearchUsersOptions = {},
): Promise<IdentitySearchResult> {
  if (typeof query !== "string") {
    throw new AuthServiceError(0, "invalid auth user search query");
  }
  const trimmed = query.trim();
  if (
    trimmed.length === 0 ||
    new TextEncoder().encode(trimmed).length > AUTH_USER_SEARCH_MAX_QUERY_BYTES
  ) {
    throw new AuthServiceError(0, "invalid auth user search query");
  }
  const limit = options.limit ?? AUTH_USER_SEARCH_MAX_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > AUTH_USER_SEARCH_MAX_LIMIT) {
    throw new AuthServiceError(0, "invalid auth user limit");
  }
  const params = new URLSearchParams();
  params.set("q", trimmed);
  params.set("limit", String(limit));
  const page = await authFetch<IdentityList>(
    `/auth/api/v1/admin/users?${params.toString()}`,
    {
      service: true,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
    isIdentityList,
  );
  return {
    items: page.items,
    total: page.total,
    limit: page.limit,
    truncated: page.total > page.items.length || page.nextCursor !== undefined,
  };
}

/** Tombstones: soft-deleted accounts whose usernames are still reserved. */
export function listDeletedUsers(limit = 50, offset = 0): Promise<IdentityList> {
  return authFetch<IdentityList>(
    `/auth/api/v1/admin/users?deleted=true&limit=${limit}&offset=${offset}`,
    { service: true },
    isIdentityList,
  );
}

/** Exact username lookup via the management list filter (case-insensitive). */
export async function findUserByUsername(
  username: string,
  options: AuthReadOptions = {},
): Promise<IdentityUser | null> {
  const result = await authFetch<IdentityList>(
    `/auth/api/v1/admin/users?username=${encodeURIComponent(username)}&limit=1`,
    {
      service: true,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
    isIdentityList,
  );
  return result.items[0] ?? null;
}

/**
 * Exact lookup among tombstones. A soft-deleted account keeps its username
 * reserved, so the seed must refuse rather than silently create a new one.
 */
export async function findDeletedUserByUsername(
  username: string,
  options: AuthReadOptions = {},
): Promise<IdentityUser | null> {
  const result = await authFetch<IdentityList>(
    `/auth/api/v1/admin/users?deleted=true&username=${encodeURIComponent(username)}&limit=1`,
    {
      service: true,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
    isIdentityList,
  );
  return result.items[0] ?? null;
}

/** Set active state through the management API (PATCH returns the identity). */
export function setUserActive(sub: string, active: boolean): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    `/auth/api/v1/admin/users/${encodeURIComponent(sub)}`,
    {
      method: "PATCH",
      body: { isActive: active },
      service: true,
    },
    isIdentityUser,
  );
}

function userPath(sub: string): string {
  return `/auth/api/v1/admin/users/${encodeURIComponent(sub)}`;
}

/** Admin view of another user's sessions (management credential). */
export function listUserSessions(
  sub: string,
  limit = 50,
  offset = 0,
): Promise<SessionList> {
  return authFetch<SessionList>(
    `${userPath(sub)}/sessions?limit=${limit}&offset=${offset}`,
    { service: true },
    isSessionList,
  );
}

/** Admin revocation of one session belonging to another user. */
export function revokeUserSession(sub: string, sessionId: string): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    `${userPath(sub)}/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE", service: true },
    isSuccessResult,
  );
}

/** Admin sign-out of every session belonging to another user. */
export function revokeUserSessions(sub: string): Promise<SuccessResult> {
  return authFetch<SuccessResult>(
    `${userPath(sub)}/sessions/revoke-all`,
    { method: "POST", body: {}, service: true },
    isSuccessResult,
  );
}

export function getUser(sub: string, options: AuthReadOptions = {}): Promise<IdentityUser> {
  return authFetch<IdentityUser>(
    userPath(sub),
    {
      service: true,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    },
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
    "/auth/api/v1/admin/users",
    {
      method: "POST",
      body: input,
      service: true,
    },
    isIdentityUser,
  );
}

/** Soft-delete at the auth service (also revokes all of the user's sessions). */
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
 * Admin password reset (validates policy, revokes sessions when changed).
 * Idempotent: `changed` is false when the password already matched.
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
    "/config",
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
    "/auth/api/v1/admin/settings",
    { service: true, timeoutMs: AUTH_OPTIONAL_READ_TIMEOUT_MS },
    isAuthSettings,
  );
}

export function updateAuthSettings(patch: Record<string, number>): Promise<SettingsUpdateResult> {
  return authFetch<SettingsUpdateResult>(
    "/auth/api/v1/admin/settings",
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
    `${userPath(sub)}/account-tokens`,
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
    "/auth/api/v1/admin/account-tokens/confirm",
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
  return authFetch<AuthStats>("/auth/api/v1/admin/stats", { service: true }, isAuthStats);
}
