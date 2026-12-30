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

const DEFAULT_PAGE_SIZE = 20;

function invalidResponse(): never {
  throw new ApiError(200, "invalid_response");
}

function isAppRole(value: unknown): value is AppRole {
  return value === "admin" || value === "guest";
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
    isActive: typeof value.isActive === "boolean" ? value.isActive : true,
    createdAt: value.createdAt,
    updatedAt: isString(value.updatedAt) ? value.updatedAt : value.createdAt,
    deletedAt: isNullableString(value.deletedAt) ? value.deletedAt : null,
  };
}

function parseSessionSummary(value: unknown): SessionSummary | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.id) ||
    !isString(value.createdAt) ||
    !isString(value.lastSeenAt) ||
    !isFiniteNumber(value.idleExpiresAt) ||
    !isFiniteNumber(value.absoluteExpiresAt) ||
    !isString(value.clientId) ||
    !isNullableString(value.userAgent) ||
    !isNullableString(value.clientIp)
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
    revokedAt: isNullableString(value.revokedAt) ? value.revokedAt : null,
    revokeReason: isNullableString(value.revokeReason) ? value.revokeReason : null,
    current: typeof value.current === "boolean" ? value.current : false,
  };
}

function parseSessionList(value: unknown): SessionList | null {
  if (!isRecord(value) || !Array.isArray(value.items) || !isFiniteNumber(value.total)) {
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
    limit: isFiniteNumber(value.limit) ? value.limit : DEFAULT_PAGE_SIZE,
    offset: isFiniteNumber(value.offset) ? value.offset : 0,
  };
}

export async function fetchMe(signal?: AbortSignal): Promise<AppUser | null> {
  const payload = await apiGet<unknown>("/api/auth/me", signal);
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
  const payload = await apiPost<unknown>("/api/auth/login", {
    username,
    password,
  });
  if (!isRecord(payload) || !isString(payload.redirect)) invalidResponse();
  return { redirect: payload.redirect };
}

export async function logoutRequest(): Promise<void> {
  await apiPost<unknown>("/api/auth/logout", {});
}

export async function confirmVerificationRequest(token: string): Promise<{ username: string }> {
  const payload = await apiPost<unknown>("/api/auth/verify", { token });
  if (!isRecord(payload) || !isString(payload.username)) invalidResponse();
  return { username: payload.username };
}

export async function readSessionProbe(): Promise<SessionProbe> {
  const payload = await apiRequest<unknown>("/api/auth/session");
  if (!isRecord(payload) || typeof payload.authenticated !== "boolean") invalidResponse();
  return {
    authenticated: payload.authenticated,
    username: isString(payload.username) ? payload.username : null,
    isAdmin: typeof payload.isAdmin === "boolean" ? payload.isAdmin : false,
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
  return parseAuthSettings(await apiGet<unknown>("/api/admin/auth/settings", signal));
}

export async function saveAuthSettings(patch: Record<string, number>): Promise<void> {
  await apiPatch<unknown>("/api/admin/auth/settings", patch);
}

// --- Admin: users ---------------------------------------------------------

function parseModerationBan(value: unknown): ModerationBan | null {
  if (!isRecord(value) || !isFiniteNumber(value.bannedUntil)) return null;
  return {
    bannedUntil: value.bannedUntil,
    ...(isString(value.reason) ? { reason: value.reason } : {}),
    ...(isString(value.issuedBy) ? { issuedBy: value.issuedBy } : {}),
    ...(isFiniteNumber(value.issuedAt) ? { issuedAt: value.issuedAt } : {}),
    ...(isFiniteNumber(value.updatedAt) ? { updatedAt: value.updatedAt } : {}),
  };
}

function parseModerationSummary(value: unknown): ModerationSummary | null {
  if (!isRecord(value)) return null;
  const activeBanRaw = value.activeBan;
  const activeBan =
    activeBanRaw === null || activeBanRaw === undefined ? null : parseModerationBan(activeBanRaw);
  if (activeBanRaw !== null && activeBanRaw !== undefined && !activeBan) return null;
  return {
    activeBan,
    unacknowledgedWarnings: isFiniteNumber(value.unacknowledgedWarnings)
      ? value.unacknowledgedWarnings
      : 0,
    totalWarnings: isFiniteNumber(value.totalWarnings) ? value.totalWarnings : 0,
  };
}

function parseRoleMap(value: unknown): Record<string, AppRole> {
  const result: Record<string, AppRole> = {};
  if (!isRecord(value)) return result;
  for (const [key, role] of Object.entries(value)) {
    if (isAppRole(role)) result[key] = role;
  }
  return result;
}

function parseVerifiedMap(value: unknown): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  if (!isRecord(value)) return result;
  for (const [key, verified] of Object.entries(value)) {
    if (verified === true) result[key] = "";
    else if (isString(verified)) result[key] = verified;
    else if (verified === null) result[key] = null;
  }
  return result;
}

