/**
 * Admin messages API module. All requests go through the shared browser client
 * as standard `{ success, data }` BFF envelopes; payloads are validated once
 * here and mapped into domain types from admin-types.
 */
import { apiGet, apiPatch, apiPost, apiPut } from "../../api/client";
import type { ActionState } from "@/lib/action-state";
import { isRecord } from "@/lib/guards";
import { MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS } from "@/lib/message-moderation";
import {
  AdminPayloadError,
  DEFAULT_MESSAGE_LABEL_CATALOG,
  MESSAGE_LABEL_CATALOG_MAX_GROUPS,
  MESSAGE_LABEL_CATALOG_MAX_THREADS,
  MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT,
  type AdminBroadcastRecord,
  type AdminEmailJobsList,
  type AdminModerationPageData,
  type AdminPayloadError as _AdminPayloadErrorType,
  type BroadcastActionOutcome,
  type BroadcastProgress,
  type BroadcastStartFields,
  type EmailJobFilterState,
  type FanoutJobsList,
  type GcRun,
  type GroupList,
  type LabelCatalogFields,
  type MessageBroadcastStatus,
  type MessageLabelCatalog,
  type MessageLabelCatalogState,
  type MessageSettings,
  type MessageStats,
  type ModerationDirectoryLoaded,
  type ModerationDirectoryParams,
  type ModerationEventsList,
  type ModerationLexicon,
  type ModerationUserDetail,
  type SettingsFormFields,
  adminErrorMessage,
  cloneLabelCatalog,
  defaultLabelCatalogState,
  directoryStateEntries,
  parseAdminEmailJobsList,
  parseBroadcastActionOutcome,
  parseBroadcastRecord,
  parseFanoutAdminJob,
  parseGcStatus,
  parseGroupNonAdminCap,
  parseMessageGroup,
  parseMessageSettings,
  parseMessageStats,
  parseModerationAdminWarning,
  parseModerationDirectoryIdentities,
  parseModerationDirectoryPage,
  parseModerationEventsList,
  parseModerationLexicon,
  parseModerationUserDetail,
  parseReturnedLabelCatalogState,
  queryHref,
  validateMessageLabelCatalog,
} from "./admin-types";

export {
  adminErrorMessage,
  validateLabelCatalogFormFields,
  validateMessageSettingsFields,
} from "./admin-types";

export interface AdminMessagesPageData {
  stats: MessageStats | null;
  statsError: string | null;
  settings: MessageSettings | null;
  settingsError: string | null;
  labelCatalog: MessageLabelCatalogState;
  nonAdminCap: number;
  maxGroups: number;
  maxThreads: number;
}

export type LabelCatalogSaveOutcome = ActionState & {
  catalog?: MessageLabelCatalog;
  nonAdminCap?: number;
};

export type GcOutcome =
  | { success: true; run: GcRun }
  | { success: false; error: string; probeStatus?: boolean };

export interface AdminGroupsPageData {
  configured: boolean;
  catalog: MessageLabelCatalog;
  nonAdminCap: number;
  groups: GroupList | null;
  groupsError: string | null;
  fanout: FanoutJobsList | null;
  fanoutError: string | null;
}

export interface AdminBroadcastPageData {
  configured: boolean;
  storageError: string | null;
  records: AdminBroadcastRecord[];
  current: AdminBroadcastRecord | null;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function isTransientGcFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const status =
    "status" in error && typeof (error as { status?: unknown }).status === "number"
      ? (error as { status: number }).status
      : null;
  const code =
    "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : null;
  if (status === 0 || status === 408 || (status !== null && status >= 500)) return true;
  if (
    code === "timeout" ||
    code === "unavailable" ||
    code === "service_unavailable" ||
    code === "network_error"
  ) {
    return true;
  }
  if (code !== null) {
    const lowered = code.toLowerCase();
    if (lowered.includes("timed out") || lowered.includes("is unavailable")) return true;
  }
  return false;
}

function errorText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max
    ? value
    : fallback;
}

