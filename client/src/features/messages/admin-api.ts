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
  type AdminBroadcastRecord,
  type AdminEmailJobsList,
  type AdminModerationPageData,
  type BroadcastActionOutcome,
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
  type ModerationUserDetail,
  type SettingsFormFields,
  adminErrorMessage,
  cloneLabelCatalog,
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
  const statusValue = "status" in error ? error.status : undefined;
  const status = typeof statusValue === "number" ? statusValue : null;
  const codeValue = "code" in error ? error.code : undefined;
  const code = typeof codeValue === "string" ? codeValue : null;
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

function parseLabelCatalogStateField(raw: unknown): MessageLabelCatalogState {
  if (
    !isRecord(raw) ||
    !("catalog" in raw) ||
    !Array.isArray(raw.warnings) ||
    typeof raw.readable !== "boolean"
  ) {
    throw new AdminPayloadError();
  }
  const warnings: string[] = [];
  for (const item of raw.warnings) {
    if (typeof item !== "string") throw new AdminPayloadError();
    warnings.push(item);
  }
  const parsed = parseReturnedLabelCatalogState(raw.catalog);
  return { catalog: parsed.catalog, warnings, readable: raw.readable };
}

function requireCatalogState(value: Record<string, unknown>): MessageLabelCatalogState {
  if (!("catalog" in value)) throw new AdminPayloadError();
  return parseLabelCatalogStateField(value.catalog);
}

function requireLabelCatalogState(value: Record<string, unknown>): MessageLabelCatalogState {
  if (!("labelCatalog" in value)) throw new AdminPayloadError();
  return parseLabelCatalogStateField(value.labelCatalog);
}

function requireNonAdminCap(value: unknown): number {
  if (typeof value !== "number") throw new AdminPayloadError();
  const parsed = parseGroupNonAdminCap(value);
  if (!parsed.ok) throw new AdminPayloadError();
  return parsed.value;
}

function requirePositiveInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 1000) {
    throw new AdminPayloadError(`Invalid ${label} response.`);
  }
  return value;
}

function requireErrorText(value: unknown, label: string): string {
  if (typeof value !== "string") throw new AdminPayloadError(`Invalid ${label} response.`);
  return value;
}

function parseAdminMessagesPageData(value: unknown): AdminMessagesPageData {
  if (!isRecord(value)) throw new AdminPayloadError();
  const labelCatalog = requireLabelCatalogState(value);
  const nonAdminCap = requireNonAdminCap(value.nonAdminCap);
  const maxGroups = requirePositiveInt(value.maxGroups, "messages page");
  const maxThreads = requirePositiveInt(value.maxThreads, "messages page");

  if (!("stats" in value) || !("settings" in value)) throw new AdminPayloadError();
  let stats: MessageStats | null = null;
  let statsError: string | null = null;
  if (value.stats === null) {
    statsError = requireErrorText(value.statsError, "messages stats");
  } else {
    if ("statsError" in value) throw new AdminPayloadError();
    stats = parseMessageStats(value.stats);
  }

  let settings: MessageSettings | null = null;
  let settingsError: string | null = null;
  if (value.settings === null) {
    settingsError = requireErrorText(value.settingsError, "message settings");
  } else {
    if ("settingsError" in value) throw new AdminPayloadError();
    settings = parseMessageSettings(value.settings);
  }

  return {
    stats,
    statsError,
    settings,
    settingsError,
    labelCatalog,
    nonAdminCap,
    maxGroups,
    maxThreads,
  };
}

function parseLabelCatalogSaveData(value: unknown): {
  catalog: MessageLabelCatalog;
  nonAdminCap: number;
} {
  if (!isRecord(value) || !("catalog" in value)) throw new AdminPayloadError();
  const parsed = validateMessageLabelCatalog(value.catalog);
  if (!parsed.ok) throw new AdminPayloadError();
  const nonAdminCap = requireNonAdminCap(value.nonAdminCap);
  return { catalog: parsed.catalog, nonAdminCap };
}

