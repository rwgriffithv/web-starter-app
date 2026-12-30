import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/api/client";

export { ApiError };
import { isRecord } from "@/lib/guards";
import { isMessageContentProtection } from "@/lib/message-crypto-protocol";
import type {
  ActionResult,
  AddressState,
  AudienceKind,
  ConfirmAddressData,
  ConversationDetailData,
  CryptoBackupView,
  CryptoIdentityView,
  Delivery,
  DeliveryProjection,
  DeliveryState,
  DeliverySummary,
  FanoutState,
  GroupAccessMode,
  GroupMember,
  GroupRef,
  GroupRole,
  GroupsListData,
  InboxDetail,
  InboxDetailData,
  InboxItemResponse,
  InboxListData,
  Message,
  MessageContentProtection,
  MessageGroup,
  MessageGroupLabelConfig,
  MessageLabelCatalog,
  MessageListItem,
  MessageSettingsData,
  MessageStructuredPayload,
  MessageThreadLabelConfig,
  MessageWrapFields,
  MessagesLayoutData,
  ModerationActiveBan,
  ModerationStatus,
  ModerationUserWarning,
  MuteCandidateView,
  MutedSenderView,
  MuteCategory,
  NewMessageData,
  NotificationPreferences,
  OutboxDetail,
  OutboxDetailData,
  OutboxFanout,
  OutboxListData,
  PostPolicy,
  MemberVisibility,
  Thread,
  ThreadDetailData,
  ThreadParticipant,
  ThreadSummary,
  UserLabelEntry,
  UserLabelMap,
  WrapSetupContextData,
  WrapSetupMember,
} from "./types";

/* -------------------------------------------------------------------------- */
/* Raw value helpers                                                          */
/* -------------------------------------------------------------------------- */

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord | null {
  return isRecord(value) ? value : null;
}

function firstRecord(...values: unknown[]): RawRecord | null {
  for (const value of values) {
    const record = asRecord(value);
    if (record !== null) return record;
  }
  return null;
}

function str(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string") return value;
  }
  return undefined;
}

function numValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function firstNum(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = numValue(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function bool(...values: unknown[]): boolean | undefined {
  for (const value of values) {
    if (typeof value === "boolean") return value;
    if (value === "true" || value === "1" || value === 1) return true;
    if (value === "false" || value === "0" || value === 0) return false;
  }
  return undefined;
}

function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  if (record !== null) {
    for (const key of ["items", "data", "rows", "results"]) {
      if (Array.isArray(record[key])) return record[key] as unknown[];
    }
  }
  return [];
}

function timestamp(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    if (value.trim() === "") return fallback;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return fallback;
}

function setOptional<T extends object, K extends string, V>(
  target: T,
  key: K,
  value: V | undefined,
): void {
  if (value !== undefined) {
    (target as Record<string, unknown>)[key] = value;
  }
}

function toProtection(value: unknown): MessageContentProtection {
  return isMessageContentProtection(value) ? value : "plaintext";
}

function toPostPolicy(value: unknown): PostPolicy {
  return value === "owners" ? "owners" : "members";
}

function toMemberVisibility(value: unknown): MemberVisibility {
  return value === "owners" ? "owners" : "members";
}

function toRole(value: unknown): GroupRole | null {
  return value === "owner" || value === "member" ? value : null;
}

function toDeliveryState(value: unknown): DeliveryState {
  return value === "read" || value === "archived" ? value : "unread";
}

function toFanoutState(value: unknown): FanoutState {
  if (value === "pending" || value === "sending" || value === "complete" || value === "failed") {
    return value;
  }
  return "pending";
}

function toAudienceKind(value: unknown): AudienceKind {
  return value === "explicit" ? "explicit" : "group";
}

/* -------------------------------------------------------------------------- */
/* Domain normalizers                                                         */
/* -------------------------------------------------------------------------- */

export function normalizeMessage(raw: unknown): Message {
  const r = asRecord(raw) ?? {};
  const protection = toProtection(r.contentProtection ?? r.protection);
  const message: Message = {
    id: str(r.id) ?? "",
    sourceApp: str(r.sourceApp, r.source_app) ?? "app",
    senderPrincipal: str(r.senderPrincipal, r.sender_principal) ?? "",
    senderKind: r.senderKind === "service" || r.sender_kind === "service" ? "service" : "user",
    contentProtection: protection,
    createdAt: timestamp(r.createdAt ?? r.created_at),
  };
  const senderAuthSub = str(r.senderAuthSub, r.sender_auth_sub);
  setOptional(message, "senderAuthSub", senderAuthSub);
  const contentEnvelope = str(r.contentEnvelope, r.content_envelope);
  setOptional(message, "contentEnvelope", contentEnvelope);
  const notificationPath = str(r.notificationPath, r.notification_path);
  setOptional(message, "notificationPath", notificationPath);
  const idempotencyKey = str(r.idempotencyKey, r.idempotency_key);
  setOptional(message, "idempotencyKey", idempotencyKey);
  const groupId = str(r.groupId, r.group_id);
  setOptional(message, "groupId", groupId);
  const threadId = str(r.threadId, r.thread_id);
  setOptional(message, "threadId", threadId);
  const replyToMessageId = str(r.replyToMessageId, r.reply_to_message_id);
  setOptional(message, "replyToMessageId", replyToMessageId);
  const senderLabel = str(r.senderLabel, r.sender_label);
  setOptional(message, "senderLabel", senderLabel);
  const senderAdmin = bool(r.senderAdmin, r.sender_admin);
  setOptional(message, "senderAdmin", senderAdmin);
  const senderUsername = str(r.senderUsername, r.sender_username);
  setOptional(message, "senderUsername", senderUsername);

  const decoded = extractDecodedPayload(r);
  setOptional(message, "decoded", decoded);
  return message;
}

function extractDecodedPayload(r: RawRecord): MessageStructuredPayload | undefined {
  const candidate = firstRecord(
    r.decoded,
    r.decodedPayload,
    r.decoded_payload,
    r.decodedContent,
    r.decoded_content,
    r.payload,
    r.content,
  );
  const source = candidate ?? r;
  const subject = typeof source.subject === "string" ? source.subject : undefined;
  const body = typeof source.body === "string" ? source.body : undefined;
  if (subject === undefined || body === undefined) return undefined;
  const kind = str(source.kind) ?? "demo_note";
  const payload: MessageStructuredPayload = { kind, subject, body };
  const data = source.data;
  if (isRecord(data)) payload.data = data;
  const actionUrl = str(source.actionUrl, source.action_url);
  if (actionUrl !== undefined) payload.actionUrl = actionUrl;
  const sourceRef = str(source.sourceRef, source.source_ref);
  if (sourceRef !== undefined) payload.sourceRef = sourceRef;
  return payload;
}

function normalizeDelivery(raw: unknown): Delivery {
  const r = asRecord(raw) ?? {};
  const delivery: Delivery = {
    id: str(r.id) ?? "",
    messageId: str(r.messageId, r.message_id) ?? "",
    recipientAuthSub: str(r.recipientAuthSub, r.recipient_auth_sub) ?? "",
    state: toDeliveryState(r.state),
    createdAt: timestamp(r.createdAt ?? r.created_at),
    updatedAt: timestamp(r.updatedAt ?? r.updated_at),
  };
  const readAt = firstNum(r.readAt, r.read_at);
  setOptional(delivery, "readAt", readAt);
  const archivedAt = firstNum(r.archivedAt, r.archived_at);
  setOptional(delivery, "archivedAt", archivedAt);
  const deletedAt = firstNum(r.deletedAt, r.deleted_at);
  setOptional(delivery, "deletedAt", deletedAt);
  return delivery;
}

function normalizeDeliveryProjection(raw: unknown): DeliveryProjection {
  const r = asRecord(raw) ?? {};
  const projection: DeliveryProjection = {
    id: str(r.id) ?? "",
    state: toDeliveryState(r.state),
    createdAt: timestamp(r.createdAt ?? r.created_at),
    updatedAt: timestamp(r.updatedAt ?? r.updated_at),
  };
  const readAt = firstNum(r.readAt, r.read_at);
  setOptional(projection, "readAt", readAt);
  const archivedAt = firstNum(r.archivedAt, r.archived_at);
  setOptional(projection, "archivedAt", archivedAt);
  return projection;
}

function normalizeThreadSummary(raw: unknown): ThreadSummary {
  const r = asRecord(raw) ?? {};
  const summary: ThreadSummary = { id: str(r.id) ?? "" };
  const label = str(r.label);
  setOptional(summary, "label", label);
  const rootMessageId = str(r.rootMessageId, r.root_message_id);
  setOptional(summary, "rootMessageId", rootMessageId);
  const protection = r.contentProtection ?? r.content_protection;
  if (isMessageContentProtection(protection)) summary.contentProtection = protection;
  const replyCount = firstNum(r.replyCount, r.reply_count);
  setOptional(summary, "replyCount", replyCount);
  return summary;
}

function normalizeThread(raw: unknown): Thread {
  const r = asRecord(raw) ?? {};
  const thread: Thread = {
    id: str(r.id) ?? "",
    rootMessageId: str(r.rootMessageId, r.root_message_id) ?? "",
    createdAt: timestamp(r.createdAt ?? r.created_at),
    updatedAt: timestamp(r.updatedAt ?? r.updated_at),
  };
  const groupId = str(r.groupId, r.group_id);
  setOptional(thread, "groupId", groupId);
  const label = str(r.label);
  setOptional(thread, "label", label);
  const protection = r.contentProtection ?? r.content_protection;
  if (isMessageContentProtection(protection)) thread.contentProtection = protection;
  return thread;
}

export function normalizeMessageListItem(raw: unknown): MessageListItem {
  const r = asRecord(raw);
  if (r === null) {
    return { message: normalizeMessage({}) };
  }
  if (isRecord(r.message)) {
    const item: MessageListItem = { message: normalizeMessage(r.message) };
    if (isRecord(r.delivery)) item.delivery = normalizeDeliveryProjection(r.delivery);
    else if (isRecord(r.deliveryProjection)) {
      item.delivery = normalizeDeliveryProjection(r.deliveryProjection);
    }
    if (isRecord(r.thread)) item.thread = normalizeThreadSummary(r.thread);
    return item;
  }
  const item: MessageListItem = { message: normalizeMessage(r) };
  if (isRecord(r.delivery)) item.delivery = normalizeDeliveryProjection(r.delivery);
  if (isRecord(r.thread)) item.thread = normalizeThreadSummary(r.thread);
  return item;
}

function normalizeInboxItem(raw: unknown): InboxItemResponse {
  const r = asRecord(raw) ?? {};
  if (isRecord(r.message) || isRecord(r.delivery)) {
    return {
      message: normalizeMessage(r.message),
      delivery: normalizeDelivery(r.delivery),
    };
  }
  return { message: normalizeMessage(r), delivery: normalizeDelivery({}) };
}

function normalizeGroup(raw: unknown): MessageGroup {
  const r = asRecord(raw) ?? {};
  const group: MessageGroup = {
    id: str(r.id) ?? "",
    label: str(r.label) ?? "direct",
    displayName: str(r.displayName, r.display_name, r.name) ?? "",
    contentProtection: toProtection(r.contentProtection ?? r.content_protection ?? r.protection),
    postPolicy: toPostPolicy(r.postPolicy ?? r.post_policy),
    memberVisibility: toMemberVisibility(r.memberVisibility ?? r.member_visibility),
    memberLimit: firstNum(r.memberLimit, r.member_limit) ?? 20,
    membershipVersion: firstNum(r.membershipVersion, r.membership_version) ?? 1,
    role: toRole(r.role),
    createdAt: timestamp(r.createdAt ?? r.created_at),
    updatedAt: timestamp(r.updatedAt ?? r.updated_at),
  };
  const memberCount = firstNum(r.memberCount, r.member_count);
  setOptional(group, "memberCount", memberCount);
  const deletedAt = firstNum(r.deletedAt, r.deleted_at);
  if (deletedAt !== undefined && deletedAt > 0) group.deletedAt = deletedAt;
  return group;
}

function normalizeGroupRef(raw: unknown): GroupRef {
  const r = asRecord(raw) ?? {};
  return {
    id: str(r.id) ?? "",
    label: str(r.label) ?? "direct",
    displayName: str(r.displayName, r.display_name, r.name) ?? "",
    contentProtection: toProtection(r.contentProtection ?? r.content_protection ?? r.protection),
    postPolicy: toPostPolicy(r.postPolicy ?? r.post_policy),
    memberVisibility: toMemberVisibility(r.memberVisibility ?? r.member_visibility),
  };
}

function normalizeGroupRow(raw: unknown): MessageGroup {
  const r = asRecord(raw) ?? {};
  const inner = firstRecord(r.raw, r.group);
  const outerView = asRecord(r.view);
  const group = normalizeGroup(inner ?? r);
  const viewDisplayName = str(
    outerView?.displayName,
    outerView?.display_name,
    r.displayName,
    r.display_name,
  );
  if (inner !== null && viewDisplayName !== undefined) group.displayName = viewDisplayName;
  return group;
}

function normalizeGroupMember(raw: unknown): GroupMember {
  const r = asRecord(raw) ?? {};
  const member: GroupMember = {
    authSub: str(r.authSub, r.auth_sub, r.sub) ?? "",
    role: toRole(r.role) ?? "member",
    addedAt: timestamp(r.addedAt ?? r.added_at),
  };
  const label = str(r.label, r.displayLabel, r.display_label, r.name);
  setOptional(member, "label", label);
  const displayLabel = str(r.displayLabel, r.display_label);
  setOptional(member, "displayLabel", displayLabel);
  const admin = bool(r.admin, r.isAdmin, r.is_admin);
  setOptional(member, "admin", admin);
  const username = str(r.username);
  setOptional(member, "username", username);
  return member;
}

function normalizeParticipant(raw: unknown): ThreadParticipant {
  const r = asRecord(raw) ?? {};
  return {
    authSub: str(r.authSub, r.auth_sub, r.sub) ?? "",
    addedAt: timestamp(r.addedAt ?? r.added_at),
  };
}

function normalizeLabelEntry(raw: unknown): UserLabelEntry | null {
  if (typeof raw === "string") {
    return { label: raw, admin: false };
  }
  const r = asRecord(raw);
  if (r === null) return null;
  const label = str(r.label, r.name, r.displayLabel, r.display_label);
  if (label === undefined) return null;
  const entry: UserLabelEntry = {
    label,
    admin: bool(r.admin, r.isAdmin, r.is_admin) ?? false,
  };
  const username = str(r.username);
  setOptional(entry, "username", username);
  return entry;
}

export function normalizeLabelMap(raw: unknown): UserLabelMap {
  if (Array.isArray(raw)) {
    const labels: UserLabelMap = {};
    for (const item of raw) {
      const r = asRecord(item);
      if (r === null) continue;
      const sub = str(r.authSub, r.auth_sub, r.sub);
      const entry = normalizeLabelEntry(r);
      if (sub !== undefined && entry !== null) labels[sub] = entry;
    }
    return labels;
  }
  const r = asRecord(raw);
  if (r === null) return {};
  const nested = firstRecord(r.labels, r.users, r.userLabels, r.user_labels);
  if (nested !== null && nested !== r) return normalizeLabelMap(nested);
  const labels: UserLabelMap = {};
  for (const [sub, value] of Object.entries(r)) {
    const entry = normalizeLabelEntry(value);
    if (entry !== null) labels[sub] = entry;
  }
  return labels;
}

function normalizeGroupLabelConfig(raw: unknown): MessageGroupLabelConfig | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const label = str(r.label);
  const displayName = str(r.displayName, r.display_name);
  if (label === undefined || displayName === undefined) return null;
  const config: MessageGroupLabelConfig = {
    label,
    displayName,
    postPolicy: toPostPolicy(r.postPolicy ?? r.post_policy),
    memberVisibility: toMemberVisibility(r.memberVisibility ?? r.member_visibility),
    createPolicy: r.createPolicy === "admin" || r.create_policy === "admin" ? "admin" : "users",
  };
  const memberLimit = firstNum(r.memberLimit, r.member_limit);
  setOptional(config, "memberLimit", memberLimit);
  return config;
}

