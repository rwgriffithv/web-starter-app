import {
  ApiError,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiRequest,
  registerAuthUnavailableHandler,
} from "@/api/client";

export { ApiError, registerAuthUnavailableHandler };
import { isFiniteNumber, isNullableString, isRecord, isString } from "@/lib/guards";
import type {
  AdminUserRow,
  AdminUsersPageData,
  AppRole,
  AppUser,
  AuthSettings,
  CreateUserInput,
  DeletedUserRow,
  DeletedUsersPageData,
  IdentityUser,
  ModerationBan,
  ModerationSummary,
  SessionList,
  SessionProbe,
  SessionSummary,
  SettingDefinition,
  UserSessionsPageData,
} from "./types";

function invalidResponse(): never {
  throw new ApiError(200, "invalid_response");
}

function isAppRole(value: unknown): value is AppRole {
  return value === "admin" || value === "guest";
}

function isFiniteInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value);
}

function parseAppUser(value: unknown): AppUser | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.sub) ||
    !isString(value.username) ||
    !isString(value.name) ||
    !(value.bannedUntil === null || isFiniteNumber(value.bannedUntil)) ||
    !isNullableString(value.banReason) ||
    !isAppRole(value.role) ||
    !isString(value.createdAt)
  ) {
    return null;
  }
  return {
    sub: value.sub,
    username: value.username,
    name: value.name,
    bannedUntil: value.bannedUntil,
    banReason: value.banReason,
    role: value.role,
    createdAt: value.createdAt,
  };
}

function parseIdentityUser(value: unknown): IdentityUser | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.sub) ||
    !isString(value.username) ||
    !isString(value.name) ||
    !(value.bannedUntil === null || isFiniteNumber(value.bannedUntil)) ||
    !isNullableString(value.banReason) ||
    typeof value.isActive !== "boolean" ||
    !isString(value.createdAt) ||
    !isString(value.updatedAt) ||
    !("deletedAt" in value) ||
    !isNullableString(value.deletedAt)
  ) {
    return null;
  }
  return {
    sub: value.sub,
    username: value.username,
    name: value.name,
    bannedUntil: value.bannedUntil,
    banReason: value.banReason,
    isActive: value.isActive,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    deletedAt: value.deletedAt,
  };
}

function parseSessionSummary(value: unknown): SessionSummary | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.id) ||
    !isString(value.createdAt) ||
    !isString(value.lastSeenAt) ||
    !isFiniteInteger(value.idleExpiresAt) ||
    !isFiniteInteger(value.absoluteExpiresAt) ||
    !isString(value.clientId) ||
    !("userAgent" in value) ||
    !isNullableString(value.userAgent) ||
    !("clientIp" in value) ||
    !isNullableString(value.clientIp) ||
    !("revokedAt" in value) ||
    !isNullableString(value.revokedAt) ||
    !("revokeReason" in value) ||
    !isNullableString(value.revokeReason) ||
    typeof value.current !== "boolean"
  ) {
    return null;
  }
  return {
    id: value.id,
    createdAt: value.createdAt,
    lastSeenAt: value.lastSeenAt,
    idleExpiresAt: value.idleExpiresAt,
    absoluteExpiresAt: value.absoluteExpiresAt,
    clientId: value.clientId,
    userAgent: value.userAgent,
    clientIp: value.clientIp,
    revokedAt: value.revokedAt,
    revokeReason: value.revokeReason,
    current: value.current,
  };
}

function parseSessionList(value: unknown): SessionList | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.items) ||
    !isFiniteInteger(value.total) ||
    !isFiniteInteger(value.limit) ||
    !isFiniteInteger(value.offset)
  ) {
    return null;
  }
  const items: SessionSummary[] = [];
  for (const item of value.items) {
    const parsed = parseSessionSummary(item);
    if (!parsed) return null;
    items.push(parsed);
  }
  return {
    items,
    total: value.total,
    limit: value.limit,
    offset: value.offset,
  };
}