function parseGroupListValue(value: unknown): GroupList | null {
  if (value === null) return null;
  if (!isRecord(value) || !Array.isArray(value.groups)) {
    throw new AdminPayloadError();
  }
  if ("nextCursor" in value && typeof value.nextCursor !== "string") {
    throw new AdminPayloadError();
  }
  return {
    groups: value.groups.map((item) => parseMessageGroup(item)),
    ...(typeof value.nextCursor === "string" ? { nextCursor: value.nextCursor } : {}),
  };
}

function parseFanoutListValue(value: unknown): FanoutJobsList | null {
  if (value === null) return null;
  if (!isRecord(value) || !Array.isArray(value.jobs)) {
    throw new AdminPayloadError();
  }
  if ("nextCursor" in value && typeof value.nextCursor !== "string") {
    throw new AdminPayloadError();
  }
  return {
    jobs: value.jobs.map((item) => parseFanoutAdminJob(item)),
    ...(typeof value.nextCursor === "string" ? { nextCursor: value.nextCursor } : {}),
  };
}

function parseGroupsPageData(value: unknown): AdminGroupsPageData {
  if (!isRecord(value)) throw new AdminPayloadError();
  if (typeof value.configured !== "boolean") throw new AdminPayloadError();
  const labelState = requireCatalogState(value);
  const nonAdminCap = requireNonAdminCap(value.nonAdminCap);
  if (!("groups" in value) || !("fanout" in value)) throw new AdminPayloadError();
  if ("groupsError" in value && typeof value.groupsError !== "string") {
    throw new AdminPayloadError();
  }
  if ("fanoutError" in value && typeof value.fanoutError !== "string") {
    throw new AdminPayloadError();
  }
  return {
    configured: value.configured,
    catalog: labelState.catalog,
    nonAdminCap,
    groups: parseGroupListValue(value.groups),
    groupsError: typeof value.groupsError === "string" ? value.groupsError : null,
    fanout: parseFanoutListValue(value.fanout),
    fanoutError: typeof value.fanoutError === "string" ? value.fanoutError : null,
  };
}

function parseModerationDirectoryData(raw: unknown): ModerationDirectoryLoaded | null {
  if (raw === null) return null;
  if (!isRecord(raw)) throw new AdminPayloadError();
  if (
    !("page" in raw) ||
    !("effectivePage" in raw) ||
    !("totalPages" in raw) ||
    !("identities" in raw) ||
    typeof raw.searchTruncated !== "boolean"
  ) {
    throw new AdminPayloadError();
  }
  const page = parseModerationDirectoryPage(raw.page);
  const effectivePage = requirePositiveInt(raw.effectivePage, "moderation directory");
  const totalPages = requirePositiveInt(raw.totalPages, "moderation directory");
  const identities = parseModerationDirectoryIdentities(raw.identities);
  const searchLimit = requirePositiveInt(raw.searchLimit, "moderation directory");
  if (searchLimit > MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS) throw new AdminPayloadError();
  return {
    page,
    effectivePage,
    totalPages,
    identities,
    searchTruncated: raw.searchTruncated,
    searchLimit,
  };
}

function parseViewerSub(value: Record<string, unknown>): string {
  if (typeof value.viewerSub !== "string") throw new AdminPayloadError();
  return value.viewerSub;
}

function parseSection<T>(
  value: Record<string, unknown>,
  key: string,
  errorKey: string,
  parser: (raw: unknown) => T,
): { data: T | null; error: string | null } {
  if (!(key in value)) throw new AdminPayloadError();
  if (value[key] === null) {
    return { data: null, error: requireErrorText(value[errorKey], key) };
  }
  if (errorKey in value) throw new AdminPayloadError();
  return { data: parser(value[key]), error: null };
}

function parseModerationPageData(value: unknown): AdminModerationPageData {
  if (!isRecord(value)) throw new AdminPayloadError();
  const viewerSub = parseViewerSub(value);

  const lexicon = parseSection(value, "lexicon", "lexiconError", parseModerationLexicon);
  const directory = parseSection(
    value,
    "directory",
    "directoryError",
    parseModerationDirectoryData,
  );
  const events = parseSection(value, "events", "eventsError", parseModerationEventsList);

  let userDetail: ModerationUserDetail | null = null;
  let userError: string | null = null;
  if ("userDetail" in value) {
    if (value.userDetail === null) {
      userError = requireErrorText(value.userError, "userDetail");
    } else {
      if ("userError" in value) throw new AdminPayloadError();
      userDetail = parseModerationUserDetail(value.userDetail);
    }
  } else if ("userError" in value) {
    throw new AdminPayloadError();
  }

  return {
    lexicon: lexicon.data,
    lexiconError: lexicon.error,
    directory: directory.data,
    directoryError: directory.error,
    events: events.data,
    eventsError: events.error,
    userDetail,
    userError,
    viewerSub,
  };
}

