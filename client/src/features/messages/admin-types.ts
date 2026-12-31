/**
 * Admin messages domain types, runtime payload parsers, and pure validation /
 * formatting helpers. Kept self-contained inside the messages feature so the
 * admin views do not depend on the user-messages API module.
 */
import {
  MESSAGE_BODY_MAX_BYTES,
  MESSAGE_SUBJECT_MAX_BYTES,
  MessageProtocolError,
  utf8ByteLength,
  validateMessageStructuredPayload,
} from "@/lib/message-crypto-protocol";
import {
  MESSAGE_MODERATION_DIRECTORY_PAGE_SIZE,
  MESSAGE_MODERATION_MAX_DIRECTORY_OFFSET,
  MESSAGE_MODERATION_MAX_DIRECTORY_MIN_WARNINGS,
} from "@/lib/message-moderation";
import { validateGroupDisplayName } from "@/lib/message-sender";
import { isRecord } from "@/lib/guards";
import { formatUtcTimestamp } from "@/lib/format";

export const MESSAGE_UNAVAILABLE_MESSAGE = "The message service is unavailable. Try again shortly.";
export const MESSAGE_UNAVAILABLE_RETRY_MESSAGE =
  "The message service is unavailable right now. Try again shortly.";
export const MESSAGE_NOT_CONFIGURED_MESSAGE = "The message service is not configured.";
export const ADMIN_CREDENTIALS_MESSAGE = "The message service rejected the app credentials.";
export const AUTH_UNAVAILABLE_MESSAGE = "The sign-in service is unavailable. Try again shortly.";
export const AUTH_CONTRACT_MESSAGE =
  "The message service is unavailable right now. Try again shortly.";
export const SESSION_EXPIRED_MESSAGE = "Your session expired. Sign in again.";
export const INVALID_SETTING_MESSAGE =
  "Some settings were rejected. Check the values and try again.";
export const REQUEST_REJECTED_MESSAGE = "The request was rejected. Check the values and try again.";
export const INVALID_PAGE_LINK_MESSAGE = "This page link is invalid.";
export const INVALID_STATE_MESSAGE =
  "That action is not available for this message's current state.";
export const INVALID_EMAIL_STATE_MESSAGE = "That email job cannot be retried in its current state.";
export const PERMISSION_DENIED_MESSAGE = "You do not have permission to perform this action.";
export const MUTATION_TIMEOUT_MESSAGE =
  "The message service timed out. The change may have been applied; refresh to check.";
export const UNRECOGNIZED_MESSAGE = "The message action could not be completed.";
export const INVALID_LEXICON_MESSAGE =
  "The blocked-word list is invalid. Check the entries and try again.";
export const LEXICON_CONFLICT_MESSAGE =
  "The blocked-word list changed since it was loaded. Reload and review before saving.";
export const INVALID_MODERATION_REASON_MESSAGE =
  "Enter a moderation reason of 1–256 bytes with no control characters.";
export const INVALID_BAN_DURATION_MESSAGE = "Choose a valid messaging-ban duration.";
export const WARNING_NOT_ACTIVE_MESSAGE = "That warning is no longer active.";
export const USER_NOT_BANNED_MESSAGE = "That user does not have an active messaging ban.";
export const AUDIENCE_LIMIT_MESSAGE =
  "Too many open explicit audiences are waiting. Finish or clean up an existing broadcast, then try again.";
export const CONTENT_BLOCKED_MESSAGE =
  "This message contains content blocked by the messaging moderation rules. Edit it and try again.";
export const MESSAGING_BANNED_MESSAGE =
  "Messaging is restricted for your account while the ban is active. You can still read messages and manage notification settings.";
export const FANOUT_BACKLOG_FULL_MESSAGE = "The message queue is busy. Try again shortly.";
export const FANOUT_CAPACITY_EXHAUSTED_MESSAGE =
  "The message service is at shared delivery capacity. Try again shortly.";
export const NOT_FOUND_MESSAGE = "The message is no longer available.";
export const TARGET_NOT_FOUND_MESSAGE = NOT_FOUND_MESSAGE;

export type MessageErrorContext = "default" | "admin" | "gc";

export class AdminPayloadError extends Error {
  constructor(message = "The message service returned an unexpected response.") {
    super(message);
    this.name = "AdminPayloadError";
  }
}

function failPayload(label: string): never {
  throw new AdminPayloadError(`Invalid ${label} response.`);
}

/** Convert an API/network failure into one of the reviewed safe messages. */
export function adminErrorMessage(error: unknown, context: MessageErrorContext = "admin"): string {
  if (error instanceof AdminPayloadError) return MESSAGE_UNAVAILABLE_MESSAGE;
  const hasFields = typeof error === "object" && error !== null;
  const statusValue = hasFields && "status" in error ? error.status : undefined;
  const status = typeof statusValue === "number" ? statusValue : null;
  const codeValue = hasFields && "code" in error ? error.code : undefined;
  const code = typeof codeValue === "string" ? codeValue : null;
  if (code === null) {
    return status === 403 ? PERMISSION_DENIED_MESSAGE : UNRECOGNIZED_MESSAGE;
  }
  if (code === "invalid_lexicon") return INVALID_LEXICON_MESSAGE;
  if (code === "lexicon_conflict") return LEXICON_CONFLICT_MESSAGE;
  if (code === "invalid_reason") return INVALID_MODERATION_REASON_MESSAGE;
  if (code === "invalid_duration") return INVALID_BAN_DURATION_MESSAGE;
  if (code === "warning_not_active") return WARNING_NOT_ACTIVE_MESSAGE;
  if (code === "user_not_banned") return USER_NOT_BANNED_MESSAGE;
  if (code === "audience_limit") return AUDIENCE_LIMIT_MESSAGE;
  if (code === "fanout_backlog_full") return FANOUT_BACKLOG_FULL_MESSAGE;
  if (code === "fanout_capacity_exhausted") return FANOUT_CAPACITY_EXHAUSTED_MESSAGE;
  if (code === "content_blocked") return CONTENT_BLOCKED_MESSAGE;
  if (code === "messaging_banned") return MESSAGING_BANNED_MESSAGE;
  if (code === "invalid_setting") return INVALID_SETTING_MESSAGE;
  if (code === "invalid_state") return INVALID_STATE_MESSAGE;
  if (code === "invalid_email_state") return INVALID_EMAIL_STATE_MESSAGE;
  if (
    code === "invalid_request" ||
    code === "invalid_content_type" ||
    code === "invalid_request_body" ||
    code === "invalid_json_body" ||
    code === "payload_too_large"
  ) {
    return REQUEST_REJECTED_MESSAGE;
  }
  if (code === "invalid_cursor") return INVALID_PAGE_LINK_MESSAGE;
  if (code === "not_found") return TARGET_NOT_FOUND_MESSAGE;
  if (code === "rate_limited" || status === 429) {
    return "Too many requests. Try again shortly.";
  }
  if (code === "forbidden" || status === 403) return PERMISSION_DENIED_MESSAGE;
  if (code === "unauthorized" || status === 401) {
    return context === "admin" || context === "gc"
      ? ADMIN_CREDENTIALS_MESSAGE
      : REQUEST_REJECTED_MESSAGE;
  }
  if (code === "timeout") return MUTATION_TIMEOUT_MESSAGE;
  if (code === "auth_unavailable") return AUTH_UNAVAILABLE_MESSAGE;
  if (code === "auth_contract_error") return AUTH_CONTRACT_MESSAGE;
  if (code === "session_invalid") return SESSION_EXPIRED_MESSAGE;
  if (
    code === "unavailable" ||
    code === "network_error" ||
    code === "invalid_response" ||
    code.startsWith("request_failed_") ||
    status === 0 ||
    (status !== null && status >= 500)
  ) {
    return MESSAGE_UNAVAILABLE_MESSAGE;
  }
  return UNRECOGNIZED_MESSAGE;
}

/* -------------------------------------------------------------------------- */
/* Label catalog                                                              */
/* -------------------------------------------------------------------------- */

export const MESSAGE_LABEL_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
export const MESSAGE_RESERVED_DIRECT_LABEL = "direct";
export const MESSAGE_LABEL_CATALOG_MAX_GROUPS = 50;
export const MESSAGE_LABEL_CATALOG_MAX_THREADS = 50;
export const MESSAGE_LABEL_DISPLAY_NAME_MAX = 80;
export const MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT = 20;
export const MESSAGE_GROUP_NON_ADMIN_CAP_MIN = 1;
export const MESSAGE_GROUP_NON_ADMIN_CAP_MAX = 1_000;
export const MESSAGE_GROUP_MEMBER_LIMIT_MAX = 1_000_000;
export const LABEL_CATALOG_FORM_ERROR = "Check the label catalog form values and try again.";

