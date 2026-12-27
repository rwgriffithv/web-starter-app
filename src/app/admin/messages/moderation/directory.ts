import {
  AuthServiceError,
  getUser,
  searchUsers,
  type IdentitySearchResult,
  type IdentityUser,
} from "@/lib/auth-client";
import { utf8ByteLength } from "@/lib/message-crypto-protocol";
import {
  getModerationDirectory,
  logMessageFailure,
  normalizeAuthError,
  type ModerationBanStatus,
  type ModerationDirectoryDirection,
  type ModerationDirectoryPage,
  type ModerationDirectoryQuery,
  type ModerationDirectorySort,
  type ModerationWarningStatus,
} from "@/lib/message-client";
import {
  MESSAGE_MODERATION_DIRECTORY_PAGE_SIZE,
  MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS,
  MESSAGE_MODERATION_MAX_DIRECTORY_MIN_WARNINGS,
  MESSAGE_MODERATION_MAX_DIRECTORY_OFFSET,
} from "@/lib/message-moderation";

export const MODERATION_DIRECTORY_PAGE_SIZE = MESSAGE_MODERATION_DIRECTORY_PAGE_SIZE;
export const MODERATION_DIRECTORY_MAX_PAGE =
  Math.floor(MESSAGE_MODERATION_MAX_DIRECTORY_OFFSET / MODERATION_DIRECTORY_PAGE_SIZE) + 1;
export const MODERATION_DIRECTORY_MAX_MIN_WARNINGS =
  MESSAGE_MODERATION_MAX_DIRECTORY_MIN_WARNINGS;
export const MODERATION_DIRECTORY_HYDRATION_CONCURRENCY = 20;
export const MODERATION_DIRECTORY_LOOKUP_TIMEOUT_MS = 3_000;

export type DirectoryBanStatus = ModerationBanStatus;
export type DirectoryWarningStatus = ModerationWarningStatus;
export type DirectorySort = ModerationDirectorySort;
export type DirectoryDirection = ModerationDirectoryDirection;

export interface ModerationDirectoryParams {
  q: string;
  banStatus: DirectoryBanStatus;
  warningStatus: DirectoryWarningStatus;
  minWarnings: number;
  sort: DirectorySort;
  direction: DirectoryDirection;
  page: number;
}

export type ModerationDirectorySearchParams = Record<string, string | string[] | undefined>;

const BAN_STATUSES: readonly DirectoryBanStatus[] = ["any", "active", "none"];
const WARNING_STATUSES: readonly DirectoryWarningStatus[] = ["any", "active", "none"];
const SORTS: readonly DirectorySort[] = [
  "last_warning",
  "total_warnings",
  "unacknowledged_warnings",
  "last_ban",
  "ban_expiry",
];
const DIRECTIONS: readonly DirectoryDirection[] = ["asc", "desc"];

function singleString(raw: string | string[] | undefined): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

function parseQ(raw: string | string[] | undefined): string {
  const value = singleString(raw);
  if (value === undefined) return "";
  const trimmed = value.trim();
  if (trimmed === "" || utf8ByteLength(trimmed) > 128) return "";
  return trimmed;
}

function parseChoice<T extends string>(
  raw: string | string[] | undefined,
  choices: readonly T[],
  fallback: T,
): T {
  const value = singleString(raw);
  return value !== undefined && (choices as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function parseMinWarnings(raw: string | string[] | undefined): number {
  const value = singleString(raw);
  if (value === undefined || !/^\d+$/.test(value)) return 0;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) return MODERATION_DIRECTORY_MAX_MIN_WARNINGS;
  if (parsed >= MODERATION_DIRECTORY_MAX_MIN_WARNINGS) {
    return MODERATION_DIRECTORY_MAX_MIN_WARNINGS;
  }
  return parsed;
}

function parseDirectoryPage(raw: string | string[] | undefined): number {
  const value = singleString(raw);
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return 1;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) return MODERATION_DIRECTORY_MAX_PAGE;
  return Math.min(parsed, MODERATION_DIRECTORY_MAX_PAGE);
}