function normalizeThreadLabelConfig(raw: unknown): MessageThreadLabelConfig | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const label = str(r.label);
  const displayName = str(r.displayName, r.display_name);
  if (label === undefined || displayName === undefined) return null;
  return { label, displayName };
}

function normalizeCatalog(raw: unknown): MessageLabelCatalog | undefined {
  const direct = asRecord(raw);
  if (direct === null) return undefined;
  const source = firstRecord(
    direct.catalog,
    direct.groupCatalog,
    direct.group_catalog,
    direct.labelCatalog,
    direct.label_catalog,
    direct,
  );
  if (source === null) return undefined;
  const groupsRaw = Array.isArray(source.groups)
    ? source.groups
    : Array.isArray(direct.groups)
      ? direct.groups
      : [];
  const threadsRaw = Array.isArray(source.threads)
    ? source.threads
    : Array.isArray(direct.threads)
      ? direct.threads
      : [];
  const groups = groupsRaw
    .map(normalizeGroupLabelConfig)
    .filter((item): item is MessageGroupLabelConfig => item !== null);
  const threads = threadsRaw
    .map(normalizeThreadLabelConfig)
    .filter((item): item is MessageThreadLabelConfig => item !== null);
  // If an explicit catalog object was present, accept it even when empty.
  const hasCatalogKeys =
    Array.isArray(source.groups) || Array.isArray(source.threads) || source !== direct;
  if (!hasCatalogKeys) return undefined;
  return { groups, threads };
}

function normalizeWrap(raw: unknown): MessageWrapFields | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const groupId = str(r.groupId, r.group_id);
  const recipientAuthSub = str(r.recipientAuthSub, r.recipient_auth_sub);
  const suite = str(r.suite);
  const recipientFingerprint = str(r.recipientFingerprint, r.recipient_fingerprint);
  const ephemeralPublicKey = str(r.ephemeralPublicKey, r.ephemeral_public_key);
  const nonce = str(r.nonce);
  const wrappedKey = str(r.wrappedKey, r.wrapped_key);
  const createdByAuthSub = str(r.createdByAuthSub, r.created_by_auth_sub);
  if (
    groupId === undefined ||
    recipientAuthSub === undefined ||
    suite === undefined ||
    recipientFingerprint === undefined ||
    ephemeralPublicKey === undefined ||
    nonce === undefined ||
    wrappedKey === undefined ||
    createdByAuthSub === undefined
  ) {
    return null;
  }
  return {
    groupId,
    recipientAuthSub,
    suite,
    recipientFingerprint,
    ephemeralPublicKey,
    nonce,
    wrappedKey,
    createdByAuthSub,
  };
}

function normalizeActiveBan(raw: unknown): ModerationActiveBan | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const bannedUntil = firstNum(r.bannedUntil, r.banned_until);
  if (bannedUntil === undefined) return null;
  const ban: ModerationActiveBan = { bannedUntil };
  const reason = str(r.reason);
  setOptional(ban, "reason", reason);
  return ban;
}

function normalizeModerationStatus(raw: unknown): ModerationStatus | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const activeBan = normalizeActiveBan(r.activeBan ?? r.active_ban ?? r.ban);
  const warnings = list(r.warnings).flatMap((item): ModerationUserWarning[] => {
    const w = asRecord(item);
    if (w === null) return [];
    const id = str(w.id, w.warningId, w.warning_id);
    const reason = str(w.reason);
    if (id === undefined || reason === undefined) return [];
    return [
      {
        id,
        reason,
        createdAt: timestamp(w.createdAt ?? w.created_at),
      },
    ];
  });
  return { activeBan, warnings };
}

function normalizeOutboxFanout(raw: unknown): OutboxFanout | undefined {
  const r = asRecord(raw);
  if (r === null) return undefined;
  const fanout: OutboxFanout = {
    state: toFanoutState(r.state),
    audienceKind: toAudienceKind(r.audienceKind ?? r.audience_kind),
    recipientLimit: firstNum(r.recipientLimit, r.recipient_limit) ?? 0,
    targetCount: firstNum(r.targetCount, r.target_count) ?? 0,
    deliveredCount: firstNum(r.deliveredCount, r.delivered_count) ?? 0,
    attempts: firstNum(r.attempts) ?? 0,
  };
  const groupId = str(r.groupId, r.group_id);
  setOptional(fanout, "groupId", groupId);
  const membershipVersion = firstNum(r.membershipVersion, r.membership_version);
  setOptional(fanout, "membershipVersion", membershipVersion);
  const lastError = str(r.lastError, r.last_error);
  setOptional(fanout, "lastError", lastError);
  const failedAt = firstNum(r.failedAt, r.failed_at);
  setOptional(fanout, "failedAt", failedAt);
  return fanout;
}

