import { ApiError, apiGet } from "@/api/client";
import { isFiniteNumber, isRecord, isString } from "@/lib/guards";
import { isMediaManifest, MEDIA_ID_PATTERN, type MediaManifest } from "@/lib/media-manifest";
import type { AdminUserRow, AppRole } from "@/features/auth/types";

export interface DashboardMediaStats {
  referencedMedia: number;
  totalAssets: number;
  storageBytes: number;
  references: number;
}

export interface DashboardData {
  totalUsers: number;
  usableAdmins: number;
  recentUsers: AdminUserRow[];
  roles: Record<string, AppRole>;
  mediaStats: DashboardMediaStats | null;
}

export interface AdminBackground {
  mediaId: string;
  manifest: MediaManifest;
  capability?: string;
}

export interface AdminSettingsData {
  siteName: string;
  databasePath: string | null;
}

function invalidResponse(): never {
  throw new ApiError(200, "invalid_response");
}

function isAppRole(value: unknown): value is AppRole {
  return value === "admin" || value === "guest";
}

function parseRoleMap(value: unknown): Record<string, AppRole> {
  const result: Record<string, AppRole> = {};
  if (!isRecord(value)) return result;
  for (const [key, role] of Object.entries(value)) {
    if (isAppRole(role)) result[key] = role;
  }
  return result;
}

function parseRecentUser(value: unknown): AdminUserRow | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.sub) ||
    !isString(value.username) ||
    !isString(value.name) ||
    !isString(value.createdAt)
  ) {
    return null;
  }
  const role = isAppRole(value.role) ? value.role : "guest";
  const verifiedAt =
    value.verifiedAt === null
      ? null
      : isString(value.verifiedAt)
        ? value.verifiedAt
        : value.verified === true
          ? "verified"
          : null;
  return {
    sub: value.sub,
    username: value.username,
    name: value.name,
    bannedUntil: isFiniteNumber(value.bannedUntil) ? value.bannedUntil : null,
    banReason: typeof value.banReason === "string" ? value.banReason : null,
    createdAt: value.createdAt,
    role,
    verifiedAt,
    moderation: null,
  };
}

function parseMediaStats(value: unknown): DashboardMediaStats | null {
  if (!isRecord(value)) return null;
  const storage = isRecord(value.storage) ? value.storage : null;
  const referencedMedia = isFiniteNumber(value.referencedMedia)
    ? value.referencedMedia
    : storage && isFiniteNumber(storage.media)
      ? storage.media
      : null;
  const totalAssets = isFiniteNumber(value.totalAssets)
    ? value.totalAssets
    : storage && isFiniteNumber(storage.assets)
      ? storage.assets
      : null;
  const storageBytes = isFiniteNumber(value.storageBytes)
    ? value.storageBytes
    : storage && isFiniteNumber(storage.bytes)
      ? storage.bytes
      : null;
  const references = isFiniteNumber(value.references)
    ? value.references
    : isRecord(value.storage) && isFiniteNumber(value.storage.references)
      ? value.storage.references
      : null;
  if (
    referencedMedia === null ||
    totalAssets === null ||
    storageBytes === null ||
    references === null
  ) {
    return null;
  }
  return { referencedMedia, totalAssets, storageBytes, references };
}

function extractNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (isFiniteNumber(value)) return value;
  }
  return null;
}

function parseDashboard(value: unknown): DashboardData {
  if (!isRecord(value)) invalidResponse();
  const stats = isRecord(value.stats) ? value.stats : null;
  const users = stats && isRecord(stats.users) ? stats.users : null;
  const totalUsers =
    extractNumber(
      value.totalUsers,
      users ? users.total : undefined,
      isRecord(value.users) ? value.users.total : undefined,
    ) ?? 0;
  const usableAdmins =
    extractNumber(
      value.usableAdmins,
      value.admins,
      value.adminCount,
      isRecord(value.admins) ? value.admins.usable : undefined,
    ) ?? 0;

  let rawRecent: unknown[] | null = null;
  if (Array.isArray(value.recentUsers)) rawRecent = value.recentUsers;
  else if (isRecord(value.recentUsers) && Array.isArray(value.recentUsers.items)) {
    rawRecent = value.recentUsers.items;
  }
  if (!rawRecent) rawRecent = [];

  const roles = parseRoleMap(value.roles);
  const recentUsers: AdminUserRow[] = [];
  for (const raw of rawRecent) {
    const user = parseRecentUser(raw);
    if (!user) invalidResponse();
    const role = isRecord(raw) && isAppRole(raw.role) ? raw.role : (roles[user.sub] ?? user.role);
    recentUsers.push({
      ...user,
      role,
      verifiedAt: isRecord(raw) && raw.verified === true ? "verified" : user.verifiedAt,
    });
  }

  const mediaStatsRaw = value.mediaStats ?? value.media;
  return {
    totalUsers,
    usableAdmins,
    recentUsers,
    roles,
    mediaStats: parseMediaStats(mediaStatsRaw),
  };
}

export async function fetchDashboard(signal?: AbortSignal): Promise<DashboardData> {
  return parseDashboard(await apiGet<unknown>("/api/admin/dashboard", signal));
}

function parseAdminSettings(value: unknown): AdminSettingsData {
  if (!isRecord(value) || !isString(value.siteName)) invalidResponse();
  const databasePath = isString(value.databasePath)
    ? value.databasePath
    : isString(value.database)
      ? value.database
      : isString(value.databaseUrl)
        ? value.databaseUrl.replace(/^file:/, "")
        : null;
  return { siteName: value.siteName, databasePath };
}

export async function fetchAdminSettings(signal?: AbortSignal): Promise<AdminSettingsData> {
  return parseAdminSettings(await apiGet<unknown>("/api/admin/settings", signal));
}

function parseAdminBackground(value: unknown): AdminBackground | null {
  if (value === null || value === undefined) return null;
  if (
    !isRecord(value) ||
    !isString(value.mediaId) ||
    !MEDIA_ID_PATTERN.test(value.mediaId) ||
    !isMediaManifest(value.manifest) ||
    (value.capability !== undefined && !isString(value.capability))
  ) {
    invalidResponse();
  }
  return {
    mediaId: value.mediaId,
    manifest: value.manifest,
    ...(value.capability === undefined ? {} : { capability: value.capability }),
  };
}

export async function fetchAdminBackgrounds(
  signal?: AbortSignal,
): Promise<{ admin: AdminBackground | null }> {
  const payload = await apiGet<unknown>("/api/admin/backgrounds", signal);
  if (!isRecord(payload) || !("admin" in payload)) invalidResponse();
  return { admin: parseAdminBackground(payload.admin) };
}