/** Normalize directory GET params; invalid or repeated scalar values default. */
export function parseModerationDirectoryParams(
  searchParams: ModerationDirectorySearchParams,
): ModerationDirectoryParams {
  return {
    q: parseQ(searchParams.q),
    banStatus: parseChoice(searchParams.banStatus, BAN_STATUSES, "any"),
    warningStatus: parseChoice(searchParams.warningStatus, WARNING_STATUSES, "any"),
    minWarnings: parseMinWarnings(searchParams.minWarnings),
    sort: parseChoice(searchParams.sort, SORTS, "last_warning"),
    direction: parseChoice(searchParams.dir, DIRECTIONS, "desc"),
    page: parseDirectoryPage(searchParams.page),
  };
}

export function moderationDirectoryOffset(page: number): number {
  return (page - 1) * MODERATION_DIRECTORY_PAGE_SIZE;
}

export function moderationDirectoryPageCount(total: number): number {
  return Math.min(
    Math.max(1, Math.ceil(total / MODERATION_DIRECTORY_PAGE_SIZE)),
    MODERATION_DIRECTORY_MAX_PAGE,
  );
}

/** Non-default directory state entries (no page). */
export function directoryStateEntries(
  params: ModerationDirectoryParams,
): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  if (params.q !== "") entries.push(["q", params.q]);
  if (params.banStatus !== "any") entries.push(["banStatus", params.banStatus]);
  if (params.warningStatus !== "any") entries.push(["warningStatus", params.warningStatus]);
  if (params.minWarnings !== 0) entries.push(["minWarnings", String(params.minWarnings)]);
  if (params.sort !== "last_warning") entries.push(["sort", params.sort]);
  if (params.direction !== "desc") entries.push(["dir", params.direction]);
  return entries;
}

export function hasModerationDirectoryControls(params: ModerationDirectoryParams): boolean {
  return directoryStateEntries(params).length > 0 || params.page > 1;
}

function buildHref(path: string, entries: Array<[string, string]>): string {
  const query = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value !== "") query.set(key, value);
  }
  const serialized = query.toString();
  return serialized === "" ? path : `${path}?${serialized}`;
}

export interface ModerationDirectoryHrefOptions {
  page?: number;
  preservePage?: boolean;
  cursor?: string;
  user?: string;
}

/** Build a moderation-page URL preserving the active directory state. */
export function moderationDirectoryHref(
  path: string,
  params: ModerationDirectoryParams,
  options: ModerationDirectoryHrefOptions = {},
): string {
  const entries = directoryStateEntries(params);
  if (options.preservePage === true && params.page > 1) {
    entries.push(["page", String(params.page)]);
  }
  if (options.page !== undefined && options.page > 1) {
    entries.push(["page", String(options.page)]);
  }
  if (options.cursor !== undefined) entries.push(["cursor", options.cursor]);
  if (options.user !== undefined) entries.push(["user", options.user]);
  return buildHref(path, entries);
}

export interface ModerationDirectoryIdentity {
  sub: string;
  state: "resolved" | "missing" | "unavailable";
  username?: string;
  name?: string;
}

export interface ModerationDirectoryLoaded {
  page: ModerationDirectoryPage;
  effectivePage: number;
  totalPages: number;
  identities: ReadonlyMap<string, ModerationDirectoryIdentity>;
  searchTruncated: boolean;
  searchLimit: number;
}

export type ModerationDirectoryLoadResult =
  | ({ ok: true } & ModerationDirectoryLoaded)
  | { ok: false; source: "auth" | "message"; error: unknown };

function resolvedIdentity(user: IdentityUser): ModerationDirectoryIdentity {
  if (user.deletedAt !== null) return { sub: user.sub, state: "missing" };
  return {
    sub: user.sub,
    state: "resolved",
    username: user.username,
    name: user.name,
  };
}