export type MessagePostPolicy = "members" | "owners";
export type MessageMemberVisibility = "members" | "owners";
export type MessageGroupCreatePolicy = "admin" | "users";

export interface MessageGroupLabelConfig {
  label: string;
  displayName: string;
  postPolicy: MessagePostPolicy;
  memberVisibility: MessageMemberVisibility;
  createPolicy: MessageGroupCreatePolicy;
  memberLimit?: number;
}

export interface MessageThreadLabelConfig {
  label: string;
  displayName: string;
}

export interface MessageLabelCatalog {
  groups: MessageGroupLabelConfig[];
  threads: MessageThreadLabelConfig[];
}

export interface MessageLabelCatalogState {
  catalog: MessageLabelCatalog;
  warnings: string[];
  readable: boolean;
}

export const DEFAULT_MESSAGE_LABEL_CATALOG: MessageLabelCatalog = {
  groups: [
    {
      label: "general",
      displayName: "General",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    },
    {
      label: "announcements",
      displayName: "Announcements",
      postPolicy: "owners",
      memberVisibility: "members",
      createPolicy: "admin",
    },
  ],
  threads: [{ label: "general", displayName: "General" }],
};

export function cloneLabelCatalog(catalog: MessageLabelCatalog): MessageLabelCatalog {
  return {
    groups: catalog.groups.map((group) => ({ ...group })),
    threads: catalog.threads.map((thread) => ({ ...thread })),
  };
}

export function defaultLabelCatalogState(): MessageLabelCatalogState {
  return {
    catalog: cloneLabelCatalog(DEFAULT_MESSAGE_LABEL_CATALOG),
    warnings: [],
    readable: true,
  };
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

type ReservedDirectMode = "warn" | "reject";

type GroupParse =
  | { ok: true; config: MessageGroupLabelConfig | null }
  | { ok: false; error: string };

function parseGroupConfig(
  value: unknown,
  index: number,
  warnings: string[],
  reservedDirectMode: ReservedDirectMode,
): GroupParse {
  const allowed = new Set([
    "label",
    "displayName",
    "postPolicy",
    "memberVisibility",
    "createPolicy",
    "memberLimit",
  ]);
  if (!isRecord(value) || !hasOnlyKeys(value, allowed)) {
    return { ok: false, error: `groups[${index}] must be an object with known fields` };
  }
  if (typeof value.label !== "string" || !MESSAGE_LABEL_PATTERN.test(value.label)) {
    return { ok: false, error: `groups[${index}].label must be a lowercase label token` };
  }
  if (value.label === MESSAGE_RESERVED_DIRECT_LABEL) {
    if (reservedDirectMode === "reject") {
      return {
        ok: false,
        error: `groups[${index}].label must not use reserved label "${MESSAGE_RESERVED_DIRECT_LABEL}"`,
      };
    }
    warnings.push(
      `groups[${index}] uses reserved label "${MESSAGE_RESERVED_DIRECT_LABEL}" and is not offered as a general group label.`,
    );
    return { ok: true, config: null };
  }
  const displayCheck =
    typeof value.displayName === "string" ? validateGroupDisplayName(value.displayName) : null;
  if (displayCheck === null || !displayCheck.ok) {
    return {
      ok: false,
      error: `groups[${index}].displayName must be 1–${MESSAGE_LABEL_DISPLAY_NAME_MAX} characters`,
    };
  }
  if (value.postPolicy !== "members" && value.postPolicy !== "owners") {
    return { ok: false, error: `groups[${index}].postPolicy must be members or owners` };
  }
  if (value.memberVisibility !== "members" && value.memberVisibility !== "owners") {
    return { ok: false, error: `groups[${index}].memberVisibility must be members or owners` };
  }
  if (value.createPolicy !== "admin" && value.createPolicy !== "users") {
    return { ok: false, error: `groups[${index}].createPolicy must be admin or users` };
  }
  let memberLimit: number | undefined;
  if (value.memberLimit !== undefined) {
    if (
      typeof value.memberLimit !== "number" ||
      !Number.isInteger(value.memberLimit) ||
      value.memberLimit < 1 ||
      value.memberLimit > MESSAGE_GROUP_MEMBER_LIMIT_MAX
    ) {
      return {
        ok: false,
        error: `groups[${index}].memberLimit must be an integer 1–${MESSAGE_GROUP_MEMBER_LIMIT_MAX}`,
      };
    }
    memberLimit = value.memberLimit;
  }
  const displayName = validateGroupDisplayName(value.displayName);
  if (!displayName.ok) {
    return { ok: false, error: `groups[${index}].displayName is invalid` };
  }
  return {
    ok: true,
    config: {
      label: value.label,
      displayName: displayName.value,
      postPolicy: value.postPolicy,
      memberVisibility: value.memberVisibility,
      createPolicy: value.createPolicy,
      ...(memberLimit === undefined ? {} : { memberLimit }),
    },
  };
}

function parseThreadConfig(
  value: unknown,
  index: number,
): { ok: true; config: MessageThreadLabelConfig } | { ok: false; error: string } {
  const allowed = new Set(["label", "displayName"]);
  if (!isRecord(value) || !hasOnlyKeys(value, allowed)) {
    return { ok: false, error: `threads[${index}] must be an object with known fields` };
  }
  if (typeof value.label !== "string" || !MESSAGE_LABEL_PATTERN.test(value.label)) {
    return { ok: false, error: `threads[${index}].label must be a lowercase label token` };
  }
  const displayCheck =
    typeof value.displayName === "string" ? validateGroupDisplayName(value.displayName) : null;
  if (displayCheck === null || !displayCheck.ok) {
    return {
      ok: false,
      error: `threads[${index}].displayName must be 1–${MESSAGE_LABEL_DISPLAY_NAME_MAX} characters`,
    };
  }
  const displayName = validateGroupDisplayName(value.displayName);
  if (!displayName.ok) {
    return { ok: false, error: `threads[${index}].displayName is invalid` };
  }
  return { ok: true, config: { label: value.label, displayName: displayName.value } };
}

type CatalogParse =
  | { ok: true; catalog: MessageLabelCatalog; warnings: string[] }
  | { ok: false; error: string };

function parseCatalogValue(value: unknown, reservedDirectMode: ReservedDirectMode): CatalogParse {
  if (!isRecord(value) || !hasOnlyKeys(value, new Set(["groups", "threads"]))) {
    return { ok: false, error: "label catalog must contain only groups and threads" };
  }
  if (!Array.isArray(value.groups) || !Array.isArray(value.threads)) {
    return { ok: false, error: "label catalog groups and threads must be arrays" };
  }
  if (
    value.groups.length > MESSAGE_LABEL_CATALOG_MAX_GROUPS ||
    value.threads.length > MESSAGE_LABEL_CATALOG_MAX_THREADS
  ) {
    return { ok: false, error: "label catalog has too many entries" };
  }
  const warnings: string[] = [];
  const groups: MessageGroupLabelConfig[] = [];
  for (let index = 0; index < value.groups.length; index += 1) {
    const parsed = parseGroupConfig(value.groups[index], index, warnings, reservedDirectMode);
    if (!parsed.ok) return parsed;
    if (parsed.config !== null) groups.push(parsed.config);
  }
  const threads: MessageThreadLabelConfig[] = [];
  for (let index = 0; index < value.threads.length; index += 1) {
    const parsed = parseThreadConfig(value.threads[index], index);
    if (!parsed.ok) return parsed;
    threads.push(parsed.config);
  }
  const seenGroups = new Set<string>();
  for (const group of groups) {
    if (seenGroups.has(group.label)) {
      return { ok: false, error: `duplicate group label "${group.label}"` };
    }
    seenGroups.add(group.label);
  }
  const seenThreads = new Set<string>();
  for (const thread of threads) {
    if (seenThreads.has(thread.label)) {
      return { ok: false, error: `duplicate thread label "${thread.label}"` };
    }
    seenThreads.add(thread.label);
  }
  return { ok: true, catalog: { groups, threads }, warnings };
}

export function validateMessageLabelCatalog(
  value: unknown,
): { ok: true; catalog: MessageLabelCatalog } | { ok: false; error: string } {
  const parsed = parseCatalogValue(value, "reject");
  return parsed.ok ? { ok: true, catalog: parsed.catalog } : parsed;
}

/** Parse a stored/returned catalog object strictly against the current shape. */
export function parseReturnedLabelCatalogState(raw: unknown): MessageLabelCatalogState {
  if (!isRecord(raw)) failPayload("label catalog");
  const parsed = parseCatalogValue(raw, "warn");
  if (!parsed.ok) failPayload("label catalog");
  return { catalog: parsed.catalog, warnings: parsed.warnings, readable: true };
}

export function parseGroupNonAdminCap(
  raw: string | number | null | undefined,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined)
    return { ok: true, value: MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT };
  if (typeof raw === "number") {
    if (
      !Number.isSafeInteger(raw) ||
      raw < MESSAGE_GROUP_NON_ADMIN_CAP_MIN ||
      raw > MESSAGE_GROUP_NON_ADMIN_CAP_MAX
    ) {
      return {
        ok: false,
        error: `non-admin group member cap must be ${MESSAGE_GROUP_NON_ADMIN_CAP_MIN}–${MESSAGE_GROUP_NON_ADMIN_CAP_MAX}`,
      };
    }
    return { ok: true, value: raw };
  }
  if (raw.trim() === "") return { ok: true, value: MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT };
  if (!/^\d+$/.test(raw.trim())) {
    return { ok: false, error: "non-admin group member cap must be an integer" };
  }
  const value = Number(raw.trim());
  if (
    !Number.isSafeInteger(value) ||
    value < MESSAGE_GROUP_NON_ADMIN_CAP_MIN ||
    value > MESSAGE_GROUP_NON_ADMIN_CAP_MAX
  ) {
    return {
      ok: false,
      error: `non-admin group member cap must be ${MESSAGE_GROUP_NON_ADMIN_CAP_MIN}–${MESSAGE_GROUP_NON_ADMIN_CAP_MAX}`,
    };
  }
  return { ok: true, value };
}