export async function fetchMe(signal?: AbortSignal): Promise<AppUser | null> {
  const payload = await apiGet("/api/auth/me", signal);
  if (!isRecord(payload) || !("user" in payload)) invalidResponse();
  if (payload.user === null) return null;
  const user = parseAppUser(payload.user);
  if (!user) invalidResponse();
  return user;
}

export async function loginRequest(
  username: string,
  password: string,
): Promise<{ redirect: string }> {
  const payload = await apiPost("/api/auth/login", {
    username,
    password,
  });
  if (!isRecord(payload) || !isString(payload.redirect)) invalidResponse();
  return { redirect: payload.redirect };
}

export async function logoutRequest(): Promise<void> {
  await apiPost("/api/auth/logout", {});
}

export async function confirmVerificationRequest(token: string): Promise<{ username: string }> {
  const payload = await apiPost("/api/auth/verify", { token });
  if (!isRecord(payload) || !isString(payload.username)) invalidResponse();
  return { username: payload.username };
}

export async function readSessionProbe(): Promise<SessionProbe> {
  const payload = await apiRequest("/api/auth/session");
  if (!isRecord(payload) || typeof payload.authenticated !== "boolean") invalidResponse();
  if (!payload.authenticated) {
    return { authenticated: false, username: null, isAdmin: false };
  }
  if (!isString(payload.username) || typeof payload.isAdmin !== "boolean") invalidResponse();
  return {
    authenticated: true,
    username: payload.username,
    isAdmin: payload.isAdmin,
  };
}

export const AUTH_PERMISSION_DENIED_MESSAGE = "You do not have permission to perform this action.";
export const AUTH_SESSION_EXPIRED_MESSAGE = "Your session expired. Sign in again.";
export const AUTH_UNAVAILABLE_MESSAGE =
  "Authentication is temporarily unavailable. Please try again shortly.";

function looksLikeHumanMessage(code: string): boolean {
  return code.includes(" ") || /^[A-Z]/.test(code) || /[.!?]$/.test(code);
}

export function describeAuthError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return fallback;
    if (error.code === "invalid_response" || error.code === "network_error") return fallback;
    if (error.code === "forbidden") return AUTH_PERMISSION_DENIED_MESSAGE;
    if (error.status === 403) {
      if (error.code.startsWith("request_failed") || !looksLikeHumanMessage(error.code)) {
        return AUTH_PERMISSION_DENIED_MESSAGE;
      }
      return error.code;
    }
    if (error.status === 401 || error.code === "unauthorized") return AUTH_SESSION_EXPIRED_MESSAGE;
    if (error.status === 503 || error.code === "auth_unavailable") return AUTH_UNAVAILABLE_MESSAGE;
    if (error.code && !error.code.startsWith("request_failed")) return error.code;
  }
  return fallback;
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export function mapUserActionError(
  error: unknown,
  fallback: string,
  passwordMinLength: number | null = null,
): string {
  if (error instanceof ApiError) {
    const code = error.code;
    if (code === "username_reserved") {
      return "That username belongs to a deleted account. Permanently delete it from Deleted accounts before reusing it.";
    }
    if (code.includes("taken") || code === "username_exists") {
      return "That username is already in use.";
    }
    if (code === "password_too_short") {
      return passwordMinLength === null
        ? "Password does not meet the minimum length."
        : `Password must be at least ${passwordMinLength} characters.`;
    }
    if (code === "invalid_username") {
      return "Username must be 3-254 characters (letters, numbers, and . _ @ + -).";
    }
    if (code === "user_not_deleted") {
      return "That account is still active. Remove it first, then delete it permanently.";
    }
    if (code === "user_not_banned" || code.includes("not_banned")) {
      return "That user is not banned.";
    }
    if (code === "password_too_short" || code.includes("password_too_short")) {
      return passwordMinLength === null
        ? "Password does not meet the minimum length."
        : `Password must be at least ${passwordMinLength} characters.`;
    }
    if (error.status === 404) return "User not found.";
  }
  return describeAuthError(error, fallback);
}