function moderationMapFrom(value: unknown): Map<string, ModerationSummary> {
  const map = new Map<string, ModerationSummary>();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isRecord(item) || !isString(item.authSub)) continue;
      const summary = parseModerationSummary(item);
      if (summary) map.set(item.authSub, summary);
    }
  } else if (isRecord(value)) {
    for (const [sub, item] of Object.entries(value)) {
      const summary = parseModerationSummary(item);
      if (summary) map.set(sub, summary);
    }
  }
  return map;
}

function extractIdentityItems(data: Record<string, unknown>): {
  rawItems: unknown[];
  total: number;
  limit: number;
} | null {
  const container = data.users ?? data.items;
  if (Array.isArray(container)) {
    return {
      rawItems: container,
      total: isFiniteNumber(data.total) ? data.total : container.length,
      limit: isFiniteNumber(data.limit)
        ? data.limit
        : isFiniteNumber(data.pageSize)
          ? data.pageSize
          : DEFAULT_PAGE_SIZE,
    };
  }
  if (isRecord(container)) {
    if (!Array.isArray(container.items)) return null;
    const rawItems = container.items;
    return {
      rawItems,
      total: isFiniteNumber(container.total) ? container.total : rawItems.length,
      limit: isFiniteNumber(container.limit)
        ? container.limit
        : isFiniteNumber(data.limit)
          ? data.limit
          : DEFAULT_PAGE_SIZE,
    };
  }
  return null;
}