const LABEL_CATALOG_ROW_FIELD = /^(groups|threads)\.(0|[1-9]\d*)\.([A-Za-z]+)$/;
const GROUP_ROW_FIELDS = new Set([
  "label",
  "displayName",
  "postPolicy",
  "memberVisibility",
  "createPolicy",
  "memberLimit",
]);
const THREAD_ROW_FIELDS = new Set(["label", "displayName"]);
const REQUIRED_GROUP_ROW_FIELDS = [
  "label",
  "displayName",
  "postPolicy",
  "memberVisibility",
  "createPolicy",
] as const;
const REQUIRED_THREAD_ROW_FIELDS = ["label", "displayName"] as const;

export type LabelCatalogFields = Record<string, string>;

function orderedRows(
  rows: ReadonlyMap<number, Map<string, string>>,
): Array<Map<string, string>> | null {
  const indices = [...rows.keys()].sort((left, right) => left - right);
  const ordered: Array<Map<string, string>> = [];
  for (let index = 0; index < indices.length; index += 1) {
    if (indices[index] !== index) return null;
    const row = rows.get(index);
    if (row === undefined) return null;
    ordered.push(row);
  }
  return ordered;
}

function parseStructuredCatalogFields(
  fields: Readonly<Record<string, string>>,
): { ok: true; value: unknown; rawCap: string } | { ok: false } {
  const groupRows = new Map<number, Map<string, string>>();
  const threadRows = new Map<number, Map<string, string>>();
  let rawCap: string | undefined;
  for (const [name, raw] of Object.entries(fields)) {
    if (name.startsWith("$ACTION_")) continue;
    if (name === "nonAdminCap") {
      rawCap = raw;
      continue;
    }
    const match = LABEL_CATALOG_ROW_FIELD.exec(name);
    if (match === null) return { ok: false };
    const kind = match[1];
    const index = Number(match[2]);
    const field = match[3];
    if (!Number.isSafeInteger(index) || field === undefined) return { ok: false };
    if (kind === "groups") {
      if (!GROUP_ROW_FIELDS.has(field)) return { ok: false };
      const row = groupRows.get(index) ?? new Map<string, string>();
      row.set(field, raw);
      groupRows.set(index, row);
    } else {
      if (!THREAD_ROW_FIELDS.has(field)) return { ok: false };
      const row = threadRows.get(index) ?? new Map<string, string>();
      row.set(field, raw);
      threadRows.set(index, row);
    }
  }
  if (rawCap === undefined) return { ok: false };
  const orderedGroupRows = orderedRows(groupRows);
  const orderedThreadRows = orderedRows(threadRows);
  if (orderedGroupRows === null || orderedThreadRows === null) return { ok: false };

  const groups: Array<Record<string, unknown>> = [];
  for (const row of orderedGroupRows) {
    if (REQUIRED_GROUP_ROW_FIELDS.some((field) => !row.has(field))) return { ok: false };
    const label = row.get("label");
    const displayName = row.get("displayName");
    const postPolicy = row.get("postPolicy");
    const memberVisibility = row.get("memberVisibility");
    const createPolicy = row.get("createPolicy");
    if (
      label === undefined ||
      displayName === undefined ||
      postPolicy === undefined ||
      memberVisibility === undefined ||
      createPolicy === undefined
    ) {
      return { ok: false };
    }
    const rawLimit = row.get("memberLimit");
    let memberLimit: unknown;
    if (rawLimit !== undefined && rawLimit.trim() !== "") {
      const trimmed = rawLimit.trim();
      memberLimit = /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
    }
    groups.push({
      label,
      displayName,
      postPolicy,
      memberVisibility,
      createPolicy,
      ...(memberLimit === undefined ? {} : { memberLimit }),
    });
  }
  const threads: Array<Record<string, unknown>> = [];
  for (const row of orderedThreadRows) {
    if (REQUIRED_THREAD_ROW_FIELDS.some((field) => !row.has(field))) return { ok: false };
    const label = row.get("label");
    const displayName = row.get("displayName");
    if (label === undefined || displayName === undefined) return { ok: false };
    threads.push({ label, displayName });
  }
  return { ok: true, value: { groups, threads }, rawCap };
}

export function validateLabelCatalogFormFields(
  fields: Readonly<Record<string, string>>,
): { ok: true; catalog: MessageLabelCatalog; nonAdminCap: number } | { ok: false; error: string } {
  const parsed = parseStructuredCatalogFields(fields);
  if (!parsed.ok) return { ok: false, error: LABEL_CATALOG_FORM_ERROR };
  const catalogResult = validateMessageLabelCatalog(parsed.value);
  if (!catalogResult.ok) return catalogResult;
  const capResult = parseGroupNonAdminCap(parsed.rawCap);
  if (!capResult.ok) return capResult;
  return { ok: true, catalog: catalogResult.catalog, nonAdminCap: capResult.value };
}

/* -------------------------------------------------------------------------- */
/* Settings, stats, and GC                                                    */
/* -------------------------------------------------------------------------- */

export interface MessageSettingDefinition {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  unit?: string;
}

export interface MessageSettings {
  settings: Record<string, number>;
  definitions: MessageSettingDefinition[];
}

export const MESSAGE_STATS_COUNTER_KEYS = [
  "requests",
  "rateLimited",
  "httpServerErrors",
  "emailSent",
  "emailRetried",
  "emailFailed",
  "emailSkipped",
  "emailReclaimed",
  "fanoutBatches",
  "fanoutCompleted",
  "fanoutFailed",
  "gcStarted",
  "gcCompleted",
  "gcFailed",
  "gcInterrupted",
] as const;

export type MessageStatsCounterKey = (typeof MESSAGE_STATS_COUNTER_KEYS)[number];
export type MessageStatsCounters = Record<MessageStatsCounterKey, number>;

export interface MessageStats {
  uptimeSeconds: number;
  counters: MessageStatsCounters;
  storage: {
    messages: number;
    deliveries: number;
    unread: number;
    read: number;
    archived: number;
    softDeleted: number;
    addresses: number;
    tombstones: number;
    preferences: number;
  };
  emailJobs: {
    pending: number;
    sending: number;
    sent: number;
    failed: number;
    skipped: number;
  };
}

export interface GcResult {
  deliveriesPurged: number;
  messagesPurged: number;
  emailJobsPurged: number;
  audiencesPurged: number;
  tombstonesCreated: number;
  tombstonesPurged: number;
  verificationHashesCleared: number;
  moderationWarningsPurged: number;
  moderationEventsPurged: number;
}

export type GcRunTrigger = "manual" | "periodic";
export type GcRunState = "running" | "completed" | "failed" | "interrupted";
export type GcRunErrorCode = "gc_error" | "interrupted";

export interface GcRun {
  runId: string;
  trigger: GcRunTrigger;
  state: GcRunState;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  errorCode: GcRunErrorCode | null;
  result: GcResult;
}

export interface GcStatus {
  run: GcRun | null;
}

export const EMAIL_JOB_STATES = ["pending", "sending", "sent", "failed", "skipped"] as const;
export type EmailJobState = (typeof EMAIL_JOB_STATES)[number];
export type EmailJobFilterState = EmailJobState | "all";