async function hydrateIdentities(
  subs: readonly string[],
): Promise<Map<string, ModerationDirectoryIdentity>> {
  const identities = new Map<string, ModerationDirectoryIdentity>();
  const unique = [...new Set(subs)];
  let firstFailure: unknown = null;
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      const sub = unique[index];
      if (sub === undefined) return;
      try {
        const user = await getUser(sub, { timeoutMs: MODERATION_DIRECTORY_LOOKUP_TIMEOUT_MS });
        if (user.sub !== sub) {
          identities.set(sub, { sub, state: "unavailable" });
          if (firstFailure === null) {
            firstFailure = new AuthServiceError(0, "invalid auth service response");
          }
          continue;
        }
        identities.set(sub, resolvedIdentity(user));
      } catch (error) {
        if (error instanceof AuthServiceError && error.status === 404) {
          // Deleted or unknown identities fall back to moderation metadata only.
          identities.set(sub, { sub, state: "missing" });
          continue;
        }
        identities.set(sub, { sub, state: "unavailable" });
        if (firstFailure === null) firstFailure = error;
      }
    }
  }

  const workers = Math.min(MODERATION_DIRECTORY_HYDRATION_CONCURRENCY, unique.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  if (firstFailure !== null) {
    logMessageFailure(
      "admin moderation directory identity hydration",
      normalizeAuthError(firstFailure, "lookup"),
    );
  }
  return identities;
}

function directoryQuery(
  params: ModerationDirectoryParams,
  authSubs: string[] | undefined,
  offset: number,
): ModerationDirectoryQuery {
  return {
    ...(authSubs === undefined ? {} : { authSubs }),
    limit: MODERATION_DIRECTORY_PAGE_SIZE,
    offset,
    banStatus: params.banStatus,
    warningStatus: params.warningStatus,
    minWarnings: params.minWarnings,
    sort: params.sort,
    direction: params.direction,
  };
}

async function fetchClampedDirectory(
  params: ModerationDirectoryParams,
  authSubs: string[] | undefined,
): Promise<{
  page: ModerationDirectoryPage;
  effectivePage: number;
  totalPages: number;
}> {
  const requestedPage = params.page;
  let page = await getModerationDirectory(
    directoryQuery(params, authSubs, moderationDirectoryOffset(requestedPage)),
  );
  const totalPages = moderationDirectoryPageCount(page.total);
  const effectivePage = Math.min(requestedPage, totalPages);
  if (effectivePage !== requestedPage) {
    page = await getModerationDirectory(
      directoryQuery(params, authSubs, moderationDirectoryOffset(effectivePage)),
    );
  }
  return {
    page,
    effectivePage,
    totalPages: moderationDirectoryPageCount(page.total),
  };
}

/**
 * Load one moderation directory page. Username searches fail closed on auth
 * errors; unfiltered pages hydrate identities with bounded 3 s lookups.
 */
export async function loadModerationDirectory(
  params: ModerationDirectoryParams,
): Promise<ModerationDirectoryLoadResult> {
  if (params.q !== "") {
    let search: IdentitySearchResult;
    try {
      search = await searchUsers(params.q, {
        limit: MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS,
        timeoutMs: MODERATION_DIRECTORY_LOOKUP_TIMEOUT_MS,
      });
    } catch (error) {
      return { ok: false, source: "auth", error };
    }
    const items = search.items.slice(0, MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS);
    const identities = new Map<string, ModerationDirectoryIdentity>();
    for (const user of items) {
      identities.set(user.sub, resolvedIdentity(user));
    }
    const authSubs = [...identities.keys()];
    let fetched: Awaited<ReturnType<typeof fetchClampedDirectory>>;
    try {
      fetched = await fetchClampedDirectory(params, authSubs);
    } catch (error) {
      return { ok: false, source: "message", error };
    }
    for (const user of fetched.page.users) {
      if (!identities.has(user.authSub)) {
        identities.set(user.authSub, { sub: user.authSub, state: "unavailable" });
      }
    }
    return {
      ok: true,
      ...fetched,
      identities,
      searchTruncated: search.truncated || search.items.length > items.length,
      searchLimit: MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS,
    };
  }

  let fetched: Awaited<ReturnType<typeof fetchClampedDirectory>>;
  try {
    fetched = await fetchClampedDirectory(params, undefined);
  } catch (error) {
    return { ok: false, source: "message", error };
  }
  const identities = await hydrateIdentities(fetched.page.users.map((user) => user.authSub));
  return {
    ok: true,
    ...fetched,
    identities,
    searchTruncated: false,
    searchLimit: MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS,
  };
}