function parseLabelCatalogStateField(raw: unknown): MessageLabelCatalogState {
  if (raw === undefined || raw === null) return defaultLabelCatalogState();
  if (isRecord(raw) && "catalog" in raw) {
    const parsed = parseReturnedLabelCatalogState(raw.catalog);
    const rawWarnings = Array.isArray(raw.warnings)
      ? raw.warnings.filter((item): item is string => typeof item === "string")
      : [];
    return {
      catalog: parsed.catalog,
      warnings: rawWarnings.length > 0 ? rawWarnings : parsed.warnings,
      readable: typeof raw.readable === "boolean" ? raw.readable : parsed.readable,
    };
  }
  return parseReturnedLabelCatalogState(raw);
}

function parseAdminMessagesPageData(value: unknown): AdminMessagesPageData {
  if (!isRecord(value)) throw new AdminPayloadError();

  let stats: MessageStats | null = null;
  let statsError = errorText(value.statsError);
  if (value.stats !== undefined && value.stats !== null) {
    try {
      stats = parseMessageStats(value.stats);
    } catch {
      stats = null;
      statsError ??= "The message service is unavailable. Try again shortly.";
    }
  }
  if (stats === null && statsError === null) {
    statsError = "The message service is unavailable. Try again shortly.";
  }

  let settings: MessageSettings | null = null;
  let settingsError = errorText(value.settingsError);
  if (value.settings !== undefined && value.settings !== null) {
    try {
      settings = parseMessageSettings(value.settings);
    } catch {
      settings = null;
      settingsError ??= "The message service is unavailable. Try again shortly.";
    }
  }
  if (settings === null && settingsError === null) {
    settingsError = "The message service is unavailable. Try again shortly.";
  }

  const rawLabel =
    value.labelCatalog ??
    value.labelCatalogState ??
    (value.catalog !== undefined
      ? { catalog: value.catalog, warnings: value.warnings, readable: value.readable }
      : undefined);
  const labelCatalog = parseLabelCatalogStateField(rawLabel);
  const rawCap = value.nonAdminCap ?? (isRecord(rawLabel) ? rawLabel.nonAdminCap : undefined);
  const capParsed = parseGroupNonAdminCap(
    typeof rawCap === "number" || typeof rawCap === "string" ? rawCap : undefined,
  );
  return {
    stats,
    statsError,
    settings,
    settingsError,
    labelCatalog,
    nonAdminCap: capParsed.ok ? capParsed.value : MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT,
    maxGroups: positiveInt(value.maxGroups, MESSAGE_LABEL_CATALOG_MAX_GROUPS, 1000),
    maxThreads: positiveInt(value.maxThreads, MESSAGE_LABEL_CATALOG_MAX_THREADS, 1000),
  };
}

function parseLabelCatalogSaveData(value: unknown): {
  catalog?: MessageLabelCatalog;
  nonAdminCap?: number;
} {
  if (value === null || value === undefined) return {};
  if (!isRecord(value)) throw new AdminPayloadError();
  const rawCatalog =
    value.catalog ??
    (isRecord(value.labelCatalog) ? value.labelCatalog.catalog : undefined) ??
    (isRecord(value.labelCatalogState) ? value.labelCatalogState.catalog : undefined) ??
    (value.groups !== undefined && value.threads !== undefined ? value : undefined);
  let catalog: MessageLabelCatalog | undefined;
  if (rawCatalog !== undefined) {
    const parsed = validateMessageLabelCatalog(rawCatalog);
    if (parsed.ok) catalog = parsed.catalog;
  }
  const rawCap =
    value.nonAdminCap ??
    (isRecord(value.labelCatalog) ? value.labelCatalog.nonAdminCap : undefined);
  const capParsed = parseGroupNonAdminCap(
    typeof rawCap === "number" || typeof rawCap === "string" ? rawCap : undefined,
  );
  return {
    ...(catalog === undefined ? {} : { catalog }),
    ...(capParsed.ok && (typeof rawCap === "number" || typeof rawCap === "string")
      ? { nonAdminCap: capParsed.value }
      : {}),
  };
}