export interface AdminEmailJob {
  id: string;
  purpose: string;
  state: EmailJobState;
  attempts: number;
  nextAttemptAt: number | null;
  createdAt: number;
  updatedAt: number;
  skipReason: string | null;
  lastError: string | null;
  sentAt: number | null;
}

export interface AdminEmailJobsList {
  jobs: AdminEmailJob[];
  nextCursor: string | null;
}

export type SettingsFormFields = Record<string, string>;

const INTEGER_PATTERN = /^-?\d+$/;

export function buildSettingsFormFields(settings: MessageSettings): SettingsFormFields {
  const fields: SettingsFormFields = {};
  for (const definition of settings.definitions) {
    const effective = settings.settings[definition.key] ?? definition.default;
    fields[`setting_${definition.key}`] = String(effective);
  }
  return fields;
}

export function validateMessageSettingsFields(
  fields: Readonly<Record<string, string>>,
  definitions: readonly MessageSettingDefinition[],
): { ok: true; patch: Record<string, number> } | { ok: false; error: string } {
  const byKey = new Map(definitions.map((definition) => [definition.key, definition]));
  const patch: Record<string, number> = {};
  for (const [name, raw] of Object.entries(fields)) {
    if (name.startsWith("$ACTION_")) continue;
    if (!name.startsWith("setting_")) return { ok: false, error: INVALID_SETTING_MESSAGE };
    const key = name.slice("setting_".length);
    const definition = byKey.get(key);
    if (definition === undefined) return { ok: false, error: INVALID_SETTING_MESSAGE };
    if (!INTEGER_PATTERN.test(raw)) return { ok: false, error: INVALID_SETTING_MESSAGE };
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < definition.min || value > definition.max) {
      return { ok: false, error: INVALID_SETTING_MESSAGE };
    }
    patch[key] = value;
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: INVALID_SETTING_MESSAGE };
  return { ok: true, patch };
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value);
}

export function parseMessageSettings(value: unknown): MessageSettings {
  if (!isRecord(value) || !isRecord(value.settings) || !Array.isArray(value.definitions)) {
    failPayload("message settings");
  }
  const settings: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value.settings)) {
    if (!isInteger(raw)) failPayload("message settings");
    settings[key] = raw;
  }
  const definitions: MessageSettingDefinition[] = [];
  for (const raw of value.definitions) {
    if (!isRecord(raw)) failPayload("message settings");
    const defaultValue = raw.default;
    const minValue = raw.min;
    const maxValue = raw.max;
    if (
      typeof raw.key !== "string" ||
      typeof raw.label !== "string" ||
      typeof defaultValue !== "number" ||
      !Number.isFinite(defaultValue) ||
      typeof minValue !== "number" ||
      !Number.isFinite(minValue) ||
      typeof maxValue !== "number" ||
      !Number.isFinite(maxValue) ||
      (raw.unit !== undefined && typeof raw.unit !== "string")
    ) {
      failPayload("message settings");
    }
    definitions.push({
      key: raw.key,
      label: raw.label,
      default: defaultValue,
      min: minValue,
      max: maxValue,
      ...(typeof raw.unit === "string" ? { unit: raw.unit } : {}),
    });
  }
  return { settings, definitions };
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

const MESSAGE_STATS_COUNTER_KEY_SET = new Set<string>(MESSAGE_STATS_COUNTER_KEYS);
const GC_RESULT_KEYS = [
  "deliveriesPurged",
  "messagesPurged",
  "emailJobsPurged",
  "audiencesPurged",
  "tombstonesCreated",
  "tombstonesPurged",
  "verificationHashesCleared",
  "moderationWarningsPurged",
  "moderationEventsPurged",
] as const;
const GC_RESULT_KEY_SET = new Set<string>(GC_RESULT_KEYS);
const GC_RUN_KEYS = [
  "runId",
  "trigger",
  "state",
  "startedAt",
  "updatedAt",
  "finishedAt",
  "errorCode",
  "result",
] as const;
const GC_RUN_KEY_SET = new Set<string>(GC_RUN_KEYS);
const GC_STATUS_KEY_SET = new Set<string>(["run"]);
const EMAIL_JOB_KEY_SET = new Set<string>([
  "id",
  "purpose",
  "state",
  "attempts",
  "nextAttemptAt",
  "createdAt",
  "updatedAt",
  "skipReason",
  "lastError",
  "sentAt",
]);
const EMAIL_JOBS_LIST_KEY_SET = new Set<string>(["jobs", "nextCursor"]);

function isEmailJobState(value: unknown): value is EmailJobState {
  return EMAIL_JOB_STATES.some((state) => state === value);
}

export function parseMessageStats(value: unknown): MessageStats {
  if (!isRecord(value)) failPayload("message stats");
  const { counters, storage, emailJobs, uptimeSeconds } = value;
  if (
    typeof uptimeSeconds !== "number" ||
    !Number.isFinite(uptimeSeconds) ||
    !isRecord(counters) ||
    !isRecord(storage) ||
    !isRecord(emailJobs) ||
    !hasOnlyKeys(counters, MESSAGE_STATS_COUNTER_KEY_SET)
  ) {
    failPayload("message stats");
  }
  const numberField = (record: Record<string, unknown>, key: string): number => {
    const raw = record[key];
    if (typeof raw !== "number" || !Number.isFinite(raw)) failPayload("message stats");
    return raw;
  };
  const counterField = (key: MessageStatsCounterKey): number => {
    const raw = counters[key];
    if (!isNonNegativeInteger(raw)) failPayload("message stats");
    return raw;
  };
  const parsedCounters: MessageStatsCounters = {
    requests: counterField("requests"),
    rateLimited: counterField("rateLimited"),
    httpServerErrors: counterField("httpServerErrors"),
    emailSent: counterField("emailSent"),
    emailRetried: counterField("emailRetried"),
    emailFailed: counterField("emailFailed"),
    emailSkipped: counterField("emailSkipped"),
    emailReclaimed: counterField("emailReclaimed"),
    fanoutBatches: counterField("fanoutBatches"),
    fanoutCompleted: counterField("fanoutCompleted"),
    fanoutFailed: counterField("fanoutFailed"),
    gcStarted: counterField("gcStarted"),
    gcCompleted: counterField("gcCompleted"),
    gcFailed: counterField("gcFailed"),
    gcInterrupted: counterField("gcInterrupted"),
  };
  return {
    uptimeSeconds,
    counters: parsedCounters,
    storage: {
      messages: numberField(storage, "messages"),
      deliveries: numberField(storage, "deliveries"),
      unread: numberField(storage, "unread"),
      read: numberField(storage, "read"),
      archived: numberField(storage, "archived"),
      softDeleted: numberField(storage, "softDeleted"),
      addresses: numberField(storage, "addresses"),
      tombstones: numberField(storage, "tombstones"),
      preferences: numberField(storage, "preferences"),
    },
    emailJobs: {
      pending: numberField(emailJobs, "pending"),
      sending: numberField(emailJobs, "sending"),
      sent: numberField(emailJobs, "sent"),
      failed: numberField(emailJobs, "failed"),
      skipped: numberField(emailJobs, "skipped"),
    },
  };
}

export function parseGcResult(value: unknown): GcResult {
  if (!isRecord(value) || !hasOnlyKeys(value, GC_RESULT_KEY_SET)) failPayload("message cleanup");
  const field = (key: keyof GcResult): number => {
    const raw = value[key];
    if (!isNonNegativeInteger(raw)) failPayload("message cleanup");
    return raw;
  };
  return {
    deliveriesPurged: field("deliveriesPurged"),
    messagesPurged: field("messagesPurged"),
    emailJobsPurged: field("emailJobsPurged"),
    audiencesPurged: field("audiencesPurged"),
    tombstonesCreated: field("tombstonesCreated"),
    tombstonesPurged: field("tombstonesPurged"),
    verificationHashesCleared: field("verificationHashesCleared"),
    moderationWarningsPurged: field("moderationWarningsPurged"),
    moderationEventsPurged: field("moderationEventsPurged"),
  };
}

