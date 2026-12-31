import { ApiError, apiGet } from "@/api/client";
import { isFiniteNumber, isRecord, isString } from "@/lib/guards";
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

export interface AdminSettingsData {
  siteName: string;
}

function invalidResponse(): never {
  throw new ApiError(200, "invalid_response");
}

function isAppRole(value: unknown): value is AppRole {
  return value === "admin" || value === "guest";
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

function parseRecentUser(value: unknown): AdminUserRow | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.sub) ||
    !isString(value.username) ||
    !isString(value.name) ||
    !isString(value.createdAt) ||
    !(value.bannedUntil === null || isFiniteNumber(value.bannedUntil)) ||
    !(value.banReason === null || isString(value.banReason)) ||
    !isAppRole(value.role)
  ) {
    return null;
  }
  return {
    sub: value.sub,
    username: value.username,
    name: value.name,
    bannedUntil: value.bannedUntil,
    banReason: value.banReason,
    createdAt: value.createdAt,
    role: value.role,
    verifiedAt: null,
    moderation: null,
  };
}

function parseMediaStats(value: unknown): DashboardMediaStats | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.referencedMedia) ||
    !isFiniteNumber(value.totalAssets) ||
    !isFiniteNumber(value.storageBytes) ||
    !isFiniteNumber(value.references)
  ) {
    return null;
  }
  return {
    referencedMedia: value.referencedMedia,
    totalAssets: value.totalAssets,
    storageBytes: value.storageBytes,
    references: value.references,
  };
}

function parseDashboard(value: unknown): DashboardData {
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.totalUsers) ||
    !isFiniteNumber(value.usableAdmins) ||
    !Array.isArray(value.recentUsers)
  ) {
    invalidResponse();
  }
  const roles = parseRoleMap(value.roles);
  const recentUsers: AdminUserRow[] = [];
  for (const raw of value.recentUsers) {
    const user = parseRecentUser(raw);
    if (!user) invalidResponse();
    recentUsers.push(user);
  }
  const mediaStats = value.mediaStats === undefined ? null : parseMediaStats(value.mediaStats);
  return {
    totalUsers: value.totalUsers,
    usableAdmins: value.usableAdmins,
    recentUsers,
    roles,
    mediaStats,
  };
}

export async function fetchDashboard(signal?: AbortSignal): Promise<DashboardData> {
  return parseDashboard(await apiGet("/api/admin/dashboard", signal));
}

function parseAdminSettings(value: unknown): AdminSettingsData {
  if (!isRecord(value) || !isString(value.siteName)) invalidResponse();
  return { siteName: value.siteName };
}

export async function fetchAdminSettings(signal?: AbortSignal): Promise<AdminSettingsData> {
  return parseAdminSettings(await apiGet("/api/admin/settings", signal));
}