function parseGroupListValue(value: unknown): GroupList | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || !Array.isArray(value.groups)) {
    throw new AdminPayloadError();
  }
  return {
    groups: value.groups.map((item) => parseMessageGroup(item)),
    ...(typeof value.nextCursor === "string" ? { nextCursor: value.nextCursor } : {}),
  };
}

function parseFanoutListValue(value: unknown): FanoutJobsList | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || !Array.isArray(value.jobs)) {
    throw new AdminPayloadError();
  }
  return {
    jobs: value.jobs.map((item) => parseFanoutAdminJob(item)),
    ...(typeof value.nextCursor === "string" ? { nextCursor: value.nextCursor } : {}),
  };
}

function parseGroupsPageData(value: unknown): AdminGroupsPageData {
  if (!isRecord(value)) throw new AdminPayloadError();
  const rawCatalog = value.catalog ?? value.labelCatalog ?? value.labelCatalogState;
  const labelState = parseLabelCatalogStateField(rawCatalog);
  const rawCap = value.nonAdminCap ?? (isRecord(rawCatalog) ? rawCatalog.nonAdminCap : undefined);
  const capParsed = parseGroupNonAdminCap(
    typeof rawCap === "number" || typeof rawCap === "string" ? rawCap : undefined,
  );
  const rawGroups = value.groupsResult ?? value.groupList ?? value.groups;
  const groups = parseGroupListValue(rawGroups);
  const rawFanout = value.fanoutResult ?? value.fanoutJobs ?? value.failedFanout ?? value.fanout;
  const fanout = parseFanoutListValue(rawFanout);
  return {
    configured: typeof value.configured === "boolean" ? value.configured : true,
    catalog: labelState.catalog,
    nonAdminCap: capParsed.ok ? capParsed.value : MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT,
    groups,
    groupsError: errorText(value.groupsError),
    fanout,
    fanoutError: errorText(value.fanoutError),
  };
}

function parseModerationDirectoryData(
  raw: unknown,
  requestedPage: number,
): ModerationDirectoryLoaded | null {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) throw new AdminPayloadError();
  const pageRaw = isRecord(raw.page) ? raw.page : raw;
  const page = parseModerationDirectoryPage(pageRaw);
  const totalPages =
    typeof raw.totalPages === "number" &&
    Number.isSafeInteger(raw.totalPages) &&
    raw.totalPages >= 1
      ? raw.totalPages
      : Math.min(
          Math.max(1, Math.ceil(page.total / Math.max(1, page.limit))),
          Math.floor(1_000_000 / Math.max(1, page.limit)) + 1,
        );
  const effectivePage =
    typeof raw.effectivePage === "number" &&
    Number.isSafeInteger(raw.effectivePage) &&
    raw.effectivePage >= 1
      ? raw.effectivePage
      : Math.min(requestedPage, totalPages);
  const identities = parseModerationDirectoryIdentities(raw.identities);
  if (identities.size === 0) {
    for (const user of page.users) {
      if (!identities.has(user.authSub)) {
        identities.set(user.authSub, { sub: user.authSub, state: "unavailable" });
      }
    }
  }
  // Ensure every user in the page has an identity entry so views can fall back.
  for (const user of page.users) {
    if (!identities.has(user.authSub)) {
      identities.set(user.authSub, { sub: user.authSub, state: "unavailable" });
    }
  }
  return {
    page,
    effectivePage,
    totalPages,
    identities,
    searchTruncated: raw.searchTruncated === true,
    searchLimit: positiveInt(
      raw.searchLimit,
      MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS,
      MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS,
    ),
  };
}