export function parseGcRun(value: unknown): GcRun {
  if (!isRecord(value) || !hasOnlyKeys(value, GC_RUN_KEY_SET)) failPayload("message cleanup run");
  const runId = value.runId;
  const trigger = value.trigger;
  const state = value.state;
  const startedAt = value.startedAt;
  const updatedAt = value.updatedAt;
  const finishedAt = value.finishedAt;
  const errorCode = value.errorCode;
  if (
    typeof runId !== "string" ||
    runId.length === 0 ||
    (trigger !== "manual" && trigger !== "periodic") ||
    (state !== "running" &&
      state !== "completed" &&
      state !== "failed" &&
      state !== "interrupted") ||
    !isNonNegativeInteger(startedAt) ||
    !isNonNegativeInteger(updatedAt) ||
    updatedAt < startedAt ||
    (finishedAt !== null && !isNonNegativeInteger(finishedAt)) ||
    (finishedAt !== null && finishedAt < startedAt) ||
    (errorCode !== null && errorCode !== "gc_error" && errorCode !== "interrupted")
  ) {
    failPayload("message cleanup run");
  }
  const stateConsistent =
    (state === "running" && finishedAt === null && errorCode === null) ||
    (state === "completed" && finishedAt !== null && errorCode === null) ||
    (state === "failed" && finishedAt !== null && errorCode === "gc_error") ||
    (state === "interrupted" && finishedAt !== null && errorCode === "interrupted");
  if (!stateConsistent) failPayload("message cleanup run");
  return {
    runId,
    trigger,
    state,
    startedAt,
    updatedAt,
    finishedAt,
    errorCode,
    result: parseGcResult(value.result),
  };
}

export function parseGcStatus(value: unknown): GcStatus {
  if (!isRecord(value) || !hasOnlyKeys(value, GC_STATUS_KEY_SET) || !("run" in value)) {
    failPayload("message cleanup status");
  }
  if (value.run === null) return { run: null };
  return { run: parseGcRun(value.run) };
}

export function parseAdminEmailJob(value: unknown): AdminEmailJob {
  if (!isRecord(value) || !hasOnlyKeys(value, EMAIL_JOB_KEY_SET)) failPayload("email job");
  const {
    id,
    purpose,
    state,
    attempts,
    nextAttemptAt,
    createdAt,
    updatedAt,
    skipReason,
    lastError,
    sentAt,
  } = value;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof purpose !== "string" ||
    !isEmailJobState(state) ||
    !isNonNegativeInteger(attempts) ||
    (nextAttemptAt !== null && !isNonNegativeInteger(nextAttemptAt)) ||
    !isNonNegativeInteger(createdAt) ||
    !isNonNegativeInteger(updatedAt) ||
    (skipReason !== null && typeof skipReason !== "string") ||
    (lastError !== null && typeof lastError !== "string") ||
    (sentAt !== null && !isNonNegativeInteger(sentAt)) ||
    !("nextAttemptAt" in value) ||
    !("skipReason" in value) ||
    !("lastError" in value) ||
    !("sentAt" in value)
  ) {
    failPayload("email job");
  }
  return {
    id,
    purpose,
    state,
    attempts,
    nextAttemptAt,
    createdAt,
    updatedAt,
    skipReason,
    lastError,
    sentAt,
  };
}

export function parseAdminEmailJobsList(value: unknown): AdminEmailJobsList {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, EMAIL_JOBS_LIST_KEY_SET) ||
    !Array.isArray(value.jobs) ||
    !("nextCursor" in value) ||
    (value.nextCursor !== null && typeof value.nextCursor !== "string")
  ) {
    failPayload("email jobs");
  }
  return {
    jobs: value.jobs.map((job) => parseAdminEmailJob(job)),
    nextCursor: value.nextCursor,
  };
}

/* -------------------------------------------------------------------------- */
/* Formatting and query helpers                                               */
/* -------------------------------------------------------------------------- */

export { formatUtcTimestamp } from "@/lib/format";

export function formatUptime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function queryHref(path: string, entries: Array<[string, string | undefined]>): string {
  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value !== undefined && value !== "") params.set(key, value);
  }
  const query = params.toString();
  return query === "" ? path : `${path}?${query}`;
}

export function parseOpaqueCursor(
  raw: string | string[] | undefined,
  maxLength = 1024,
): { valid: true; cursor?: string } | { valid: false } {
  if (raw === undefined) return { valid: true };
  if (typeof raw !== "string") return { valid: false };
  const chars = Array.from(raw);
  if (chars.length < 1 || chars.length > maxLength) return { valid: false };
  if (!chars.every((ch) => !/\s/u.test(ch) && !/[\p{Cc}\p{Cf}]/u.test(ch))) {
    return { valid: false };
  }
  return { valid: true, cursor: raw };
}

/* -------------------------------------------------------------------------- */
/* Broadcast                                                                  */
/* -------------------------------------------------------------------------- */

export type MessageBroadcastStatus =
  | "scanning"
  | "sent"
  | "no_recipients"
  | "stopped"
  | "abandoned";

export const MESSAGE_BROADCAST_STATUSES: readonly MessageBroadcastStatus[] = [
  "scanning",
  "sent",
  "no_recipients",
  "stopped",
  "abandoned",
];

export const MESSAGE_BROADCAST_TERMINAL_STATUSES: readonly MessageBroadcastStatus[] = [
  "sent",
  "no_recipients",
  "stopped",
  "abandoned",
];

export const MESSAGE_BROADCAST_STATUS_LABELS: Record<MessageBroadcastStatus, string> = {
  scanning: "Scanning",
  sent: "Sent",
  no_recipients: "No eligible recipients",
  stopped: "Stopped",
  abandoned: "Abandoned",
};