function normalizeDeliverySummary(raw: unknown): DeliverySummary | undefined {
  const r = asRecord(raw);
  if (r === null) return undefined;
  const summary: DeliverySummary = {
    total: firstNum(r.total) ?? 0,
  };
  const unread = firstNum(r.unread);
  setOptional(summary, "unread", unread);
  const read = firstNum(r.read);
  setOptional(summary, "read", read);
  const archived = firstNum(r.archived);
  setOptional(summary, "archived", archived);
  const deleted = firstNum(r.deleted);
  setOptional(summary, "deleted", deleted);
  return summary;
}

function normalizePreferences(raw: unknown): NotificationPreferences | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const nested = asRecord(r.preferences);
  const source = nested ?? r;
  if (
    !("direct" in source) &&
    !("group" in source) &&
    !("thread" in source) &&
    !("mutedDirect" in source) &&
    !("muted_direct" in source)
  ) {
    return null;
  }
  const stringArray = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return {
    direct: bool(source.direct) ?? false,
    group: bool(source.group) ?? false,
    thread: bool(source.thread) ?? false,
    mutedDirect: stringArray(source.mutedDirect ?? source.muted_direct),
    mutedGroup: stringArray(source.mutedGroup ?? source.muted_group),
    mutedThread: stringArray(source.mutedThread ?? source.muted_thread),
  };
}

function normalizeCandidates(raw: unknown): MuteCandidateView[] {
  return list(raw).flatMap((item, fallbackIndex): MuteCandidateView[] => {
    const r = asRecord(item);
    if (r === null) return [];
    const label = str(r.label, r.displayLabel, r.display_label, r.name);
    if (label === undefined) return [];
    const candidate: MuteCandidateView = {
      index: firstNum(r.index) ?? fallbackIndex,
      label,
    };
    const authSub = str(r.authSub, r.auth_sub, r.sub);
    setOptional(candidate, "authSub", authSub);
    const username = str(r.username);
    setOptional(candidate, "username", username);
    return [candidate];
  });
}

function normalizeMuted(
  raw: unknown,
  preferences: NotificationPreferences | null,
  category: MuteCategory,
): MutedSenderView[] {
  const fallbackSubs =
    category === "direct"
      ? (preferences?.mutedDirect ?? [])
      : category === "group"
        ? (preferences?.mutedGroup ?? [])
        : (preferences?.mutedThread ?? []);
  if (Array.isArray(raw)) {
    return raw.flatMap((item, fallbackIndex): MutedSenderView[] => {
      const r = asRecord(item);
      if (r === null) return [];
      const index = firstNum(r.index) ?? fallbackIndex;
      const authSub = str(r.authSub, r.auth_sub, r.sub) ?? fallbackSubs[index] ?? "";
      const label = str(r.label, r.displayLabel, r.display_label, r.name) ?? "App user";
      const view: MutedSenderView = { index, authSub, label };
      const username = str(r.username);
      setOptional(view, "username", username);
      return [view];
    });
  }
  return fallbackSubs.map((authSub, index) => ({ index, authSub, label: "App user" }));
}

function normalizeBackup(raw: unknown): CryptoBackupView | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const kdfIterations = firstNum(r.kdfIterations, r.kdf_iterations);
  if (kdfIterations === undefined) return null;
  return {
    identityFingerprint: str(r.identityFingerprint, r.identity_fingerprint) ?? "",
    suite: str(r.suite) ?? "",
    kdf: str(r.kdf) ?? "PBKDF2-SHA-256",
    kdfIterations,
    salt: str(r.salt) ?? "",
    nonce: str(r.nonce) ?? "",
    ciphertext: str(r.ciphertext) ?? "",
    version: firstNum(r.version) ?? 1,
  };
}

function normalizeIdentity(raw: unknown): CryptoIdentityView | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const fingerprint = str(r.fingerprint);
  const publicIdentityJson = str(r.publicIdentityJson, r.public_identity_json);
  if (fingerprint === undefined || publicIdentityJson === undefined) return null;
  return {
    fingerprint,
    publicIdentityJson,
    backup: normalizeBackup(r.backup),
  };
}

/* -------------------------------------------------------------------------- */
/* Read normalizers                                                           */
/* -------------------------------------------------------------------------- */

export function normalizeLayoutData(raw: unknown): MessagesLayoutData {
  const r = asRecord(raw) ?? {};
  const statusRaw =
    r.moderationStatus ?? r.moderation_status ?? r.status ?? r.moderation ?? r.layout;
  return {
    configured: bool(r.configured) ?? true,
    moderationStatus: normalizeModerationStatus(statusRaw),
  };
}

export function normalizeGroupsListData(raw: unknown): GroupsListData {
  const r = asRecord(raw);
  const groupsSource = Array.isArray(raw)
    ? raw
    : r === null
      ? []
      : (r.groups ?? r.items ?? r.rows ?? []);
  const result: GroupsListData = {
    groups: list(groupsSource)
      .map(normalizeGroupRow)
      .filter((group) => group.id !== ""),
    labels: normalizeLabelMap(r?.labels ?? r?.userLabels ?? r?.users),
  };
  const nextCursor = str(r?.nextCursor, r?.next_cursor);
  setOptional(result, "nextCursor", nextCursor);
  const catalog = normalizeCatalog(r);
  setOptional(result, "catalog", catalog);
  const configured = bool(r?.configured);
  setOptional(result, "configured", configured);
  return result;
}

export function normalizeConversationDetailData(raw: unknown): ConversationDetailData {
  const r = asRecord(raw);
  if (r === null) throw new ApiError(502, "invalid_response");
  const groupRecord = firstRecord(r.group, r.conversation);
  const directGroup = typeof r.label === "string" && typeof r.id === "string" ? r : null;
  const groupSource = groupRecord ?? directGroup;
  if (groupSource === null) throw new ApiError(502, "invalid_response");
  const group = normalizeGroup(groupSource);
  const membershipRole = toRole(r.membershipRole ?? r.membership_role ?? r.role) ?? group.role;
  group.role = membershipRole;
  const modeRaw = str(r.mode);
  const mode: GroupAccessMode =
    modeRaw === "owner" ||
    modeRaw === "member" ||
    modeRaw === "admin_read_only" ||
    modeRaw === "none"
      ? modeRaw
      : membershipRole !== null
        ? membershipRole
        : "none";
  const messagesSource = r.messages ?? r.items ?? r.timeline ?? [];
  const result: ConversationDetailData = {
    group,
    mode,
    membershipRole,
    readScope: r.readScope === "all" || r.read_scope === "all" ? "all" : "member",
    messages: list(messagesSource).map(normalizeMessageListItem),
    members: list(r.members ?? r.directory).map(normalizeGroupMember),
    labels: normalizeLabelMap(r.labels ?? r.userLabels ?? r.users),
    ownWrap: normalizeWrap(r.ownWrap ?? r.own_wrap ?? r.wrap ?? firstRecord(r.crypto)?.ownWrap),
    coverageComplete:
      bool(
        r.coverageComplete,
        r.coverage_complete,
        r.wrapCoverageComplete,
        r.wrap_coverage_complete,
        firstRecord(r.crypto)?.coverageComplete,
        firstRecord(r.crypto)?.coverage_complete,
      ) ?? true,
  };
  const nextCursor = str(r.nextCursor, r.next_cursor);
  setOptional(result, "nextCursor", nextCursor);
  const catalog = normalizeCatalog(r);
  setOptional(result, "catalog", catalog);
  const configured = bool(r.configured);
  setOptional(result, "configured", configured);
  const sourceApp = str(r.sourceApp, r.source_app, result.messages[0]?.message.sourceApp);
  setOptional(result, "sourceApp", sourceApp);
  return result;
}