function parseViewerSub(value: Record<string, unknown>): string | null {
  if (typeof value.viewerSub === "string") return value.viewerSub;
  if (typeof value.currentUserSub === "string") return value.currentUserSub;
  if (typeof value.currentUser === "string") return value.currentUser;
  if (isRecord(value.currentUser) && typeof value.currentUser.sub === "string") {
    return value.currentUser.sub;
  }
  if (isRecord(value.user) && typeof value.user.sub === "string") return value.user.sub;
  return null;
}

function parseModerationPageData(value: unknown, requestedPage: number): AdminModerationPageData {
  if (!isRecord(value)) throw new AdminPayloadError();

  let lexicon: ModerationLexicon | null = null;
  let lexiconError = errorText(value.lexiconError);
  if (value.lexicon !== undefined && value.lexicon !== null) {
    try {
      lexicon = parseModerationLexicon(value.lexicon);
    } catch {
      lexicon = null;
      lexiconError ??= "The message service is unavailable. Try again shortly.";
    }
  }

  let directory: ModerationDirectoryLoaded | null = null;
  let directoryError = errorText(value.directoryError);
  if (value.directory !== undefined && value.directory !== null) {
    try {
      directory = parseModerationDirectoryData(value.directory, requestedPage);
    } catch {
      directory = null;
      directoryError ??= "The message service is unavailable. Try again shortly.";
    }
  }

  let events: ModerationEventsList | null = null;
  let eventsError = errorText(value.eventsError);
  const rawEvents = value.events;
  if (rawEvents !== undefined && rawEvents !== null) {
    try {
      events = parseModerationEventsList(rawEvents);
    } catch {
      events = null;
      eventsError ??= "The message service is unavailable. Try again shortly.";
    }
  }

  let userDetail: ModerationUserDetail | null = null;
  let userError = errorText(value.userError);
  const rawUser = value.userDetail ?? value.user;
  if (rawUser !== undefined && rawUser !== null) {
    try {
      userDetail = parseModerationUserDetail(rawUser);
    } catch {
      userDetail = null;
      userError ??= "The message service is unavailable. Try again shortly.";
    }
  }

  return {
    lexicon,
    lexiconError,
    directory,
    directoryError,
    events,
    eventsError,
    userDetail,
    userError,
    viewerSub: parseViewerSub(value),
  };
}

function parseBroadcastPageData(value: unknown): AdminBroadcastPageData {
  if (!isRecord(value)) throw new AdminPayloadError();
  const viewerSub = parseViewerSub(value);
  const rawRecords = value.records ?? value.broadcastRecords;
  if (rawRecords !== undefined && !Array.isArray(rawRecords)) throw new AdminPayloadError();
  const records = (rawRecords ?? []).map((item) => parseBroadcastRecord(item, viewerSub));
  const currentRaw = value.current;
  const current =
    currentRaw === undefined || currentRaw === null
      ? null
      : parseBroadcastRecord(currentRaw, viewerSub);
  return {
    configured: typeof value.configured === "boolean" ? value.configured : true,
    storageError: errorText(value.storageError),
    records,
    current,
  };
}

function parseProgress(value: unknown): BroadcastProgress | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.entryCount !== "number" ||
    !Number.isSafeInteger(value.entryCount) ||
    typeof value.eligibleCount !== "number" ||
    !Number.isSafeInteger(value.eligibleCount)
  ) {
    return undefined;
  }
  return {
    advanced: value.advanced === true,
    entryCount: value.entryCount,
    eligibleCount: value.eligibleCount,
  };
}

function parseBroadcastOutcome(
  value: unknown,
  fallbackBroadcastId?: string,
): BroadcastActionOutcome {
  const outcome = parseBroadcastActionOutcome(value, fallbackBroadcastId);
  if (isRecord(value) && value.progress !== undefined && outcome.progress === undefined) {
    const progress = parseProgress(value.progress);
    if (progress !== undefined) {
      return { ...outcome, progress };
    }
  }
  return outcome;
}

async function performAction<T>(
  operation: () => Promise<T>,
  context: "admin" | "gc" = "admin",
): Promise<{ success: true; data: T } | { success: false; error: string }> {
  try {
    return { success: true, data: await operation() };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return { success: false, error: adminErrorMessage(error, context) };
  }
}