// --- Admin: auth settings -------------------------------------------------

function parseSettingDefinition(value: unknown): SettingDefinition | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.key) ||
    !isString(value.label) ||
    !isFiniteNumber(value.default) ||
    !isFiniteNumber(value.min) ||
    !isFiniteNumber(value.max) ||
    (value.unit !== undefined && !isString(value.unit))
  ) {
    return null;
  }
  return {
    key: value.key,
    label: value.label,
    default: value.default,
    min: value.min,
    max: value.max,
    ...(value.unit === undefined ? {} : { unit: value.unit }),
  };
}

function parseNumberRecord(value: unknown): Record<string, number> | null {
  if (!isRecord(value)) return null;
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!isFiniteNumber(item)) return null;
    result[key] = item;
  }
  return result;
}

function parseAuthSettings(value: unknown): AuthSettings {
  if (!isRecord(value) || !Array.isArray(value.definitions)) invalidResponse();
  const settings = parseNumberRecord(value.settings);
  if (!settings) invalidResponse();
  const definitions: SettingDefinition[] = [];
  for (const item of value.definitions) {
    const parsed = parseSettingDefinition(item);
    if (!parsed) invalidResponse();
    definitions.push(parsed);
  }
  return { settings, definitions };
}

export async function fetchAuthSettings(signal?: AbortSignal): Promise<AuthSettings> {
  return parseAuthSettings(await apiGet("/api/admin/auth/settings", signal));
}

export async function saveAuthSettings(patch: Record<string, number>): Promise<void> {
  await apiPatch("/api/admin/auth/settings", patch);
}

// --- Admin: users ---------------------------------------------------------

function parseModerationBan(value: unknown): ModerationBan | null {
  if (!isRecord(value) || !isFiniteInteger(value.bannedUntil)) return null;
  if (
    !isString(value.issuedBy) ||
    !isFiniteInteger(value.issuedAt) ||
    !isFiniteInteger(value.updatedAt)
  ) {
    return null;
  }
  let reason: string | undefined;
  if ("reason" in value) {
    if (!isString(value.reason)) return null;
    reason = value.reason;
  }
  return {
    bannedUntil: value.bannedUntil,
    ...(reason === undefined ? {} : { reason }),
    issuedBy: value.issuedBy,
    issuedAt: value.issuedAt,
    updatedAt: value.updatedAt,
  };
}

function parseModerationSummary(value: unknown): ModerationSummary | null {
  if (!isRecord(value) || !("activeBan" in value)) return null;
  const activeBanRaw = value.activeBan;
  const activeBan = activeBanRaw === null ? null : parseModerationBan(activeBanRaw);
  if (activeBanRaw !== null && !activeBan) return null;
  if (
    !isFiniteInteger(value.unacknowledgedWarnings) ||
    value.unacknowledgedWarnings < 0 ||
    !isFiniteInteger(value.totalWarnings) ||
    value.totalWarnings < 0
  ) {
    return null;
  }
  return {
    activeBan,
    unacknowledgedWarnings: value.unacknowledgedWarnings,
    totalWarnings: value.totalWarnings,
  };
}

function parseRoleMap(value: unknown): Record<string, AppRole> {
  if (!isRecord(value)) invalidResponse();
  const result: Record<string, AppRole> = {};
  for (const [key, role] of Object.entries(value)) {
    if (!isAppRole(role)) invalidResponse();
    result[key] = role;
  }
  return result;
}

function parseVerifiedMap(value: unknown): Record<string, string | null> {
  if (!isRecord(value)) invalidResponse();
  const result: Record<string, string | null> = {};
  for (const [key, verified] of Object.entries(value)) {
    if (!(verified === null || isString(verified))) invalidResponse();
    result[key] = verified;
  }
  return result;
}