export function normalizeNewMessageData(
  raw: unknown,
  requestedMode: "direct" | "group",
): NewMessageData {
  const r = asRecord(raw) ?? {};
  const mode = r.mode === "group" || r.mode === "direct" ? r.mode : requestedMode;
  const catalog = normalizeCatalog(r);
  const cert = normalizeCatalog(firstRecord(r.groupCatalog, r.group_catalog));
  const resolvedCatalog = catalog ?? cert ?? null;
  return {
    mode,
    viewerReady:
      bool(
        r.viewerReady,
        r.viewer_ready,
        r.cryptoReady,
        r.crypto_ready,
        r.ready,
        firstRecord(r.crypto)?.ready,
      ) ?? false,
    catalog: resolvedCatalog,
    groupMemberCap:
      firstNum(
        r.groupMemberCap,
        r.group_member_cap,
        r.defaultMemberLimit,
        r.default_member_limit,
        r.memberLimitCap,
        r.member_limit_cap,
      ) ?? null,
    ...(bool(r.configured) === undefined ? {} : { configured: bool(r.configured) }),
  };
}

export function normalizeInboxListData(raw: unknown): InboxListData {
  const r = asRecord(raw);
  const itemsSource = Array.isArray(raw) ? raw : r === null ? [] : (r.items ?? r.inbox ?? []);
  const result: InboxListData = {
    items: list(itemsSource).map(normalizeInboxItem),
    labels: normalizeLabelMap(r?.labels ?? r?.userLabels ?? r?.users),
  };
  const nextCursor = str(r?.nextCursor, r?.next_cursor);
  setOptional(result, "nextCursor", nextCursor);
  const configured = bool(r?.configured);
  setOptional(result, "configured", configured);
  return result;
}

export function normalizeInboxDetailData(raw: unknown): InboxDetailData {
  const r = asRecord(raw);
  if (r === null) throw new ApiError(502, "invalid_response");
  const detailRecord = firstRecord(r.detail);
  const source = detailRecord ?? r;
  if (!isRecord(source.message)) throw new ApiError(502, "invalid_response");
  const detail: InboxDetail = {
    message: normalizeMessage(source.message),
    delivery: normalizeDelivery(source.delivery ?? r.delivery),
  };
  const groupRaw = firstRecord(r.group, r.groupInfo, r.group_info);
  const threadRaw = firstRecord(r.thread, r.threadSummary, r.thread_summary);
  const result: InboxDetailData = {
    detail,
    labels: normalizeLabelMap(r.labels ?? r.userLabels ?? r.users),
    group: groupRaw === null ? null : normalizeGroup(groupRaw),
    thread: threadRaw === null ? null : normalizeThreadSummary(threadRaw),
    ownWrap: normalizeWrap(r.ownWrap ?? r.own_wrap ?? r.wrap ?? firstRecord(r.crypto)?.ownWrap),
    coverageComplete:
      bool(
        r.coverageComplete,
        r.coverage_complete,
        r.wrapCoverageComplete,
        r.wrap_coverage_complete,
        firstRecord(r.crypto)?.coverageComplete,
      ) ?? true,
  };
  const catalog = normalizeCatalog(r);
  setOptional(result, "catalog", catalog);
  const canPost = bool(r.canPost, r.can_post);
  setOptional(result, "canPost", canPost);
  const configured = bool(r.configured);
  setOptional(result, "configured", configured);
  return result;
}

export function normalizeOutboxListData(raw: unknown): OutboxListData {
  const r = asRecord(raw);
  const itemsSource = Array.isArray(raw) ? raw : r === null ? [] : (r.items ?? r.outbox ?? []);
  const result: OutboxListData = {
    items: list(itemsSource).map((item) => {
      if (isRecord(item) && isRecord(item.message)) return normalizeMessage(item.message);
      return normalizeMessage(item);
    }),
  };
  const nextCursor = str(r?.nextCursor, r?.next_cursor);
  setOptional(result, "nextCursor", nextCursor);
  const configured = bool(r?.configured);
  setOptional(result, "configured", configured);
  return result;
}

export async function normalizeOutboxDetailData(raw: unknown): Promise<OutboxDetailData> {
  const r = asRecord(raw);
  if (r === null) throw new ApiError(502, "invalid_response");
  if (typeof r.groupDeleted !== "boolean") throw new ApiError(502, "invalid_response");
  const detailSource = firstRecord(r.detail) ?? r;
  const messageRaw = detailSource.message;
  if (messageRaw === undefined) throw new ApiError(502, "invalid_response");
  const message = normalizeMessage(messageRaw);
  const deliveries = list(detailSource.deliveries).map(normalizeDelivery);
  const groupRaw = firstRecord(detailSource.group, r.group);
  const threadRaw = firstRecord(detailSource.thread, r.thread);
  const fanout = normalizeOutboxFanout(detailSource.fanout ?? r.fanout);
  const detail: OutboxDetail = {
    message,
    deliveries,
    recipientLimit:
      firstNum(detailSource.recipientLimit, detailSource.recipient_limit, r.recipientLimit) ??
      deliveries.length,
    deliveriesHasMore:
      bool(detailSource.deliveriesHasMore, detailSource.deliveries_has_more, r.deliveriesHasMore) ??
      false,
  };
  if (groupRaw !== null) detail.group = normalizeGroupRef(groupRaw);
  if (threadRaw !== null) detail.thread = normalizeThreadSummary(threadRaw);
  if (fanout !== undefined) detail.fanout = fanout;
  const summary = normalizeDeliverySummary(
    detailSource.deliverySummary ?? detailSource.delivery_summary ?? r.deliverySummary,
  );
  if (summary !== undefined) detail.deliverySummary = summary;
  const nextDeliveriesCursor = str(
    detailSource.nextDeliveriesCursor,
    detailSource.next_deliveries_cursor,
    r.nextDeliveriesCursor,
  );
  setOptional(detail, "nextDeliveriesCursor", nextDeliveriesCursor);
  const result: OutboxDetailData = {
    detail,
    labels: normalizeLabelMap(r.labels ?? r.userLabels ?? r.users),
    ownWrap: normalizeWrap(r.ownWrap ?? r.own_wrap ?? r.wrap ?? firstRecord(r.crypto)?.ownWrap),
    groupDeleted: r.groupDeleted,
  };
  const catalog = normalizeCatalog(r);
  setOptional(result, "catalog", catalog);
  const configured = bool(r.configured);
  setOptional(result, "configured", configured);
  return result;
}