export async function fetchAdminMessagesPage(signal?: AbortSignal): Promise<AdminMessagesPageData> {
  const data = await apiGet<unknown>("/api/admin/messages", signal);
  return parseAdminMessagesPageData(data);
}

export async function fetchAdminGroupsPage(
  options: { cursor?: string; fanoutCursor?: string } = {},
  signal?: AbortSignal,
): Promise<AdminGroupsPageData> {
  const path = queryHref("/api/admin/messages/groups", [
    ["cursor", options.cursor],
    ["fanoutCursor", options.fanoutCursor],
  ]);
  const data = await apiGet<unknown>(path, signal);
  return parseGroupsPageData(data);
}

export interface AdminModerationRequest {
  params: ModerationDirectoryParams;
  cursor?: string;
  user?: string;
}

export async function fetchAdminModerationPage(
  input: AdminModerationRequest,
  signal?: AbortSignal,
): Promise<AdminModerationPageData> {
  const entries: Array<[string, string | undefined]> = directoryStateEntries(input.params);
  if (input.params.page > 1) entries.push(["page", String(input.params.page)]);
  if (input.cursor !== undefined) entries.push(["cursor", input.cursor]);
  if (input.user !== undefined) entries.push(["user", input.user]);
  const path = queryHref("/api/admin/messages/moderation", entries);
  const data = await apiGet<unknown>(path, signal);
  return parseModerationPageData(data, input.params.page);
}

export async function fetchAdminBroadcastPage(
  broadcastId?: string,
  signal?: AbortSignal,
): Promise<AdminBroadcastPageData> {
  const path = queryHref("/api/admin/messages/broadcast", [["broadcast", broadcastId]]);
  const data = await apiGet<unknown>(path, signal);
  return parseBroadcastPageData(data);
}

export async function saveAdminLabelCatalog(
  fields: LabelCatalogFields,
  signal?: AbortSignal,
): Promise<LabelCatalogSaveOutcome> {
  const result = await performAction(() =>
    apiPut<unknown>("/api/admin/messages/label-catalog", { ...fields }, signal),
  );
  if (!result.success) return { success: false, error: result.error };
  try {
    const parsed = parseLabelCatalogSaveData(result.data);
    return { success: true, ...parsed };
  } catch (error) {
    return { success: false, error: adminErrorMessage(error, "admin") };
  }
}