function moderationMapFrom(value: unknown): Map<string, ModerationSummary> {
  const map = new Map<string, ModerationSummary>();
  if (value === null) return map;
  if (!Array.isArray(value)) invalidResponse();
  for (const item of value) {
    if (!isRecord(item) || !isString(item.authSub)) invalidResponse();
    const summary = parseModerationSummary(item);
    if (!summary) invalidResponse();
    map.set(item.authSub, summary);
  }
  return map;
}

function extractIdentityItems(data: Record<string, unknown>): {
  rawItems: unknown[];
  total: number;
  limit: number;
} {
  const container = data.items;
  if (!Array.isArray(container) || !isFiniteInteger(data.total) || !isFiniteInteger(data.limit)) {
    invalidResponse();
  }
  return { rawItems: container, total: data.total, limit: data.limit };
}

function parseAdminUsersPage(value: unknown): AdminUsersPageData {
  if (!isRecord(value)) invalidResponse();
  const extracted = extractIdentityItems(value);
  const roles = parseRoleMap(value.roles);
  const verified = parseVerifiedMap(value.verified);
  const moderation = moderationMapFrom(value.moderation);

  const items: AdminUserRow[] = [];
  for (const raw of extracted.rawItems) {
    const identity = parseIdentityUser(raw);
    if (!identity) invalidResponse();
    const role = roles[identity.sub] ?? "guest";
    items.push({
      sub: identity.sub,
      username: identity.username,
      name: identity.name,
      bannedUntil: identity.bannedUntil,
      banReason: identity.banReason,
      createdAt: identity.createdAt,
      role,
      verifiedAt: verified[identity.sub] ?? null,
      moderation: moderation.get(identity.sub) ?? null,
    });
  }

  const passwordMinLength = value.passwordMinLength;
  if (!(passwordMinLength === null || isFiniteInteger(passwordMinLength))) invalidResponse();
  if (typeof value.messageConfigured !== "boolean") invalidResponse();
  if (
    !("moderationError" in value) ||
    !(value.moderationError === null || isString(value.moderationError))
  ) {
    invalidResponse();
  }
  if (!isFiniteInteger(value.page) || !isFiniteInteger(value.pageSize)) invalidResponse();
  return {
    items,
    total: extracted.total,
    page: value.page,
    pageSize: value.pageSize,
    passwordMinLength,
    messageConfigured: value.messageConfigured,
    moderationError: value.moderationError,
  };
}

export async function fetchAdminUsers(
  options: { page: number; q?: string },
  signal?: AbortSignal,
): Promise<AdminUsersPageData> {
  const params = new URLSearchParams();
  params.set("page", String(options.page));
  const query = options.q?.trim();
  if (query) params.set("q", query);
  const payload = await apiGet(`/api/admin/users?${params.toString()}`, signal);
  return parseAdminUsersPage(payload);
}

export async function fetchDeletedUsers(
  page: number,
  signal?: AbortSignal,
): Promise<DeletedUsersPageData> {
  const payload = await apiGet(
    `/api/admin/users/deleted?page=${encodeURIComponent(String(page))}`,
    signal,
  );
  if (!isRecord(payload)) invalidResponse();
  const extracted = extractIdentityItems(payload);
  if (!isFiniteInteger(payload.page) || !isFiniteInteger(payload.pageSize)) invalidResponse();
  const items: DeletedUserRow[] = [];
  for (const raw of extracted.rawItems) {
    const identity = parseIdentityUser(raw);
    if (!identity) invalidResponse();
    items.push({
      sub: identity.sub,
      username: identity.username,
      name: identity.name,
      deletedAt: identity.deletedAt,
    });
  }
  return {
    items,
    total: extracted.total,
    page: payload.page,
    pageSize: payload.pageSize,
  };
}