export function normalizeThreadDetailData(raw: unknown): ThreadDetailData {
  const r = asRecord(raw);
  if (r === null) throw new ApiError(502, "invalid_response");
  const threadSource = firstRecord(r.thread) ?? r;
  if (typeof threadSource.id !== "string") throw new ApiError(502, "invalid_response");
  const thread = normalizeThread(threadSource);
  const access = firstRecord(r.access, r.groupAccess, r.group_access);
  const groupRaw = firstRecord(r.group, access?.group, r.conversation);
  const group = groupRaw === null ? null : normalizeGroup(groupRaw);
  const membershipRole =
    toRole(
      r.membershipRole ??
        r.membership_role ??
        access?.membershipRole ??
        access?.membership_role ??
        group?.role,
    ) ??
    group?.role ??
    null;
  const rootRaw = r.rootItem ?? r.root_item ?? r.root ?? r.rootMessage ?? r.root_message;
  const rootItem =
    rootRaw === undefined || rootRaw === null ? null : normalizeMessageListItem(rootRaw);
  const result: ThreadDetailData = {
    thread,
    messages: list(r.messages ?? r.items ?? r.replies).map(normalizeMessageListItem),
    rootItem,
    participants: list(r.participants).map(normalizeParticipant),
    group,
    membershipRole,
    readScope: r.readScope === "all" || r.read_scope === "all" ? "all" : "member",
    ownWrap: normalizeWrap(r.ownWrap ?? r.own_wrap ?? r.wrap ?? firstRecord(r.crypto)?.ownWrap),
    coverageComplete:
      bool(
        r.coverageComplete,
        r.coverage_complete,
        r.wrapCoverageComplete,
        r.wrap_coverage_complete,
        firstRecord(r.crypto)?.coverageComplete,
      ) ?? true,
    labels: normalizeLabelMap(r.labels ?? r.userLabels ?? r.users),
  };
  const nextCursor = str(r.nextCursor, r.next_cursor);
  setOptional(result, "nextCursor", nextCursor);
  const modeRaw = str(r.mode, access?.mode);
  if (
    modeRaw === "owner" ||
    modeRaw === "member" ||
    modeRaw === "admin_read_only" ||
    modeRaw === "none"
  ) {
    result.mode = modeRaw;
  }
  const canPost = bool(r.canPost, r.can_post);
  setOptional(result, "canPost", canPost);
  const sourceApp = str(r.sourceApp, r.source_app);
  setOptional(result, "sourceApp", sourceApp);
  const catalog = normalizeCatalog(r);
  setOptional(result, "catalog", catalog);
  const configured = bool(r.configured);
  setOptional(result, "configured", configured);
  return result;
}

export function normalizeSettingsData(raw: unknown): MessageSettingsData {
  const r = asRecord(raw) ?? {};
  const preferencesView = firstRecord(r.preferencesView, r.preferences_view);
  const preferences = normalizePreferences(r.preferences ?? preferencesView?.preferences);
  const addressRaw = firstRecord(r.addressState, r.address_state, r.address);
  let address: AddressState | null = null;
  if (addressRaw !== null) {
    address = {
      address: str(addressRaw.address) ?? null,
      verified: bool(addressRaw.verified) ?? false,
    };
  } else if (typeof r.address === "string") {
    address = { address: r.address, verified: bool(r.verified) ?? false };
  } else if (r.address === null || r.addressState === null) {
    address = { address: null, verified: false };
  }
  const mutedRaw = firstRecord(r.muted, preferencesView?.muted);
  const candidatesRaw = firstRecord(r.candidates, preferencesView?.candidates);
  const cryptoRaw = firstRecord(r.crypto, r.cryptoReadiness, r.crypto_readiness);
  const identityRaw = cryptoRaw?.identity ?? r.identityView ?? r.identity ?? r.identity_view;
  const cryptoReady =
    bool(r.cryptoReady, r.crypto_ready, cryptoRaw?.ready, firstRecord(r.cryptoReadiness)?.ready) ??
    false;
  return {
    configured: bool(r.configured) ?? true,
    address,
    preferences,
    muted: {
      direct: normalizeMuted(mutedRaw?.direct, preferences, "direct"),
      group: normalizeMuted(mutedRaw?.group, preferences, "group"),
      thread: normalizeMuted(mutedRaw?.thread, preferences, "thread"),
    },
    candidates: {
      direct: normalizeCandidates(candidatesRaw?.direct),
      group: normalizeCandidates(candidatesRaw?.group),
      thread: normalizeCandidates(candidatesRaw?.thread),
    },
    cryptoReady,
    identity: normalizeIdentity(identityRaw),
  };
}

export function normalizeConfirmData(raw: unknown): ConfirmAddressData {
  const r = asRecord(raw) ?? {};
  return {
    configured: bool(r.configured) ?? true,
    validToken: bool(r.validToken, r.valid_token, r.valid) ?? true,
  };
}

export function normalizeWrapSetup(raw: unknown): WrapSetupContextData {
  const r = asRecord(raw) ?? {};
  const members = list(r.members).flatMap((item): WrapSetupMember[] => {
    const m = asRecord(item);
    if (m === null) return [];
    const subject = str(m.participantSubject, m.participant_subject, m.authSub, m.auth_sub);
    const publicIdentityJson = str(m.publicIdentityJson, m.public_identity_json);
    const fingerprint = str(m.fingerprint);
    if (subject === undefined || publicIdentityJson === undefined || fingerprint === undefined) {
      return [];
    }
    return [
      {
        participantSubject: subject,
        publicIdentityJson,
        fingerprint,
        hasWrap: bool(m.hasWrap, m.has_wrap) ?? false,
      },
    ];
  });
  const result: WrapSetupContextData = {
    ok: bool(r.ok) ?? !str(r.error),
    members,
  };
  const groupId = str(r.groupId, r.group_id);
  setOptional(result, "groupId", groupId);
  const groupCreatedAt = firstNum(r.groupCreatedAt, r.group_created_at);
  setOptional(result, "groupCreatedAt", groupCreatedAt);
  const rawMissing = r.missingSubjects ?? r.missing_subjects;
  const missing = Array.isArray(rawMissing)
    ? rawMissing.filter((item): item is string => typeof item === "string")
    : members.filter((member) => !member.hasWrap).map((member) => member.participantSubject);
  result.missingSubjects = missing;
  result.existingWrapCount =
    firstNum(r.existingWrapCount, r.existing_wrap_count) ??
    members.filter((member) => member.hasWrap).length;
  const error = str(r.error);
  setOptional(result, "error", error);
  return result;
}

/* -------------------------------------------------------------------------- */
/* Mutation normalizers                                                       */
/* -------------------------------------------------------------------------- */