export interface AdminBroadcastRecord {
  broadcastId: string;
  status: MessageBroadcastStatus;
  revision: number;
  subject: string;
  body: string;
  authCursor?: string;
  audienceId?: string;
  excludeAuthSub?: string;
  owned: boolean;
  eligibleCount: number;
  entryCount: number;
  messageId?: string;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface BroadcastProgress {
  advanced: boolean;
  entryCount: number;
  eligibleCount: number;
}

interface BroadcastActionFields {
  message?: string;
  broadcastId?: string;
  status?: MessageBroadcastStatus;
  continue?: boolean;
  progress?: BroadcastProgress;
  redirectTo?: string;
}

export type BroadcastActionOutcome =
  | (BroadcastActionFields & { success: true; error?: undefined })
  | (BroadcastActionFields & { success: false; error: string });

export interface BroadcastStartFields {
  broadcastId: string;
  subject: string;
  body: string;
}

export function isBroadcastId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function isMessageBroadcastStatus(value: unknown): value is MessageBroadcastStatus {
  return MESSAGE_BROADCAST_STATUSES.some((status) => status === value);
}

export function isTerminalBroadcastStatus(status: MessageBroadcastStatus): boolean {
  return MESSAGE_BROADCAST_TERMINAL_STATUSES.includes(status);
}

export function broadcastTerminalReason(
  record: Pick<AdminBroadcastRecord, "status" | "lastError">,
): string | null {
  switch (record.status) {
    case "sent":
      return "This broadcast was already sent and cannot send again.";
    case "no_recipients":
      return "This broadcast found no eligible recipients.";
    case "stopped":
      return (
        "This broadcast stopped and cannot resume; start a new broadcast to send again." +
        (record.lastError ? ` (${record.lastError})` : "")
      );
    case "abandoned":
      return "This broadcast was abandoned; start a new broadcast to send again.";
    case "scanning":
      return null;
  }
}

export function validateBroadcastContent(
  subject: unknown,
  body: unknown,
): { ok: true; subject: string; body: string } | { ok: false; error: string } {
  if (typeof subject !== "string" || typeof body !== "string") {
    return { ok: false, error: "Enter a subject and message." };
  }
  const subjectBytes = utf8ByteLength(subject);
  if (subjectBytes < 1 || subjectBytes > MESSAGE_SUBJECT_MAX_BYTES) {
    return { ok: false, error: "Subject must be 1–200 UTF-8 bytes." };
  }
  const bodyBytes = utf8ByteLength(body);
  if (bodyBytes < 1 || bodyBytes > MESSAGE_BODY_MAX_BYTES) {
    return { ok: false, error: "Message must be 1–16,384 UTF-8 bytes." };
  }
  try {
    validateMessageStructuredPayload({ kind: "demo_note", subject, body });
  } catch (error) {
    if (error instanceof MessageProtocolError) {
      return {
        ok: false,
        error:
          error.code === "payload_too_large"
            ? "Broadcast content exceeds the 65,536-byte payload limit."
            : "Broadcast content contains invalid text or fields.",
      };
    }
    throw error;
  }
  return { ok: true, subject, body };
}

export function parseBroadcastRecord(value: unknown): AdminBroadcastRecord {
  if (!isRecord(value)) failPayload("broadcast");
  if (
    typeof value.broadcastId !== "string" ||
    !isBroadcastId(value.broadcastId) ||
    !isMessageBroadcastStatus(value.status) ||
    !isInteger(value.revision) ||
    value.revision < 1 ||
    typeof value.subject !== "string" ||
    typeof value.body !== "string" ||
    typeof value.excludeAuthSub !== "string" ||
    typeof value.owned !== "boolean" ||
    !isInteger(value.eligibleCount) ||
    value.eligibleCount < 0 ||
    !isInteger(value.entryCount) ||
    value.entryCount < 0 ||
    !isInteger(value.createdAt) ||
    value.createdAt < 0 ||
    !isInteger(value.updatedAt) ||
    value.updatedAt < 0
  ) {
    failPayload("broadcast");
  }
  const content = validateBroadcastContent(value.subject, value.body);
  if (!content.ok) failPayload("broadcast");
  const authCursor = optionalStringField(value, "authCursor", "broadcast");
  const audienceId = optionalStringField(value, "audienceId", "broadcast");
  const messageId = optionalStringField(value, "messageId", "broadcast");
  const lastError = optionalStringField(value, "lastError", "broadcast");
  return {
    broadcastId: value.broadcastId,
    status: value.status,
    revision: value.revision,
    subject: content.subject,
    body: content.body,
    ...(authCursor === undefined ? {} : { authCursor }),
    ...(audienceId === undefined ? {} : { audienceId }),
    excludeAuthSub: value.excludeAuthSub,
    owned: value.owned,
    eligibleCount: value.eligibleCount,
    entryCount: value.entryCount,
    ...(messageId === undefined ? {} : { messageId }),
    ...(lastError === undefined ? {} : { lastError }),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export function parseBroadcastActionOutcome(value: unknown): BroadcastActionOutcome {
  if (!isRecord(value)) failPayload("broadcast action");
  if (typeof value.success !== "boolean" || typeof value.continue !== "boolean") {
    failPayload("broadcast action");
  }
  if (!value.success) {
    if (typeof value.error !== "string" || value.error === "") failPayload("broadcast action");
    if ("broadcastId" in value && typeof value.broadcastId !== "string") {
      failPayload("broadcast action");
    }
    if ("status" in value && !isMessageBroadcastStatus(value.status)) {
      failPayload("broadcast action");
    }
    return {
      success: false,
      error: value.error,
      ...(typeof value.broadcastId === "string" ? { broadcastId: value.broadcastId } : {}),
      ...(isMessageBroadcastStatus(value.status) ? { status: value.status } : {}),
    };
  }
  if ("error" in value) failPayload("broadcast action");
  if (typeof value.broadcastId !== "string" || value.broadcastId === "") {
    failPayload("broadcast action");
  }
  if (!isMessageBroadcastStatus(value.status)) failPayload("broadcast action");
  for (const key of ["message", "redirectTo"] as const) {
    if (key in value && typeof value[key] !== "string") failPayload("broadcast action");
  }
  let progress: BroadcastProgress | undefined;
  if ("progress" in value) {
    const raw = value.progress;
    if (
      !isRecord(raw) ||
      typeof raw.advanced !== "boolean" ||
      !isInteger(raw.entryCount) ||
      raw.entryCount < 0 ||
      !isInteger(raw.eligibleCount) ||
      raw.eligibleCount < 0
    ) {
      failPayload("broadcast action");
    }
    progress = {
      advanced: raw.advanced,
      entryCount: raw.entryCount,
      eligibleCount: raw.eligibleCount,
    };
  }
  return {
    success: true,
    ...(typeof value.message === "string" ? { message: value.message } : {}),
    broadcastId: value.broadcastId,
    status: value.status,
    continue: value.continue,
    ...(progress === undefined ? {} : { progress }),
    ...(typeof value.redirectTo === "string" ? { redirectTo: value.redirectTo } : {}),
  };
}

export function broadcastShortId(broadcastId: string): string {
  return broadcastId.slice(0, 8);
}

/* -------------------------------------------------------------------------- */
/* Groups and fan-out                                                         */
/* -------------------------------------------------------------------------- */

export interface MessageGroup {
  id: string;
  label: string;
  displayName: string;
  contentProtection: string;
  postPolicy: string;
  memberVisibility: string;
  memberLimit: number;
  memberCount?: number;
  membershipVersion: number;
  role: "owner" | "member" | null;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface GroupList {
  groups: MessageGroup[];
  nextCursor?: string;
}

export interface FanoutAdminJob {
  messageId: string;
  audienceKind: string;
  groupId?: string;
  state: string;
  membershipVersion?: number;
  targetCount: number;
  deliveredCount: number;
  attempts: number;
  lastError?: string;
  failedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface FanoutJobsList {
  jobs: FanoutAdminJob[];
  nextCursor?: string;
}

export interface AdminGroupView {
  id: string;
  label: string;
  displayName: string;
  protectionLabel: string;
  postPolicyLabel: string;
  memberVisibilityLabel: string;
  memberLimit: number;
  memberCount?: number;
  deleted: boolean;
  deletedAtLabel?: string;
}

export interface AdminFanoutJobView {
  messageId: string;
  audienceKind: string;
  audienceKindLabel: string;
  groupId?: string;
  state: string;
  stateLabel: string;
  membershipVersion?: number;
  targetCount: number;
  deliveredCount: number;
  attempts: number;
  lastError?: string;
  failedAtLabel?: string;
  createdAtLabel: string;
  updatedAtLabel: string;
}

const PROTECTION_LABELS: Record<string, string> = {
  e2ee: "End-to-end encrypted",
  managed: "Managed encryption",
  plaintext: "Plaintext",
};

const POST_POLICY_LABELS: Record<string, string> = {
  members: "Any member can post",
  owners: "Owners only",
};

const MEMBER_VISIBILITY_LABELS: Record<string, string> = {
  members: "Members can view the directory",
  owners: "Owners only",
};

const FANOUT_STATE_LABELS: Record<string, string> = {
  pending: "Pending",
  sending: "Sending",
  complete: "Complete",
  failed: "Failed",
};

const AUDIENCE_KIND_LABELS: Record<string, string> = {
  group: "Group snapshot",
  explicit: "Explicit audience",
};

export function protectionLabel(protection: string): string {
  return PROTECTION_LABELS[protection] ?? protection;
}

export function postPolicyLabel(policy: string): string {
  return POST_POLICY_LABELS[policy] ?? policy;
}

export function memberVisibilityLabel(visibility: string): string {
  return MEMBER_VISIBILITY_LABELS[visibility] ?? visibility;
}

export function fanoutStateLabel(state: string): string {
  return FANOUT_STATE_LABELS[state] ?? state;
}

export function audienceKindLabel(kind: string): string {
  return AUDIENCE_KIND_LABELS[kind] ?? kind;
}

export function parseMessageGroup(value: unknown): MessageGroup {
  if (!isRecord(value)) failPayload("message group");
  if (
    typeof value.id !== "string" ||
    typeof value.label !== "string" ||
    typeof value.displayName !== "string" ||
    (value.contentProtection !== "e2ee" &&
      value.contentProtection !== "managed" &&
      value.contentProtection !== "plaintext") ||
    (value.postPolicy !== "members" && value.postPolicy !== "owners") ||
    (value.memberVisibility !== "members" && value.memberVisibility !== "owners") ||
    !isInteger(value.memberLimit) ||
    value.memberLimit < 1 ||
    !isInteger(value.membershipVersion) ||
    value.membershipVersion < 0 ||
    !("role" in value) ||
    (value.role !== null && value.role !== "owner" && value.role !== "member") ||
    !isInteger(value.createdAt) ||
    value.createdAt < 0 ||
    !isInteger(value.updatedAt) ||
    value.updatedAt < 0
  ) {
    failPayload("message group");
  }
  let memberCount: number | undefined;
  if ("memberCount" in value) {
    if (!isInteger(value.memberCount) || value.memberCount < 0) failPayload("message group");
    memberCount = value.memberCount;
  }
  let deletedAt: number | undefined;
  if ("deletedAt" in value) {
    if (!isInteger(value.deletedAt) || value.deletedAt < 0) failPayload("message group");
    deletedAt = value.deletedAt;
  }
  return {
    id: value.id,
    label: value.label,
    displayName: value.displayName,
    contentProtection: value.contentProtection,
    postPolicy: value.postPolicy,
    memberVisibility: value.memberVisibility,
    memberLimit: value.memberLimit,
    ...(memberCount === undefined ? {} : { memberCount }),
    membershipVersion: value.membershipVersion,
    role: value.role,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...(deletedAt === undefined ? {} : { deletedAt }),
  };
}

export function parseFanoutAdminJob(value: unknown): FanoutAdminJob {
  if (!isRecord(value)) failPayload("fanout job");
  if (
    typeof value.messageId !== "string" ||
    (value.audienceKind !== "group" && value.audienceKind !== "explicit") ||
    (value.state !== "pending" &&
      value.state !== "sending" &&
      value.state !== "complete" &&
      value.state !== "failed") ||
    !isInteger(value.targetCount) ||
    value.targetCount < 0 ||
    !isInteger(value.deliveredCount) ||
    value.deliveredCount < 0 ||
    !isInteger(value.attempts) ||
    value.attempts < 0 ||
    !isInteger(value.createdAt) ||
    value.createdAt < 0 ||
    !isInteger(value.updatedAt) ||
    value.updatedAt < 0
  ) {
    failPayload("fanout job");
  }
  const groupId = optionalStringField(value, "groupId", "fanout job");
  const membershipVersion = optionalIntegerField(value, "membershipVersion", "fanout job");
  if (membershipVersion !== undefined && membershipVersion < 0) failPayload("fanout job");
  const lastError = optionalStringField(value, "lastError", "fanout job");
  const failedAt = optionalIntegerField(value, "failedAt", "fanout job");
  if (failedAt !== undefined && failedAt < 0) failPayload("fanout job");
  return {
    messageId: value.messageId,
    audienceKind: value.audienceKind,
    ...(groupId === undefined ? {} : { groupId }),
    state: value.state,
    ...(membershipVersion === undefined ? {} : { membershipVersion }),
    targetCount: value.targetCount,
    deliveredCount: value.deliveredCount,
    attempts: value.attempts,
    ...(lastError === undefined ? {} : { lastError }),
    ...(failedAt === undefined ? {} : { failedAt }),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export function toAdminGroupView(
  group: MessageGroup,
  catalog: MessageLabelCatalog,
): AdminGroupView {
  const labelConfig = catalog.groups.find((config) => config.label === group.label);
  const displayName = labelConfig?.displayName ?? group.label;
  return {
    id: group.id,
    label: group.label,
    displayName,
    protectionLabel: protectionLabel(group.contentProtection),
    postPolicyLabel: postPolicyLabel(group.postPolicy),
    memberVisibilityLabel: memberVisibilityLabel(group.memberVisibility),
    memberLimit: group.memberLimit,
    ...(group.memberCount === undefined ? {} : { memberCount: group.memberCount }),
    deleted: group.deletedAt !== undefined,
    ...(group.deletedAt === undefined
      ? {}
      : { deletedAtLabel: formatUtcTimestamp(group.deletedAt) }),
  };
}

export function toAdminFanoutJobView(job: FanoutAdminJob): AdminFanoutJobView {
  return {
    messageId: job.messageId,
    audienceKind: job.audienceKind,
    audienceKindLabel: audienceKindLabel(job.audienceKind),
    ...(job.groupId === undefined ? {} : { groupId: job.groupId }),
    state: job.state,
    stateLabel: fanoutStateLabel(job.state),
    ...(job.membershipVersion === undefined ? {} : { membershipVersion: job.membershipVersion }),
    targetCount: job.targetCount,
    deliveredCount: job.deliveredCount,
    attempts: job.attempts,
    ...(job.lastError === undefined ? {} : { lastError: job.lastError }),
    ...(job.failedAt === undefined ? {} : { failedAtLabel: formatUtcTimestamp(job.failedAt) }),
    createdAtLabel: formatUtcTimestamp(job.createdAt),
    updatedAtLabel: formatUtcTimestamp(job.updatedAt),
  };
}

/* -------------------------------------------------------------------------- */
/* Moderation                                                                 */
/* -------------------------------------------------------------------------- */

export type ModerationEventKind =
  | "warning_issued"
  | "warning_revoked"
  | "ban_issued"
  | "ban_lifted"
  | "lexicon_replaced";

export interface ModerationLexicon {
  revision: number;
  updatedAt: number;
  terms: string[];
}

export interface ModerationAdminBan {
  bannedUntil: number;
  reason?: string;
  issuedBy: string;
  issuedAt: number;
  updatedAt: number;
}

export interface ModerationAdminWarning {
  id: string;
  reason: string;
  issuedBy: string;
  createdAt: number;
  acknowledgedAt?: number;
  revokedAt?: number;
  revokedBy?: string;
}

export interface ModerationWarningSummary {
  active: number;
  acknowledged: number;
  revoked: number;
  total: number;
}

export interface ModerationUserDetail {
  authSub: string;
  activeBan: ModerationAdminBan | null;
  warningSummary: ModerationWarningSummary;
  warnings: ModerationAdminWarning[];
}

export interface ModerationDirectoryUser {
  authSub: string;
  activeBan: ModerationAdminBan | null;
  unacknowledgedWarnings: number;
  totalWarnings: number;
  lastWarningAt: number | null;
  lastBannedAt: number | null;
}

export interface ModerationDirectoryPage {
  users: ModerationDirectoryUser[];
  total: number;
  limit: number;
  offset: number;
}

export interface ModerationEvent {
  seq: number;
  kind: ModerationEventKind;
  authSub?: string;
  actor: string;
  detail?: string;
  createdAt: number;
}

export interface ModerationEventsList {
  events: ModerationEvent[];
  nextCursor?: string;
}

export type ModerationBanStatus = "any" | "active" | "none";
export type ModerationWarningStatus = "any" | "active" | "none";
export type ModerationDirectorySort =
  | "last_warning"
  | "total_warnings"
  | "unacknowledged_warnings"
  | "last_ban"
  | "ban_expiry";
export type ModerationDirectoryDirection = "asc" | "desc";

export interface ModerationDirectoryParams {
  q: string;
  banStatus: ModerationBanStatus;
  warningStatus: ModerationWarningStatus;
  minWarnings: number;
  sort: ModerationDirectorySort;
  direction: ModerationDirectoryDirection;
  page: number;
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

export interface AdminModerationPageData {
  lexicon: ModerationLexicon | null;
  lexiconError: string | null;
  directory: ModerationDirectoryLoaded | null;
  directoryError: string | null;
  events: ModerationEventsList | null;
  eventsError: string | null;
  userDetail: ModerationUserDetail | null;
  userError: string | null;
  viewerSub: string | null;
}

const MODERATION_BAN_STATUSES: readonly ModerationBanStatus[] = ["any", "active", "none"];
const MODERATION_WARNING_STATUSES: readonly ModerationWarningStatus[] = ["any", "active", "none"];
const MODERATION_DIRECTORY_SORTS: readonly ModerationDirectorySort[] = [
  "last_warning",
  "total_warnings",
  "unacknowledged_warnings",
  "last_ban",
  "ban_expiry",
];
const MODERATION_DIRECTORY_DIRECTIONS: readonly ModerationDirectoryDirection[] = ["asc", "desc"];
const MODERATION_EVENT_KINDS: readonly ModerationEventKind[] = [
  "warning_issued",
  "warning_revoked",
  "ban_issued",
  "ban_lifted",
  "lexicon_replaced",
];

export const MODERATION_DIRECTORY_PAGE_SIZE = MESSAGE_MODERATION_DIRECTORY_PAGE_SIZE;
export const MODERATION_DIRECTORY_MAX_PAGE =
  Math.floor(MESSAGE_MODERATION_MAX_DIRECTORY_OFFSET / MODERATION_DIRECTORY_PAGE_SIZE) + 1;
export const MODERATION_DIRECTORY_MAX_MIN_WARNINGS = MESSAGE_MODERATION_MAX_DIRECTORY_MIN_WARNINGS;

function singleString(raw: string | string[] | undefined): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

function parseChoice<T extends string>(
  raw: string | string[] | undefined,
  choices: readonly T[],
  fallback: T,
): T {
  const value = singleString(raw);
  if (value === undefined) return fallback;
  return choices.find((choice) => choice === value) ?? fallback;
}

export function parseModerationDirectoryParams(
  searchParams: Record<string, string | string[] | undefined>,
): ModerationDirectoryParams {
  const rawQ = singleString(searchParams.q);
  const trimmedQ = rawQ === undefined ? "" : rawQ.trim();
  const q = trimmedQ === "" || utf8ByteLength(trimmedQ) > 128 ? "" : trimmedQ;
  const rawMin = singleString(searchParams.minWarnings);
  let minWarnings = 0;
  if (rawMin !== undefined && /^\d+$/.test(rawMin)) {
    const parsed = Number(rawMin);
    if (!Number.isSafeInteger(parsed)) {
      minWarnings = MODERATION_DIRECTORY_MAX_MIN_WARNINGS;
    } else {
      minWarnings = Math.min(parsed, MODERATION_DIRECTORY_MAX_MIN_WARNINGS);
    }
  }
  const rawPage = singleString(searchParams.page);
  let page = 1;
  if (rawPage !== undefined && /^[1-9]\d*$/.test(rawPage)) {
    const parsed = Number(rawPage);
    page = Number.isSafeInteger(parsed)
      ? Math.min(parsed, MODERATION_DIRECTORY_MAX_PAGE)
      : MODERATION_DIRECTORY_MAX_PAGE;
  }
  return {
    q,
    banStatus: parseChoice(searchParams.banStatus, MODERATION_BAN_STATUSES, "any"),
    warningStatus: parseChoice(searchParams.warningStatus, MODERATION_WARNING_STATUSES, "any"),
    minWarnings,
    sort: parseChoice(searchParams.sort, MODERATION_DIRECTORY_SORTS, "last_warning"),
    direction: parseChoice(searchParams.dir, MODERATION_DIRECTORY_DIRECTIONS, "desc"),
    page,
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

export function directoryStateEntries(params: ModerationDirectoryParams): Array<[string, string]> {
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

export function parseUserLookupParam(raw: string | string[] | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > 128) return undefined;
  return trimmed;
}

export function moderationDirectoryQueryEntries(
  params: ModerationDirectoryParams,
  options: { cursor?: string; user?: string } = {},
): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const [key, value] of directoryStateEntries(params)) entries[key] = value;
  if (params.page > 1) entries.page = String(params.page);
  if (options.cursor !== undefined) entries.cursor = options.cursor;
  if (options.user !== undefined) entries.user = options.user;
  return entries;
}

export function moderationIdentityView(
  identity: ModerationDirectoryIdentity | undefined,
  authSub: string,
): { username: string; name: string; fallback: boolean } {
  if (identity?.state === "resolved") {
    return {
      username: identity.username ?? authSub,
      name: identity.name ?? "",
      fallback: false,
    };
  }
  if (identity?.state === "missing") {
    return { username: authSub, name: "Former user", fallback: true };
  }
  return { username: authSub, name: "App user", fallback: true };
}

function optionalStringField(
  value: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  if (!(key in value)) return undefined;
  const field = value[key];
  if (typeof field !== "string") failPayload(label);
  return field;
}

function optionalIntegerField(
  value: Record<string, unknown>,
  key: string,
  label: string,
): number | undefined {
  if (!(key in value)) return undefined;
  const field = value[key];
  if (!isInteger(field)) failPayload(label);
  return field;
}

export function parseModerationLexicon(value: unknown): ModerationLexicon {
  if (
    !isRecord(value) ||
    !isInteger(value.revision) ||
    value.revision < 1 ||
    !isInteger(value.updatedAt) ||
    value.updatedAt < 0 ||
    !Array.isArray(value.terms)
  ) {
    failPayload("moderation lexicon");
  }
  const terms: string[] = [];
  for (const term of value.terms) {
    if (typeof term !== "string") failPayload("moderation lexicon");
    terms.push(term);
  }
  return {
    revision: value.revision,
    updatedAt: value.updatedAt,
    terms,
  };
}

export function parseModerationAdminBan(value: unknown): ModerationAdminBan | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !isInteger(value.bannedUntil) ||
    typeof value.issuedBy !== "string" ||
    !isInteger(value.issuedAt) ||
    !isInteger(value.updatedAt)
  ) {
    failPayload("moderation ban");
  }
  const reason = optionalStringField(value, "reason", "moderation ban");
  return {
    bannedUntil: value.bannedUntil,
    ...(reason === undefined ? {} : { reason }),
    issuedBy: value.issuedBy,
    issuedAt: value.issuedAt,
    updatedAt: value.updatedAt,
  };
}

export function parseModerationAdminWarning(value: unknown): ModerationAdminWarning {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.reason !== "string" ||
    typeof value.issuedBy !== "string" ||
    !isInteger(value.createdAt)
  ) {
    failPayload("moderation warning");
  }
  const acknowledgedAt = optionalIntegerField(value, "acknowledgedAt", "moderation warning");
  const revokedAt = optionalIntegerField(value, "revokedAt", "moderation warning");
  const revokedBy = optionalStringField(value, "revokedBy", "moderation warning");
  return {
    id: value.id,
    reason: value.reason,
    issuedBy: value.issuedBy,
    createdAt: value.createdAt,
    ...(acknowledgedAt === undefined ? {} : { acknowledgedAt }),
    ...(revokedAt === undefined ? {} : { revokedAt }),
    ...(revokedBy === undefined ? {} : { revokedBy }),
  };
}

export function parseModerationUserDetail(value: unknown): ModerationUserDetail {
  if (
    !isRecord(value) ||
    typeof value.authSub !== "string" ||
    !("activeBan" in value) ||
    !isRecord(value.warningSummary) ||
    !Array.isArray(value.warnings)
  ) {
    failPayload("moderation user");
  }
  const summary = value.warningSummary;
  if (
    !isInteger(summary.active) ||
    !isInteger(summary.acknowledged) ||
    !isInteger(summary.revoked) ||
    !isInteger(summary.total)
  ) {
    failPayload("moderation user");
  }
  const activeBan = parseModerationAdminBan(value.activeBan);
  return {
    authSub: value.authSub,
    activeBan,
    warningSummary: {
      active: summary.active,
      acknowledged: summary.acknowledged,
      revoked: summary.revoked,
      total: summary.total,
    },
    warnings: value.warnings.map((warning) => parseModerationAdminWarning(warning)),
  };
}

export function parseModerationDirectoryPage(value: unknown): ModerationDirectoryPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.users) ||
    !isInteger(value.total) ||
    !isInteger(value.limit) ||
    !isInteger(value.offset)
  ) {
    failPayload("moderation directory");
  }
  const users: ModerationDirectoryUser[] = [];
  for (const raw of value.users) {
    if (
      !isRecord(raw) ||
      typeof raw.authSub !== "string" ||
      !("activeBan" in raw) ||
      !isInteger(raw.unacknowledgedWarnings) ||
      !isInteger(raw.totalWarnings) ||
      !("lastWarningAt" in raw) ||
      (raw.lastWarningAt !== null && !isInteger(raw.lastWarningAt)) ||
      !("lastBannedAt" in raw) ||
      (raw.lastBannedAt !== null && !isInteger(raw.lastBannedAt))
    ) {
      failPayload("moderation directory");
    }
    users.push({
      authSub: raw.authSub,
      activeBan: parseModerationAdminBan(raw.activeBan),
      unacknowledgedWarnings: raw.unacknowledgedWarnings,
      totalWarnings: raw.totalWarnings,
      lastWarningAt: raw.lastWarningAt,
      lastBannedAt: raw.lastBannedAt,
    });
  }
  return { users, total: value.total, limit: value.limit, offset: value.offset };
}

function isModerationEventKind(value: unknown): value is ModerationEventKind {
  return MODERATION_EVENT_KINDS.some((kind) => kind === value);
}

export function parseModerationEvent(value: unknown): ModerationEvent {
  if (
    !isRecord(value) ||
    !isInteger(value.seq) ||
    !isModerationEventKind(value.kind) ||
    typeof value.actor !== "string" ||
    !isInteger(value.createdAt)
  ) {
    failPayload("moderation event");
  }
  const authSub = optionalStringField(value, "authSub", "moderation event");
  const detail = optionalStringField(value, "detail", "moderation event");
  return {
    seq: value.seq,
    kind: value.kind,
    ...(authSub === undefined ? {} : { authSub }),
    actor: value.actor,
    ...(detail === undefined ? {} : { detail }),
    createdAt: value.createdAt,
  };
}

export function parseModerationEventsList(value: unknown): ModerationEventsList {
  if (!isRecord(value) || !Array.isArray(value.events)) failPayload("moderation events");
  const nextCursor = optionalStringField(value, "nextCursor", "moderation events");
  return {
    events: value.events.map((event) => parseModerationEvent(event)),
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
}

export function parseModerationDirectoryIdentity(value: unknown): ModerationDirectoryIdentity {
  if (!isRecord(value) || typeof value.sub !== "string") failPayload("moderation identity");
  if (value.state !== "resolved" && value.state !== "missing" && value.state !== "unavailable") {
    failPayload("moderation identity");
  }
  if (value.state === "resolved") {
    if (typeof value.username !== "string") failPayload("moderation identity");
    const name = optionalStringField(value, "name", "moderation identity");
    return {
      sub: value.sub,
      state: value.state,
      username: value.username,
      ...(name === undefined ? {} : { name }),
    };
  }
  if ("username" in value || "name" in value) failPayload("moderation identity");
  return { sub: value.sub, state: value.state };
}

export function parseModerationDirectoryIdentities(
  value: unknown,
): Map<string, ModerationDirectoryIdentity> {
  if (!Array.isArray(value)) failPayload("moderation identities");
  const identities = new Map<string, ModerationDirectoryIdentity>();
  for (const item of value) {
    const identity = parseModerationDirectoryIdentity(item);
    identities.set(identity.sub, identity);
  }
  return identities;
}