function parseBroadcastPageData(value: unknown): AdminBroadcastPageData {
  if (!isRecord(value)) throw new AdminPayloadError();
  if (
    typeof value.configured !== "boolean" ||
    typeof value.viewerSub !== "string" ||
    !Array.isArray(value.records) ||
    !("current" in value)
  ) {
    throw new AdminPayloadError();
  }
  if ("storageError" in value && typeof value.storageError !== "string") {
    throw new AdminPayloadError();
  }
  return {
    configured: value.configured,
    storageError: typeof value.storageError === "string" ? value.storageError : null,
    records: value.records.map((item) => parseBroadcastRecord(item)),
    current: value.current === null ? null : parseBroadcastRecord(value.current),
  };
}

function parseBroadcastOutcome(value: unknown): BroadcastActionOutcome {
  return parseBroadcastActionOutcome(value);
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
  const data = await apiGet("/api/admin/messages", signal);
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
  const data = await apiGet(path, signal);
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
  const data = await apiGet(path, signal);
  return parseModerationPageData(data);
}

export async function fetchAdminBroadcastPage(
  broadcastId?: string,
  signal?: AbortSignal,
): Promise<AdminBroadcastPageData> {
  const path = queryHref("/api/admin/messages/broadcast", [["broadcast", broadcastId]]);
  const data = await apiGet(path, signal);
  return parseBroadcastPageData(data);
}

export async function saveAdminLabelCatalog(
  fields: LabelCatalogFields,
  signal?: AbortSignal,
): Promise<LabelCatalogSaveOutcome> {
  const result = await performAction(() =>
    apiPut("/api/admin/messages/label-catalog", { ...fields }, signal),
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
    apiPatch("/api/admin/messages/settings", { ...fields }, signal),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function runAdminMessageGc(signal?: AbortSignal): Promise<GcOutcome> {
  try {
    const data = await apiPost("/api/admin/messages/gc", {}, signal);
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
  const data = await apiGet("/api/admin/messages/gc", signal);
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
  const data = await apiGet(path, signal);
  return parseAdminEmailJobsList(data);
}

export async function retryAdminEmailJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<ActionState> {
  const result = await performAction(async () => {
    const data = await apiPost(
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
    apiPut(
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
    apiPost(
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
    apiPost(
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
    apiPost(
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
    apiPost(`/api/admin/users/${encodeURIComponent(input.sub)}/moderation/unban`, {}, signal),
  );
  return result.success ? { success: true } : { success: false, error: result.error };
}

export async function startAdminBroadcast(
  fields: BroadcastStartFields,
  signal?: AbortSignal,
): Promise<BroadcastActionOutcome> {
  const result = await performAction(() =>
    apiPost(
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
    return parseBroadcastOutcome(result.data);
  } catch (error) {
    return { success: false, error: adminErrorMessage(error, "admin") };
  }
}

export async function advanceAdminBroadcast(
  broadcastId: string,
  signal?: AbortSignal,
): Promise<BroadcastActionOutcome> {
  const result = await performAction(() =>
    apiPost("/api/admin/messages/broadcast/advance", { broadcastId }, signal),
  );
  if (!result.success) {
    return { success: false, error: result.error, broadcastId };
  }
  try {
    return parseBroadcastOutcome(result.data);
  } catch (error) {
    return { success: false, error: adminErrorMessage(error, "admin"), broadcastId };
  }
}

export async function abandonAdminBroadcast(
  broadcastId: string,
  signal?: AbortSignal,
): Promise<BroadcastActionOutcome> {
  const result = await performAction(() =>
    apiPost("/api/admin/messages/broadcast/abandon", { broadcastId }, signal),
  );
  if (!result.success) {
    return { success: false, error: result.error, broadcastId };
  }
  try {
    return parseBroadcastOutcome(result.data);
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