function normalizeActionResult(data: unknown, defaultMessage?: string): ActionResult {
  const outer = asRecord(data) ?? {};
  const inner = firstRecord(outer.data, outer.result);
  const r = inner === null ? outer : { ...outer, ...inner };
  const failed = r.success === false || r.ok === false;
  const result: ActionResult = { success: !failed };
  const ok = bool(r.ok);
  setOptional(result, "ok", ok);
  const message = str(r.message) ?? (failed ? undefined : defaultMessage);
  setOptional(result, "message", message);
  const error = str(r.error);
  setOptional(result, "error", error);
  const redirectTo = str(r.redirectTo, r.redirect_to);
  setOptional(result, "redirectTo", redirectTo);
  const groupId = str(r.groupId, r.group_id, firstRecord(r.group)?.id);
  setOptional(result, "groupId", groupId);
  const threadId = str(r.threadId, r.thread_id, firstRecord(r.thread)?.id);
  setOptional(result, "threadId", threadId);
  const regenerateKey = bool(r.regenerateKey, r.regenerate_key);
  setOptional(result, "regenerateKey", regenerateKey);
  const inserted = firstNum(r.inserted);
  setOptional(result, "inserted", inserted);
  const created = firstNum(r.created);
  setOptional(result, "created", created);
  const unchanged = firstNum(r.unchanged);
  setOptional(result, "unchanged", unchanged);
  const name = str(r.name);
  setOptional(result, "name", name);
  const preferences = normalizePreferences(r.preferences);
  if (preferences !== null) result.preferences = preferences;
  const candidatesRaw = asRecord(r.candidates);
  if (candidatesRaw !== null) {
    result.candidates = {
      direct: normalizeCandidates(candidatesRaw.direct),
      group: normalizeCandidates(candidatesRaw.group),
      thread: normalizeCandidates(candidatesRaw.thread),
    };
  }
  const code = str(r.code);
  setOptional(result, "code", code);
  const state = str(r.state);
  setOptional(result, "state", state);
  return result;
}

/* -------------------------------------------------------------------------- */
/* Read endpoints                                                             */
/* -------------------------------------------------------------------------- */

function withQuery(path: string, params: Array<[string, string | undefined]>): string {
  const search = new URLSearchParams();
  for (const [key, value] of params) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  const query = search.toString();
  return query === "" ? path : `${path}?${query}`;
}

export async function fetchMessagesLayout(signal?: AbortSignal): Promise<MessagesLayoutData> {
  const data = await apiGet<unknown>("/api/messages/layout", signal);
  return normalizeLayoutData(data);
}

export async function fetchMessageGroups(
  params: { cursor?: string } = {},
  signal?: AbortSignal,
): Promise<GroupsListData> {
  const data = await apiGet<unknown>(
    withQuery("/api/messages/groups", [["cursor", params.cursor]]),
    signal,
  );
  return normalizeGroupsListData(data);
}

export async function fetchConversationDetail(
  groupId: string,
  params: { cursor?: string; members?: boolean } = {},
  signal?: AbortSignal,
): Promise<ConversationDetailData> {
  const data = await apiGet<unknown>(
    withQuery(`/api/messages/groups/${encodeURIComponent(groupId)}`, [
      ["cursor", params.cursor],
      ["members", params.members === false ? "0" : "1"],
    ]),
    signal,
  );
  return normalizeConversationDetailData(data);
}

export async function fetchNewMessageData(
  mode: "direct" | "group",
  signal?: AbortSignal,
): Promise<NewMessageData> {
  const data = await apiGet<unknown>(withQuery("/api/messages/new", [["type", mode]]), signal);
  return normalizeNewMessageData(data, mode);
}

export async function fetchInboxList(
  params: { state?: "active" | "archived"; cursor?: string } = {},
  signal?: AbortSignal,
): Promise<InboxListData> {
  const data = await apiGet<unknown>(
    withQuery("/api/messages/inbox", [
      ["state", params.state === "archived" ? "archived" : undefined],
      ["cursor", params.cursor],
    ]),
    signal,
  );
  return normalizeInboxListData(data);
}

export async function fetchInboxDetail(id: string, signal?: AbortSignal): Promise<InboxDetailData> {
  const data = await apiGet<unknown>(`/api/messages/inbox/${encodeURIComponent(id)}`, signal);
  return normalizeInboxDetailData(data);
}

export async function fetchOutboxList(
  params: { cursor?: string } = {},
  signal?: AbortSignal,
): Promise<OutboxListData> {
  const data = await apiGet<unknown>(
    withQuery("/api/messages/outbox", [["cursor", params.cursor]]),
    signal,
  );
  return normalizeOutboxListData(data);
}

export async function fetchOutboxDetail(
  id: string,
  params: { deliveriesCursor?: string } = {},
  signal?: AbortSignal,
): Promise<OutboxDetailData> {
  const data = await apiGet<unknown>(
    withQuery(`/api/messages/outbox/${encodeURIComponent(id)}`, [
      ["deliveriesCursor", params.deliveriesCursor],
    ]),
    signal,
  );
  return normalizeOutboxDetailData(data);
}

export async function fetchThreadDetail(
  id: string,
  params: { cursor?: string; box?: string; rootDelivery?: string } = {},
  signal?: AbortSignal,
): Promise<ThreadDetailData> {
  const data = await apiGet<unknown>(
    withQuery(`/api/messages/threads/${encodeURIComponent(id)}`, [
      ["cursor", params.cursor],
      ["box", params.box],
      ["rootDelivery", params.rootDelivery],
    ]),
    signal,
  );
  return normalizeThreadDetailData(data);
}

export async function fetchMessageSettings(signal?: AbortSignal): Promise<MessageSettingsData> {
  const data = await apiGet<unknown>("/api/messages/settings", signal);
  return normalizeSettingsData(data);
}

export async function fetchConfirmAddress(
  token: string,
  signal?: AbortSignal,
): Promise<ConfirmAddressData> {
  const data = await apiGet<unknown>(
    withQuery("/api/messages/settings/confirm", [["token", token]]),
    signal,
  );
  return normalizeConfirmData(data);
}

export async function fetchWrapSetup(
  groupId: string,
  signal?: AbortSignal,
): Promise<WrapSetupContextData> {
  const data = await apiGet<unknown>(
    `/api/messages/groups/${encodeURIComponent(groupId)}/wrap-setup`,
    signal,
  );
  return normalizeWrapSetup(data);
}

/* -------------------------------------------------------------------------- */
/* Mutation endpoints                                                         */
/* -------------------------------------------------------------------------- */

export interface CreateConversationPayload {
  label: string;
  displayName: string;
  contentProtection: MessageContentProtection;
  initialMembers?: string;
  memberLimit?: number;
  clientKey?: string;
}

export async function createConversation(
  payload: CreateConversationPayload,
): Promise<ActionResult> {
  const data = await apiPost<unknown>("/api/messages/groups", payload);
  return normalizeActionResult(data);
}

export interface SendMessagePayload {
  subject: string;
  body: string;
  contentProtection: MessageContentProtection;
  idempotencyKey: string;
  contentEnvelope?: string;
  label?: string;
  replyToMessageId?: string;
}

export async function sendConversationMessage(
  groupId: string,
  payload: SendMessagePayload,
): Promise<ActionResult> {
  const data = await apiPost<unknown>(
    `/api/messages/groups/${encodeURIComponent(groupId)}/messages`,
    payload,
  );
  return normalizeActionResult(data, "Message sent.");
}

export interface UpdateConversationPayload {
  displayName?: string;
  postPolicy?: string;
  memberLimit?: number;
}

export async function updateConversation(
  groupId: string,
  payload: UpdateConversationPayload,
): Promise<ActionResult> {
  const data = await apiPatch<unknown>(
    `/api/messages/groups/${encodeURIComponent(groupId)}`,
    payload,
  );
  return normalizeActionResult(data);
}