function parseAdminUsersPage(value: unknown, requestedPage: number): AdminUsersPageData {
  if (!isRecord(value)) invalidResponse();
  const extracted = extractIdentityItems(value);
  if (!extracted) invalidResponse();

  const roles = parseRoleMap(value.roles);
  const verified = parseVerifiedMap(value.verified ?? value.verifiedIdentities);
  const moderation =
    moderationMapFrom(value.moderation) ??
    moderationMapFrom(value.moderationBySub) ??
    moderationMapFrom(value.moderationSummaries);

  const items: AdminUserRow[] = [];
  for (const raw of extracted.rawItems) {
    const identity = parseIdentityUser(raw);
    if (!identity || !isRecord(raw)) invalidResponse();
    const role = isAppRole(raw.role) ? raw.role : (roles[identity.sub] ?? "guest");
    const rowVerified =
      raw.verifiedAt === null || isString(raw.verifiedAt)
        ? (raw.verifiedAt as string | null)
        : raw.verified === true
          ? ""
          : (verified[identity.sub] ?? null);
    const rowModerationRaw = raw.moderation;
    const rowModeration =
      rowModerationRaw === null || rowModerationRaw === undefined
        ? (moderation.get(identity.sub) ?? null)
        : parseModerationSummary(rowModerationRaw);
    items.push({
      sub: identity.sub,
      username: identity.username,
      name: identity.name,
      bannedUntil: identity.bannedUntil,
      banReason: identity.banReason,
      createdAt: identity.createdAt,
      role,
      verifiedAt: rowVerified === "" ? "verified" : rowVerified,
      moderation: rowModeration,
    });
  }

  const passwordMinLengthRaw =
    value.passwordMinLength ??
    (isRecord(value.authConfig) ? value.authConfig.passwordMinLength : undefined);
  return {
    items,
    total: extracted.total,
    page: isFiniteNumber(value.page) ? value.page : requestedPage,
    pageSize: extracted.limit,
    passwordMinLength: isFiniteNumber(passwordMinLengthRaw) ? passwordMinLengthRaw : null,
    messageConfigured:
      typeof value.messageConfigured === "boolean" ? value.messageConfigured : true,
    moderationError: isString(value.moderationError) ? value.moderationError : null,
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
  const payload = await apiGet<unknown>(`/api/admin/users?${params.toString()}`, signal);
  return parseAdminUsersPage(payload, options.page);
}

export async function fetchDeletedUsers(
  page: number,
  signal?: AbortSignal,
): Promise<DeletedUsersPageData> {
  const payload = await apiGet<unknown>(
    `/api/admin/users/deleted?page=${encodeURIComponent(String(page))}`,
    signal,
  );
  if (!isRecord(payload)) invalidResponse();
  const rawItems = Array.isArray(payload.items)
    ? payload.items
    : isRecord(payload.users) && Array.isArray(payload.users.items)
      ? payload.users.items
      : null;
  if (!rawItems) invalidResponse();
  const items: DeletedUserRow[] = [];
  for (const raw of rawItems) {
    const identity = parseIdentityUser(raw);
    if (!identity) invalidResponse();
    items.push({
      sub: identity.sub,
      username: identity.username,
      name: identity.name,
      deletedAt: identity.deletedAt,
    });
  }
  const totalSource = isFiniteNumber(payload.total)
    ? payload.total
    : isRecord(payload.users) && isFiniteNumber(payload.users.total)
      ? payload.users.total
      : items.length;
  return {
    items,
    total: totalSource,
    page: isFiniteNumber(payload.page) ? payload.page : page,
    pageSize: isFiniteNumber(payload.limit)
      ? payload.limit
      : isFiniteNumber(payload.pageSize)
        ? payload.pageSize
        : DEFAULT_PAGE_SIZE,
  };
}

export async function fetchUserSessions(
  sub: string,
  page: number,
  signal?: AbortSignal,
): Promise<UserSessionsPageData> {
  const payload = await apiGet<unknown>(
    `/api/admin/users/${encodeURIComponent(sub)}/sessions?page=${encodeURIComponent(String(page))}`,
    signal,
  );
  if (!isRecord(payload)) invalidResponse();
  const list = parseSessionList(payload.sessions ?? payload);
  if (!list) invalidResponse();
  const username = isString(payload.username)
    ? payload.username
    : isRecord(payload.user) && isString(payload.user.username)
      ? payload.user.username
      : sub;
  return {
    username,
    items: list.items,
    total: list.total,
    page: isFiniteNumber(payload.page) ? payload.page : page,
    pageSize: list.limit,
  };
}

export async function createUser(input: CreateUserInput): Promise<void> {
  await apiPost<unknown>("/api/admin/users", input);
}

export async function deleteUser(sub: string): Promise<void> {
  await apiDelete<unknown>(`/api/admin/users/${encodeURIComponent(sub)}`);
}

export async function purgeUser(sub: string): Promise<void> {
  await apiPost<unknown>(`/api/admin/users/${encodeURIComponent(sub)}/purge`, {});
}

export async function banUser(
  sub: string,
  durationSeconds: number,
  reason?: string,
): Promise<void> {
  await apiPost<unknown>(`/api/admin/users/${encodeURIComponent(sub)}/ban`, {
    durationSeconds,
    ...(reason ? { reason } : {}),
  });
}

export async function unbanUser(sub: string): Promise<void> {
  await apiPost<unknown>(`/api/admin/users/${encodeURIComponent(sub)}/unban`, {});
}

export async function createVerificationLink(sub: string): Promise<string> {
  const payload = await apiPost<unknown>(
    `/api/admin/users/${encodeURIComponent(sub)}/verification-link`,
    {},
  );
  if (isRecord(payload) && isString(payload.link)) return payload.link;
  if (isString(payload)) return payload;
  invalidResponse();
}

export async function warnUserFromMessaging(sub: string, warningReason: string): Promise<void> {
  await apiPost<unknown>(`/api/admin/users/${encodeURIComponent(sub)}/moderation/warnings`, {
    warningReason,
  });
}

export async function banUserFromMessaging(
  sub: string,
  messagingBanDurationSeconds: number,
  messagingBanReason?: string,
): Promise<void> {
  await apiPost<unknown>(`/api/admin/users/${encodeURIComponent(sub)}/moderation/ban`, {
    messagingBanDurationSeconds,
    ...(messagingBanReason ? { messagingBanReason } : {}),
  });
}

export async function unbanUserFromMessaging(sub: string): Promise<void> {
  await apiPost<unknown>(`/api/admin/users/${encodeURIComponent(sub)}/moderation/unban`, {});
}

// --- Admin: sessions ------------------------------------------------------

export async function fetchAdminSessions(
  page: number,
  signal?: AbortSignal,
): Promise<SessionList & { page: number }> {
  const payload = await apiGet<unknown>(
    `/api/admin/sessions?page=${encodeURIComponent(String(page))}`,
    signal,
  );
  if (!isRecord(payload)) invalidResponse();
  const list = parseSessionList(payload.sessions ?? payload);
  if (!list) invalidResponse();
  return { ...list, page: isFiniteNumber(payload.page) ? payload.page : page };
}

export async function revokeSession(sessionId: string): Promise<void> {
  await apiDelete<unknown>(`/api/admin/sessions/${encodeURIComponent(sessionId)}`);
}

export async function revokeOtherSessions(): Promise<void> {
  await apiPost<unknown>("/api/admin/sessions/revoke-others", {});
}

export async function revokeUserSession(sub: string, sessionId: string): Promise<void> {
  await apiDelete<unknown>(
    `/api/admin/users/${encodeURIComponent(sub)}/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function revokeAllUserSessions(sub: string): Promise<void> {
  await apiPost<unknown>(`/api/admin/users/${encodeURIComponent(sub)}/sessions/revoke-all`, {});
}

// Re-exported for views that render identity session helpers without reaching
// into transport types.
export type { SessionSummary, SessionList };