export async function fetchUserSessions(
  sub: string,
  page: number,
  signal?: AbortSignal,
): Promise<UserSessionsPageData> {
  const payload = await apiGet(
    `/api/admin/users/${encodeURIComponent(sub)}/sessions?page=${encodeURIComponent(String(page))}`,
    signal,
  );
  if (!isRecord(payload)) invalidResponse();
  if (
    !isString(payload.username) ||
    !isFiniteInteger(payload.page) ||
    !isFiniteInteger(payload.pageSize)
  ) {
    invalidResponse();
  }
  const list = parseSessionList(payload.sessions);
  if (!list || !isFiniteInteger(payload.total) || payload.total !== list.total) invalidResponse();
  return {
    username: payload.username,
    items: list.items,
    total: list.total,
    page: payload.page,
    pageSize: payload.pageSize,
  };
}

export async function createUser(input: CreateUserInput): Promise<void> {
  await apiPost("/api/admin/users", input);
}

export async function deleteUser(sub: string): Promise<void> {
  await apiDelete(`/api/admin/users/${encodeURIComponent(sub)}`);
}

export async function purgeUser(sub: string): Promise<void> {
  await apiPost(`/api/admin/users/${encodeURIComponent(sub)}/purge`, {});
}

export async function banUser(
  sub: string,
  durationSeconds: number,
  reason?: string,
): Promise<void> {
  await apiPost(`/api/admin/users/${encodeURIComponent(sub)}/ban`, {
    durationSeconds,
    ...(reason ? { reason } : {}),
  });
}

export async function unbanUser(sub: string): Promise<void> {
  await apiPost(`/api/admin/users/${encodeURIComponent(sub)}/unban`, {});
}

export async function createVerificationLink(sub: string): Promise<string> {
  const payload = await apiPost(
    `/api/admin/users/${encodeURIComponent(sub)}/verification-link`,
    {},
  );
  if (!isRecord(payload) || !isString(payload.link)) invalidResponse();
  return payload.link;
}

export async function warnUserFromMessaging(sub: string, warningReason: string): Promise<void> {
  await apiPost(`/api/admin/users/${encodeURIComponent(sub)}/moderation/warnings`, {
    warningReason,
  });
}

export async function banUserFromMessaging(
  sub: string,
  messagingBanDurationSeconds: number,
  messagingBanReason?: string,
): Promise<void> {
  await apiPost(`/api/admin/users/${encodeURIComponent(sub)}/moderation/ban`, {
    messagingBanDurationSeconds,
    ...(messagingBanReason ? { messagingBanReason } : {}),
  });
}

export async function unbanUserFromMessaging(sub: string): Promise<void> {
  await apiPost(`/api/admin/users/${encodeURIComponent(sub)}/moderation/unban`, {});
}

// --- Admin: sessions ------------------------------------------------------

export async function fetchAdminSessions(
  page: number,
  signal?: AbortSignal,
): Promise<SessionList & { page: number }> {
  const payload = await apiGet(
    `/api/admin/sessions?page=${encodeURIComponent(String(page))}`,
    signal,
  );
  if (!isRecord(payload)) invalidResponse();
  if (!isFiniteInteger(payload.page)) invalidResponse();
  const list = parseSessionList(payload.sessions);
  if (!list) invalidResponse();
  return { ...list, page: payload.page };
}

export async function revokeSession(sessionId: string): Promise<void> {
  await apiDelete(`/api/admin/sessions/${encodeURIComponent(sessionId)}`);
}

export async function revokeOtherSessions(): Promise<void> {
  await apiPost("/api/admin/sessions/revoke-others", {});
}

export async function revokeUserSession(sub: string, sessionId: string): Promise<void> {
  await apiDelete(
    `/api/admin/users/${encodeURIComponent(sub)}/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function revokeAllUserSessions(sub: string): Promise<void> {
  await apiPost(`/api/admin/users/${encodeURIComponent(sub)}/sessions/revoke-all`, {});
}

// Re-exported for views that render identity session helpers without reaching
// into transport types.
export type { SessionSummary, SessionList };