export async function deleteConversation(groupId: string): Promise<ActionResult> {
  const data = await apiDelete<unknown>(`/api/messages/groups/${encodeURIComponent(groupId)}`);
  return normalizeActionResult(data, "Conversation deleted.");
}

export async function addConversationMembers(
  groupId: string,
  usernames: string,
): Promise<ActionResult> {
  const data = await apiPost<unknown>(
    `/api/messages/groups/${encodeURIComponent(groupId)}/members`,
    { usernames },
  );
  return normalizeActionResult(data);
}

export async function removeConversationMembers(
  groupId: string,
  usernames: string,
): Promise<ActionResult> {
  const data = await apiDelete<unknown>(
    `/api/messages/groups/${encodeURIComponent(groupId)}/members`,
    { usernames },
  );
  return normalizeActionResult(data);
}

export async function setConversationMemberRole(
  groupId: string,
  sub: string,
  role: GroupRole,
): Promise<ActionResult> {
  const data = await apiPatch<unknown>(
    `/api/messages/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(sub)}`,
    { role },
  );
  return normalizeActionResult(data, "Member role updated.");
}

export async function submitInitialWraps(
  groupId: string,
  wraps: MessageWrapFields[],
): Promise<ActionResult> {
  const data = await apiPost<unknown>(`/api/messages/groups/${encodeURIComponent(groupId)}/wraps`, {
    wraps,
  });
  return normalizeActionResult(data);
}

export async function submitWrapRepairs(
  groupId: string,
  wraps: MessageWrapFields[],
): Promise<ActionResult> {
  const data = await apiPost<unknown>(
    `/api/messages/groups/${encodeURIComponent(groupId)}/wrap-repairs`,
    { wraps },
  );
  return normalizeActionResult(data);
}

export async function dismissModerationWarning(warningId: string): Promise<ActionResult> {
  const data = await apiPost<unknown>(
    `/api/messages/moderation/warnings/${encodeURIComponent(warningId)}/dismiss`,
    {},
  );
  return normalizeActionResult(data);
}

export async function setInboxState(id: string, state: DeliveryState): Promise<ActionResult> {
  const data = await apiPatch<unknown>(`/api/messages/inbox/${encodeURIComponent(id)}`, {
    state,
  });
  return normalizeActionResult(data);
}

export async function deleteInbox(id: string): Promise<ActionResult> {
  const data = await apiDelete<unknown>(`/api/messages/inbox/${encodeURIComponent(id)}`);
  return normalizeActionResult(data);
}

export interface SendDirectPayload {
  recipients: string;
  displayName?: string;
  contentProtection: MessageContentProtection;
  subject: string;
  body: string;
  idempotencyKey: string;
  clientKey?: string;
}

export async function sendDirectMessage(payload: SendDirectPayload): Promise<ActionResult> {
  const data = await apiPost<unknown>("/api/messages/direct", payload);
  return normalizeActionResult(data);
}

export async function retryFanout(messageId: string): Promise<ActionResult> {
  const data = await apiPost<unknown>(
    `/api/messages/outbox/${encodeURIComponent(messageId)}/retry`,
    {},
  );
  return normalizeActionResult(data);
}

export async function saveDisplayName(name: string): Promise<ActionResult> {
  const data = await apiPatch<unknown>("/api/messages/settings/profile", { name });
  const result = normalizeActionResult(data);
  if (result.name === undefined) result.name = name;
  return result;
}

export async function saveAddress(address: string): Promise<ActionResult> {
  const data = await apiPut<unknown>("/api/messages/settings/address", { address });
  return normalizeActionResult(data);
}

export async function removeAddress(): Promise<ActionResult> {
  const data = await apiDelete<unknown>("/api/messages/settings/address");
  return normalizeActionResult(data);
}

export async function confirmAddress(token: string): Promise<ActionResult> {
  const data = await apiPost<unknown>("/api/messages/settings/address/confirm", { token });
  return normalizeActionResult(data, "Email address verified.");
}

export async function savePreferences(preferences: {
  direct: boolean;
  group: boolean;
  thread: boolean;
}): Promise<ActionResult> {
  const data = await apiPut<unknown>("/api/messages/settings/preferences", {
    preferencesPresent: "1",
    direct: preferences.direct,
    group: preferences.group,
    thread: preferences.thread,
  });
  return normalizeActionResult(data, "Notification preferences saved.");
}

export async function addMute(
  category: MuteCategory,
  candidateIndex: number,
): Promise<ActionResult> {
  const data = await apiPost<unknown>("/api/messages/settings/mutes", {
    category,
    candidateIndex,
  });
  return normalizeActionResult(data, "Sender muted for this category.");
}

export async function removeMute(
  authSub: string,
  category: MuteCategory,
  muteIndex: number,
): Promise<ActionResult> {
  const data = await apiDelete<unknown>(
    `/api/messages/settings/mutes/${encodeURIComponent(authSub)}`,
    { category, muteIndex },
  );
  return normalizeActionResult(data, "Sender unmuted for this category.");
}

export interface CryptoIdentityPayload {
  publicIdentityJson: string;
  fingerprint: string;
  kdfIterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
}

export async function registerCryptoIdentity(
  payload: CryptoIdentityPayload,
): Promise<ActionResult> {
  const data = await apiPost<unknown>("/api/messages/crypto/identity", payload);
  return normalizeActionResult(data, "Encryption identity and backup saved.");
}

export interface UpdateCryptoBackupPayload extends CryptoIdentityPayload {
  expectedBackupVersion: number;
}

export async function updateCryptoBackup(
  payload: UpdateCryptoBackupPayload,
): Promise<ActionResult> {
  const data = await apiPut<unknown>("/api/messages/crypto/backup", payload);
  return normalizeActionResult(data, "Encrypted backup updated.");
}

export interface ResetCryptoIdentityPayload extends CryptoIdentityPayload {
  confirmReset: string;
  expectedFingerprint: string;
  expectedBackupVersion: number;
}

export async function resetCryptoIdentity(
  payload: ResetCryptoIdentityPayload,
): Promise<ActionResult> {
  const data = await apiPost<unknown>("/api/messages/crypto/identity/reset", payload);
  return normalizeActionResult(data);
}

export interface CreateThreadPayload {
  rootMessageId: string;
  surface: "conversation" | "inbox" | "outbox";
  reference: string;
  label?: string;
  replyToMessageId?: string;
  subject: string;
  body: string;
  contentProtection: MessageContentProtection;
  idempotencyKey: string;
  contentEnvelope?: string;
}

export async function createThread(payload: CreateThreadPayload): Promise<ActionResult> {
  const data = await apiPost<unknown>("/api/messages/threads", payload);
  return normalizeActionResult(data);
}

export interface SendThreadReplyPayload {
  replyToMessageId?: string;
  subject: string;
  body: string;
  contentProtection: MessageContentProtection;
  idempotencyKey: string;
  contentEnvelope?: string;
}

export async function sendThreadReply(
  threadId: string,
  payload: SendThreadReplyPayload,
): Promise<ActionResult> {
  const data = await apiPost<unknown>(
    `/api/messages/threads/${encodeURIComponent(threadId)}/replies`,
    payload,
  );
  return normalizeActionResult(data, "Reply sent.");
}