export async function saveAdminMessageSettings(
  fields: SettingsFormFields,
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(() =>
    apiPatch<unknown>("/api/admin/messages/settings", { ...fields }, signal),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function runAdminMessageGc(signal?: AbortSignal): Promise<GcOutcome> {
  try {
    const data = await apiPost<unknown>("/api/admin/messages/gc", {}, signal);
    const status = parseGcStatus(data);
    if (status.run === null) throw new AdminPayloadError();
    return { success: true, run: status.run };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return {
      success: false,
      error: adminErrorMessage(error, "gc"),
      probeStatus: isTransientGcFailure(error),
    };
  }
}

export async function fetchAdminMessageGcStatus(signal?: AbortSignal): Promise<GcRun | null> {
  const data = await apiGet<unknown>("/api/admin/messages/gc", signal);
  return parseGcStatus(data).run;
}

export interface AdminEmailJobsRequest {
  state?: EmailJobFilterState;
  limit?: number;
  cursor?: string;
}

export async function fetchAdminEmailJobs(
  options: AdminEmailJobsRequest = {},
  signal?: AbortSignal,
): Promise<AdminEmailJobsList> {
  const path = queryHref("/api/admin/messages/email-jobs", [
    ["state", options.state],
    ["limit", options.limit === undefined ? undefined : String(options.limit)],
    ["cursor", options.cursor],
  ]);
  const data = await apiGet<unknown>(path, signal);
  return parseAdminEmailJobsList(data);
}

export async function retryAdminEmailJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(async () => {
    const data = await apiPost<unknown>(
      `/api/admin/messages/email-jobs/${encodeURIComponent(jobId)}/retry`,
      {},
      signal,
    );
    if (!isRecord(data) || Object.keys(data).length !== 0) throw new AdminPayloadError();
  }, "admin");
  return result.success ? { success: true } : { success: false, error: result.error };
}

export interface BlockWordsFields {
  expectedRevision: string;
  terms: string;
}

export async function saveAdminModerationBlockWords(
  fields: BlockWordsFields,
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(() =>
    apiPut<unknown>(
      "/api/admin/messages/moderation/block-words",
      { expectedRevision: fields.expectedRevision, terms: fields.terms },
      signal,
    ),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function revokeAdminModerationWarning(
  input: { sub: string; warningId: string },
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(() =>
    apiPost<unknown>(
      "/api/admin/messages/moderation/warnings/revoke",
      { sub: input.sub, warningId: input.warningId },
      signal,
    ),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function warnAdminModerationUser(
  input: { sub: string; warningReason: string },
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(() =>
    apiPost<unknown>(
      `/api/admin/users/${encodeURIComponent(input.sub)}/moderation/warnings`,
      { warningReason: input.warningReason },
      signal,
    ),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function banAdminModerationUser(
  input: {
    sub: string;
    messagingBanDurationSeconds: string;
    messagingBanReason: string;
  },
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(() =>
    apiPost<unknown>(
      `/api/admin/users/${encodeURIComponent(input.sub)}/moderation/ban`,
      {
        messagingBanDurationSeconds: input.messagingBanDurationSeconds,
        messagingBanReason: input.messagingBanReason,
      },
      signal,
    ),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function unbanAdminModerationUser(
  input: { sub: string },
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(() =>
    apiPost<unknown>(
      `/api/admin/users/${encodeURIComponent(input.sub)}/moderation/unban`,
      {},
      signal,
    ),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function startAdminBroadcast(
  fields: BroadcastStartFields,
  signal?: AbortSignal,
): Promise<BroadcastActionOutcome> {
  const result = await performAction(() =>
    apiPost<unknown>(
      "/api/admin/messages/broadcast/start",
      {
        broadcastId: fields.broadcastId,
        subject: fields.subject,
        body: fields.body,
      },
      signal,
    ),
  );
  if (!result.success)
    return { success: false, error: result.error, broadcastId: fields.broadcastId };
  try {
    return parseBroadcastOutcome(result.data, fields.broadcastId);
  } catch (error) {
    return { success: false, error: adminErrorMessage(error, "admin") };
  }
}

export async function advanceAdminBroadcast(
  broadcastId: string,
  signal?: AbortSignal,
): Promise<BroadcastActionOutcome> {
  const result = await performAction(() =>
    apiPost<unknown>("/api/admin/messages/broadcast/advance", { broadcastId }, signal),
  );
  if (!result.success) {
    return { success: false, error: result.error, broadcastId };
  }
  try {
    return parseBroadcastOutcome(result.data, broadcastId);
  } catch (error) {
    return { success: false, error: adminErrorMessage(error, "admin"), broadcastId };
  }
}

export async function abandonAdminBroadcast(
  broadcastId: string,
  signal?: AbortSignal,
): Promise<BroadcastActionOutcome> {
  const result = await performAction(() =>
    apiPost<unknown>("/api/admin/messages/broadcast/abandon", { broadcastId }, signal),
  );
  if (!result.success) {
    return { success: false, error: result.error, broadcastId };
  }
  try {
    return parseBroadcastOutcome(result.data, broadcastId);
  } catch (error) {
    return { success: false, error: adminErrorMessage(error, "admin"), broadcastId };
  }
}

export {
  DEFAULT_MESSAGE_LABEL_CATALOG,
  cloneLabelCatalog,
  parseBroadcastActionOutcome,
  parseModerationAdminWarning,
  type MessageBroadcastStatus,
};

export type _UnusedGuard = _AdminPayloadErrorType;
