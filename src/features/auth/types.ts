export type AppRole = "admin" | "guest";

export interface AppUser {
  sub: string;
  username: string;
  name: string;
  bannedUntil: number | null;
  banReason: string | null;
  role: AppRole;
  createdAt: string;
}

export interface IdentityUser {
  sub: string;
  username: string;
  name: string;
  bannedUntil: number | null;
  banReason: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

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

export interface SessionSummary extends SessionInfo {
  revokedAt: string | null;
  revokeReason: string | null;
  current: boolean;
}

export interface SessionList {
  items: SessionSummary[];
  total: number;
  limit: number;
  offset: number;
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

export interface ModerationBan {
  bannedUntil: number;
  reason?: string;
  issuedBy?: string;
  issuedAt?: number;
  updatedAt?: number;
}

export interface ModerationSummary {
  activeBan: ModerationBan | null;
  unacknowledgedWarnings: number;
  totalWarnings: number;
}

export interface AdminUserRow {
  sub: string;
  username: string;
  name: string;
  bannedUntil: number | null;
  banReason: string | null;
  createdAt: string;
  role: AppRole;
  verifiedAt: string | null;
  moderation: ModerationSummary | null;
}

export interface AdminUsersPageData {
  items: AdminUserRow[];
  total: number;
  page: number;
  pageSize: number;
  passwordMinLength: number | null;
  messageConfigured: boolean;
  moderationError: string | null;
}

export interface DeletedUserRow {
  sub: string;
  username: string;
  name: string;
  deletedAt: string | null;
}

export interface DeletedUsersPageData {
  items: DeletedUserRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UserSessionsPageData {
  username: string;
  items: SessionSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SessionProbe {
  authenticated: boolean;
  username: string | null;
  isAdmin: boolean;
}

export interface CreateUserInput {
  username: string;
  name: string;
  password: string;
  role: AppRole;
}
