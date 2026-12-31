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

function invalid(): never {
  throw new ApiError(502, "invalid_response");
}

function isFiniteInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return isFiniteInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return isFiniteInteger(value) && value > 0;
}

function isTimestamp(value: unknown): value is number {
  return isNonNegativeInteger(value);
}

function requireString(value: unknown): string {
  if (typeof value !== "string") invalid();
  return value;
}

function optionalString(r: Record<string, unknown>, key: string): string | undefined {
  if (!(key in r)) return undefined;
  const value = r[key];
  if (typeof value !== "string") invalid();
  return value;
}

function optionalTimestamp(r: Record<string, unknown>, key: string): number | undefined {
  if (!(key in r)) return undefined;
  const value = r[key];
  if (!isTimestamp(value)) invalid();
  return value;
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalid();
  return value;
}

function requireBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") invalid();
  return value;
}

function requireNonNegativeInteger(value: unknown): number {
  if (!isNonNegativeInteger(value)) invalid();
  return value;
}

function requirePositiveInteger(value: unknown): number {
  if (!isPositiveInteger(value)) invalid();
  return value;
}

function parseProtection(value: unknown): MessageContentProtection {
  if (!isMessageContentProtection(value)) invalid();
  return value;
}

function parsePostPolicy(value: unknown): PostPolicy {
  if (value !== "members" && value !== "owners") invalid();
  return value;
}

function parseMemberVisibility(value: unknown): MemberVisibility {
  if (value !== "members" && value !== "owners") invalid();
  return value;
}

function parseGroupRole(value: unknown): GroupRole {
  if (value !== "owner" && value !== "member") invalid();
  return value;
}

function parseNullableGroupRole(value: unknown): GroupRole | null {
  if (value === null) return null;
  return parseGroupRole(value);
}

function parseDeliveryState(value: unknown): DeliveryState {
  if (value !== "unread" && value !== "read" && value !== "archived") invalid();
  return value;
}

function parseFanoutState(value: unknown): FanoutState {
  if (value !== "pending" && value !== "sending" && value !== "complete" && value !== "failed") {
    invalid();
  }
  return value;
}

function parseAudienceKind(value: unknown): AudienceKind {
  if (value !== "group" && value !== "explicit") invalid();
  return value;
}

function parseDecodedPayload(value: unknown): MessageStructuredPayload {
  const r = requireRecord(value);
  const payload: MessageStructuredPayload = {
    kind: requireString(r.kind),
    subject: requireString(r.subject),
    body: requireString(r.body),
  };
  if ("data" in r) {
    if (!isRecord(r.data)) invalid();
    payload.data = r.data;
  }
  const actionUrl = optionalString(r, "actionUrl");
  if (actionUrl !== undefined) payload.actionUrl = actionUrl;
  const sourceRef = optionalString(r, "sourceRef");
  if (sourceRef !== undefined) payload.sourceRef = sourceRef;
  return payload;
}

export function normalizeMessage(raw: unknown): Message {
  const r = requireRecord(raw);
  if (r.senderKind !== "user" && r.senderKind !== "service") invalid();
  const message: Message = {
    id: requireString(r.id),
    sourceApp: requireString(r.sourceApp),
    senderPrincipal: requireString(r.senderPrincipal),
    senderKind: r.senderKind,
    contentProtection: parseProtection(r.contentProtection),
    idempotencyKey: requireString(r.idempotencyKey),
    createdAt: isTimestamp(r.createdAt) ? r.createdAt : invalid(),
  };
  const senderAuthSub = optionalString(r, "senderAuthSub");
  if (senderAuthSub !== undefined) message.senderAuthSub = senderAuthSub;
  const contentEnvelope = optionalString(r, "contentEnvelope");
  if (contentEnvelope !== undefined) message.contentEnvelope = contentEnvelope;
  const notificationPath = optionalString(r, "notificationPath");
  if (notificationPath !== undefined) message.notificationPath = notificationPath;
  const groupId = optionalString(r, "groupId");
  if (groupId !== undefined) message.groupId = groupId;
  const threadId = optionalString(r, "threadId");
  if (threadId !== undefined) message.threadId = threadId;
  const replyToMessageId = optionalString(r, "replyToMessageId");
  if (replyToMessageId !== undefined) message.replyToMessageId = replyToMessageId;
  if ("decoded" in r) message.decoded = parseDecodedPayload(r.decoded);
  return message;
}

function parseDelivery(raw: unknown): Delivery {
  const r = requireRecord(raw);
  const delivery: Delivery = {
    id: requireString(r.id),
    messageId: requireString(r.messageId),
    recipientAuthSub: requireString(r.recipientAuthSub),
    state: parseDeliveryState(r.state),
    createdAt: isTimestamp(r.createdAt) ? r.createdAt : invalid(),
    updatedAt: isTimestamp(r.updatedAt) ? r.updatedAt : invalid(),
  };
  const readAt = optionalTimestamp(r, "readAt");
  if (readAt !== undefined) delivery.readAt = readAt;
  const archivedAt = optionalTimestamp(r, "archivedAt");
  if (archivedAt !== undefined) delivery.archivedAt = archivedAt;
  const deletedAt = optionalTimestamp(r, "deletedAt");
  if (deletedAt !== undefined) delivery.deletedAt = deletedAt;
  return delivery;
}

function parseDeliveryProjection(raw: unknown): DeliveryProjection {
  const r = requireRecord(raw);
  const projection: DeliveryProjection = {
    id: requireString(r.id),
    state: parseDeliveryState(r.state),
    createdAt: isTimestamp(r.createdAt) ? r.createdAt : invalid(),
    updatedAt: isTimestamp(r.updatedAt) ? r.updatedAt : invalid(),
  };
  const readAt = optionalTimestamp(r, "readAt");
  if (readAt !== undefined) projection.readAt = readAt;
  const archivedAt = optionalTimestamp(r, "archivedAt");
  if (archivedAt !== undefined) projection.archivedAt = archivedAt;
  return projection;
}

function parseThreadSummary(raw: unknown): ThreadSummary {
  const r = requireRecord(raw);
  const summary: ThreadSummary = { id: requireString(r.id) };
  const label = optionalString(r, "label");
  if (label !== undefined) summary.label = label;
  const rootMessageId = optionalString(r, "rootMessageId");
  if (rootMessageId !== undefined) summary.rootMessageId = rootMessageId;
  if ("contentProtection" in r) summary.contentProtection = parseProtection(r.contentProtection);
  if ("replyCount" in r) summary.replyCount = requireNonNegativeInteger(r.replyCount);
  return summary;
}

function parseThread(raw: unknown): Thread {
  const r = requireRecord(raw);
  const thread: Thread = {
    id: requireString(r.id),
    rootMessageId: requireString(r.rootMessageId),
    createdAt: isTimestamp(r.createdAt) ? r.createdAt : invalid(),
    updatedAt: isTimestamp(r.updatedAt) ? r.updatedAt : invalid(),
  };
  const groupId = optionalString(r, "groupId");
  if (groupId !== undefined) thread.groupId = groupId;
  const label = optionalString(r, "label");
  if (label !== undefined) thread.label = label;
  if ("contentProtection" in r) thread.contentProtection = parseProtection(r.contentProtection);
  return thread;
}

export function normalizeMessageListItem(raw: unknown): MessageListItem {
  const r = requireRecord(raw);
  const item: MessageListItem = { message: normalizeMessage(r.message) };
  if ("delivery" in r) item.delivery = parseDeliveryProjection(r.delivery);
  if ("thread" in r) item.thread = parseThreadSummary(r.thread);
  return item;
}

function parseInboxItem(raw: unknown): InboxItemResponse {
  const r = requireRecord(raw);
  return { message: normalizeMessage(r.message), delivery: parseDelivery(r.delivery) };
}

function parseGroup(raw: unknown): MessageGroup {
  const r = requireRecord(raw);
  const group: MessageGroup = {
    id: requireString(r.id),
    label: requireString(r.label),
    displayName: requireString(r.displayName),
    contentProtection: parseProtection(r.contentProtection),
    postPolicy: parsePostPolicy(r.postPolicy),
    memberVisibility: parseMemberVisibility(r.memberVisibility),
    memberLimit: requirePositiveInteger(r.memberLimit),
    membershipVersion: requireNonNegativeInteger(r.membershipVersion),
    role: parseNullableGroupRole(r.role),
    createdAt: isTimestamp(r.createdAt) ? r.createdAt : invalid(),
    updatedAt: isTimestamp(r.updatedAt) ? r.updatedAt : invalid(),
  };
  if ("memberCount" in r) group.memberCount = requirePositiveInteger(r.memberCount);
  if ("deletedAt" in r) {
    if (!isTimestamp(r.deletedAt)) invalid();
    group.deletedAt = r.deletedAt;
  }
  return group;
}

function parseGroupRef(raw: unknown): GroupRef {
  const r = requireRecord(raw);
  return {
    id: requireString(r.id),
    label: requireString(r.label),
    displayName: requireString(r.displayName),
    contentProtection: parseProtection(r.contentProtection),
    postPolicy: parsePostPolicy(r.postPolicy),
    memberVisibility: parseMemberVisibility(r.memberVisibility),
  };
}

function parseGroupMember(raw: unknown): GroupMember {
  const r = requireRecord(raw);
  return {
    authSub: requireString(r.authSub),
    role: parseGroupRole(r.role),
    addedAt: isTimestamp(r.addedAt) ? r.addedAt : invalid(),
  };
}

function parseParticipant(raw: unknown): ThreadParticipant {
  const r = requireRecord(raw);
  return {
    authSub: requireString(r.authSub),
    addedAt: isTimestamp(r.addedAt) ? r.addedAt : invalid(),
  };
}

function parseLabelEntry(value: unknown): UserLabelEntry {
  const r = requireRecord(value);
  const entry: UserLabelEntry = {
    label: requireString(r.label),
    admin: requireBoolean(r.admin),
    canReply: requireBoolean(r.canReply),
  };
  const username = optionalString(r, "username");
  if (username !== undefined) entry.username = username;
  return entry;
}

export function normalizeLabelMap(raw: unknown): UserLabelMap {
  const r = requireRecord(raw);
  const labels: UserLabelMap = {};
  for (const [sub, value] of Object.entries(r)) {
    labels[sub] = parseLabelEntry(value);
  }
  return labels;
}

function parseGroupLabelConfig(raw: unknown): MessageGroupLabelConfig {
  const r = requireRecord(raw);
  if (r.createPolicy !== "admin" && r.createPolicy !== "users") invalid();
  const config: MessageGroupLabelConfig = {
    label: requireString(r.label),
    displayName: requireString(r.displayName),
    postPolicy: parsePostPolicy(r.postPolicy),
    memberVisibility: parseMemberVisibility(r.memberVisibility),
    createPolicy: r.createPolicy,
  };
  if ("memberLimit" in r) config.memberLimit = requirePositiveInteger(r.memberLimit);
  return config;
}

function parseThreadLabelConfig(raw: unknown): MessageThreadLabelConfig {
  const r = requireRecord(raw);
  return { label: requireString(r.label), displayName: requireString(r.displayName) };
}

function parseCatalog(raw: unknown): MessageLabelCatalog {
  const r = requireRecord(raw);
  if (!Array.isArray(r.groups) || !Array.isArray(r.threads)) invalid();
  return {
    groups: r.groups.map(parseGroupLabelConfig),
    threads: r.threads.map(parseThreadLabelConfig),
  };
}

function parseOptionalCatalog(r: Record<string, unknown>): MessageLabelCatalog | undefined {
  if (!("catalog" in r)) return undefined;
  return parseCatalog(r.catalog);
}

function parseWrap(raw: unknown): MessageWrapFields | null {
  if (raw === null) return null;
  const r = requireRecord(raw);
  return {
    groupId: requireString(r.groupId),
    recipientAuthSub: requireString(r.recipientAuthSub),
    suite: requireString(r.suite),
    recipientFingerprint: requireString(r.recipientFingerprint),
    ephemeralPublicKey: requireString(r.ephemeralPublicKey),
    nonce: requireString(r.nonce),
    wrappedKey: requireString(r.wrappedKey),
    createdByAuthSub: requireString(r.createdByAuthSub),
  };
}

function parseActiveBan(raw: unknown): ModerationActiveBan | null {
  if (raw === null) return null;
  const r = requireRecord(raw);
  const ban: ModerationActiveBan = {
    bannedUntil: isTimestamp(r.bannedUntil) ? r.bannedUntil : invalid(),
  };
  const reason = optionalString(r, "reason");
  if (reason !== undefined) ban.reason = reason;
  return ban;
}

function parseModerationStatus(raw: unknown): ModerationStatus | null {
  if (raw === null) return null;
  const r = requireRecord(raw);
  if (!Array.isArray(r.warnings)) invalid();
  const warnings: ModerationUserWarning[] = r.warnings.map((item) => {
    const w = requireRecord(item);
    return {
      id: requireString(w.id),
      reason: requireString(w.reason),
      createdAt: isTimestamp(w.createdAt) ? w.createdAt : invalid(),
    };
  });
  return { activeBan: parseActiveBan(r.activeBan), warnings };
}

function parseOutboxFanout(raw: unknown): OutboxFanout {
  const r = requireRecord(raw);
  const fanout: OutboxFanout = {
    state: parseFanoutState(r.state),
    audienceKind: parseAudienceKind(r.audienceKind),
    recipientLimit: requireNonNegativeInteger(r.recipientLimit),
    targetCount: requireNonNegativeInteger(r.targetCount),
    deliveredCount: requireNonNegativeInteger(r.deliveredCount),
    attempts: requireNonNegativeInteger(r.attempts),
  };
  const groupId = optionalString(r, "groupId");
  if (groupId !== undefined) fanout.groupId = groupId;
  if ("membershipVersion" in r)
    fanout.membershipVersion = requireNonNegativeInteger(r.membershipVersion);
  const lastError = optionalString(r, "lastError");
  if (lastError !== undefined) fanout.lastError = lastError;
  const failedAt = optionalTimestamp(r, "failedAt");
  if (failedAt !== undefined) fanout.failedAt = failedAt;
  return fanout;
}

function parseDeliverySummary(raw: unknown): DeliverySummary {
  const r = requireRecord(raw);
  return {
    total: requireNonNegativeInteger(r.total),
    unread: requireNonNegativeInteger(r.unread),
    read: requireNonNegativeInteger(r.read),
    archived: requireNonNegativeInteger(r.archived),
    deleted: requireNonNegativeInteger(r.deleted),
  };
}

function parseNotificationPreferences(raw: unknown): NotificationPreferences | null {
  if (raw === null) return null;
  const r = requireRecord(raw);
  const stringArray = (value: unknown): string[] => {
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) invalid();
    return [...value];
  };
  return {
    direct: requireBoolean(r.direct),
    group: requireBoolean(r.group),
    thread: requireBoolean(r.thread),
    mutedDirect: stringArray(r.mutedDirect),
    mutedGroup: stringArray(r.mutedGroup),
    mutedThread: stringArray(r.mutedThread),
  };
}

function parseMuteCandidate(raw: unknown): MuteCandidateView {
  const r = requireRecord(raw);
  const candidate: MuteCandidateView = {
    index: requireNonNegativeInteger(r.index),
    label: requireString(r.label),
  };
  const username = optionalString(r, "username");
  if (username !== undefined) candidate.username = username;
  return candidate;
}

function parseMuteCandidates(raw: unknown): Record<MuteCategory, MuteCandidateView[]> {
  const r = requireRecord(raw);
  const parseList = (value: unknown): MuteCandidateView[] => {
    if (!Array.isArray(value)) invalid();
    return value.map(parseMuteCandidate);
  };
  return {
    direct: parseList(r.direct),
    group: parseList(r.group),
    thread: parseList(r.thread),
  };
}

function parseMutedValue(raw: unknown): MutedSenderView {
  const r = requireRecord(raw);
  const view: MutedSenderView = {
    index: requireNonNegativeInteger(r.index),
    authSub: requireString(r.authSub),
    label: requireString(r.label),
  };
  const username = optionalString(r, "username");
  if (username !== undefined) view.username = username;
  return view;
}

function parseMuted(raw: unknown): Record<MuteCategory, MutedSenderView[]> {
  const r = requireRecord(raw);
  const parseList = (value: unknown): MutedSenderView[] => {
    if (!Array.isArray(value)) invalid();
    return value.map(parseMutedValue);
  };
  return {
    direct: parseList(r.direct),
    group: parseList(r.group),
    thread: parseList(r.thread),
  };
}

function parseAddressState(raw: unknown): AddressState | null {
  if (raw === null) return null;
  const r = requireRecord(raw);
  if (!("address" in r) || !(r.address === null || typeof r.address === "string")) invalid();
  return { address: r.address, verified: requireBoolean(r.verified) };
}

function sameAddress(left: AddressState | null, right: AddressState | null): boolean {
  return left?.address === right?.address && left?.verified === right?.verified;
}

function parseCryptoBackup(raw: unknown): CryptoBackupView | null {
  if (raw === null) return null;
  const r = requireRecord(raw);
  return {
    identityFingerprint: requireString(r.identityFingerprint),
    suite: requireString(r.suite),
    kdf: requireString(r.kdf),
    kdfIterations: requirePositiveInteger(r.kdfIterations),
    salt: requireString(r.salt),
    nonce: requireString(r.nonce),
    ciphertext: requireString(r.ciphertext),
    version: requirePositiveInteger(r.version),
  };
}

function parseCryptoIdentity(raw: unknown): CryptoIdentityView | null {
  if (raw === null) return null;
  const r = requireRecord(raw);
  return {
    fingerprint: requireString(r.fingerprint),
    publicIdentityJson: requireString(r.publicIdentityJson),
    backup: parseCryptoBackup(r.backup),
  };
}

function sameIdentity(left: CryptoIdentityView | null, right: CryptoIdentityView | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/* -------------------------------------------------------------------------- */
/* Read normalizers                                                           */
/* -------------------------------------------------------------------------- */

export function normalizeLayoutData(raw: unknown): MessagesLayoutData {
  const r = requireRecord(raw);
  return {
    configured: requireBoolean(r.configured),
    moderationStatus: parseModerationStatus(r.moderationStatus),
  };
}

export function normalizeGroupsListData(raw: unknown): GroupsListData {
  const r = requireRecord(raw);
  if (!Array.isArray(r.groups)) invalid();
  const configured = requireBoolean(r.configured);
  const result: GroupsListData = {
    configured,
    groups: r.groups.map(parseGroup),
    labels: normalizeLabelMap(r.labels),
  };
  const nextCursor = optionalString(r, "nextCursor");
  if (nextCursor !== undefined) result.nextCursor = nextCursor;
  const catalog = parseOptionalCatalog(r);
  if (configured) {
    if (catalog === undefined) invalid();
    result.catalog = catalog;
  } else if (catalog !== undefined) {
    invalid();
  }
  return result;
}

export function normalizeConversationDetailData(raw: unknown): ConversationDetailData {
  const r = requireRecord(raw);
  if (requireBoolean(r.configured) !== true) invalid();
  const mode = r.mode;
  if (mode !== "owner" && mode !== "member" && mode !== "admin_read_only" && mode !== "none") {
    invalid();
  }
  if (r.readScope !== "member" && r.readScope !== "all") invalid();
  const membershipRole = parseNullableGroupRole(r.membershipRole);
  if (parseNullableGroupRole(r.role) !== membershipRole) invalid();
  if (!Array.isArray(r.messages) || !Array.isArray(r.members)) invalid();
  const result: ConversationDetailData = {
    configured: true,
    sourceApp: requireString(r.sourceApp),
    group: parseGroup(r.group),
    mode,
    membershipRole,
    readScope: r.readScope,
    messages: r.messages.map(normalizeMessageListItem),
    members: r.members.map(parseGroupMember),
    catalog: parseCatalog(r.catalog),
    labels: normalizeLabelMap(r.labels),
    ownWrap: parseWrap(r.ownWrap),
    coverageComplete: requireBoolean(r.coverageComplete),
  };
  const nextCursor = optionalString(r, "nextCursor");
  if (nextCursor !== undefined) result.nextCursor = nextCursor;
  return result;
}

export function normalizeNewMessageData(
  raw: unknown,
  requestedMode: "direct" | "group",
): NewMessageData {
  const r = requireRecord(raw);
  if (r.mode !== "direct" && r.mode !== "group") invalid();
  if (r.mode !== requestedMode) invalid();
  const configured = requireBoolean(r.configured);
  const catalog = r.catalog === null ? null : parseCatalog(r.catalog);
  const groupMemberCap =
    r.groupMemberCap === null ? null : requirePositiveInteger(r.groupMemberCap);
  return {
    configured,
    mode: r.mode,
    viewerReady: requireBoolean(r.viewerReady),
    catalog,
    groupMemberCap,
  };
}

export function normalizeInboxListData(raw: unknown): InboxListData {
  const r = requireRecord(raw);
  if (!Array.isArray(r.items)) invalid();
  const result: InboxListData = {
    configured: requireBoolean(r.configured),
    items: r.items.map(parseInboxItem),
    labels: normalizeLabelMap(r.labels),
  };
  const nextCursor = optionalString(r, "nextCursor");
  if (nextCursor !== undefined) result.nextCursor = nextCursor;
  return result;
}

export function normalizeInboxDetailData(raw: unknown): InboxDetailData {
  const r = requireRecord(raw);
  if (requireBoolean(r.configured) !== true) invalid();
  const detailRecord = requireRecord(r.detail);
  const detail: InboxDetail = {
    message: normalizeMessage(detailRecord.message),
    delivery: parseDelivery(detailRecord.delivery),
  };
  const result: InboxDetailData = {
    configured: true,
    detail,
    labels: normalizeLabelMap(r.labels),
    group: r.group === null ? null : parseGroup(r.group),
    thread: r.thread === null ? null : parseThreadSummary(r.thread),
    catalog: parseCatalog(r.catalog),
    ownWrap: parseWrap(r.ownWrap),
    coverageComplete: requireBoolean(r.coverageComplete),
    canPost: requireBoolean(r.canPost),
  };
  return result;
}

export function normalizeOutboxListData(raw: unknown): OutboxListData {
  const r = requireRecord(raw);
  if (!Array.isArray(r.items)) invalid();
  const result: OutboxListData = {
    configured: requireBoolean(r.configured),
    items: r.items.map(normalizeMessage),
  };
  const nextCursor = optionalString(r, "nextCursor");
  if (nextCursor !== undefined) result.nextCursor = nextCursor;
  return result;
}

export async function normalizeOutboxDetailData(raw: unknown): Promise<OutboxDetailData> {
  const r = requireRecord(raw);
  if (requireBoolean(r.configured) !== true) invalid();
  const groupDeleted = requireBoolean(r.groupDeleted);
  const detailSource = requireRecord(r.detail);
  if (!Array.isArray(detailSource.deliveries)) invalid();
  const detail: OutboxDetail = {
    message: normalizeMessage(detailSource.message),
    deliveries: detailSource.deliveries.map(parseDelivery),
    recipientLimit: requireNonNegativeInteger(detailSource.recipientLimit),
    deliveriesHasMore: requireBoolean(detailSource.deliveriesHasMore),
  };
  if ("group" in detailSource) detail.group = parseGroupRef(detailSource.group);
  if ("thread" in detailSource) detail.thread = parseThreadSummary(detailSource.thread);
  if ("fanout" in detailSource) detail.fanout = parseOutboxFanout(detailSource.fanout);
  if ("deliverySummary" in detailSource) {
    detail.deliverySummary = parseDeliverySummary(detailSource.deliverySummary);
  }
  const nextDeliveriesCursor = optionalString(detailSource, "nextDeliveriesCursor");
  if (nextDeliveriesCursor !== undefined) detail.nextDeliveriesCursor = nextDeliveriesCursor;
  return {
    configured: true,
    detail,
    labels: normalizeLabelMap(r.labels),
    catalog: parseCatalog(r.catalog),
    ownWrap: parseWrap(r.ownWrap),
    groupDeleted,
  };
}

export function normalizeThreadDetailData(raw: unknown): ThreadDetailData {
  const r = requireRecord(raw);
  if (requireBoolean(r.configured) !== true) invalid();
  if (!Array.isArray(r.messages) || !Array.isArray(r.participants)) invalid();
  if (r.readScope !== "member" && r.readScope !== "all") invalid();
  const result: ThreadDetailData = {
    configured: true,
    thread: parseThread(r.thread),
    messages: r.messages.map(normalizeMessageListItem),
    rootItem: r.rootItem === null ? null : normalizeMessageListItem(r.rootItem),
    participants: r.participants.map(parseParticipant),
    group: r.group === null ? null : parseGroup(r.group),
    membershipRole: parseNullableGroupRole(r.membershipRole),
    readScope: r.readScope,
    ownWrap: parseWrap(r.ownWrap),
    coverageComplete: requireBoolean(r.coverageComplete),
    canPost: requireBoolean(r.canPost),
    sourceApp: requireString(r.sourceApp),
    labels: normalizeLabelMap(r.labels),
    catalog: parseCatalog(r.catalog),
  };
  const nextCursor = optionalString(r, "nextCursor");
  if (nextCursor !== undefined) result.nextCursor = nextCursor;
  if ("mode" in r) {
    const mode = r.mode;
    if (mode !== "owner" && mode !== "member" && mode !== "admin_read_only" && mode !== "none") {
      invalid();
    }
    result.mode = mode;
  }
  return result;
}

export function normalizeSettingsData(raw: unknown): MessageSettingsData {
  const r = requireRecord(raw);
  const configured = requireBoolean(r.configured);
  const address = parseAddressState(r.address);
  if (configured || "addressState" in r) {
    const addressState = parseAddressState(r.addressState);
    if (!sameAddress(address, addressState)) invalid();
  }
  const preferences = parseNotificationPreferences(r.preferences);
  const cryptoReady = requireBoolean(r.cryptoReady);
  const identity = parseCryptoIdentity(r.identity);
  if (configured || "crypto" in r) {
    const crypto = requireRecord(r.crypto);
    if (requireBoolean(crypto.ready) !== cryptoReady) invalid();
    if (!sameIdentity(parseCryptoIdentity(crypto.identity), identity)) invalid();
  }
  return {
    configured,
    address,
    preferences,
    muted: parseMuted(r.muted),
    candidates: parseMuteCandidates(r.candidates),
    cryptoReady,
    identity,
  };
}

export function normalizeConfirmData(raw: unknown): ConfirmAddressData {
  const r = requireRecord(raw);
  return {
    configured: requireBoolean(r.configured),
    validToken: requireBoolean(r.validToken),
  };
}

export function normalizeWrapSetup(raw: unknown): WrapSetupContextData {
  const r = requireRecord(raw);
  const ok = requireBoolean(r.ok);
  if (!ok) {
    return { ok: false, error: requireString(r.error) };
  }
  if (!Array.isArray(r.members) || !Array.isArray(r.missingSubjects)) invalid();
  if (!r.missingSubjects.every((item) => typeof item === "string")) invalid();
  const members: WrapSetupMember[] = r.members.map((item) => {
    const m = requireRecord(item);
    return {
      participantSubject: requireString(m.participantSubject),
      publicIdentityJson: requireString(m.publicIdentityJson),
      fingerprint: requireString(m.fingerprint),
      hasWrap: requireBoolean(m.hasWrap),
    };
  });
  return {
    ok: true,
    groupId: requireString(r.groupId),
    groupCreatedAt: isTimestamp(r.groupCreatedAt) ? r.groupCreatedAt : invalid(),
    members,
    missingSubjects: [...(r.missingSubjects as string[])],
    existingWrapCount: requireNonNegativeInteger(r.existingWrapCount),
  };
}

/* -------------------------------------------------------------------------- */
/* Mutation normalizers                                                       */
/* -------------------------------------------------------------------------- */

function normalizeActionResult(data: unknown, _defaultMessage?: string): ActionResult {
  const r = requireRecord(data);
  const success = requireBoolean(r.success);
  if (!success) {
    if (!("error" in r)) invalid();
    const error = requireString(r.error);
    if (error === "") invalid();
    const result: ActionResult = { success: false, error };
    const ok = parseOptionalBoolean(r, "ok");
    if (ok !== undefined) result.ok = ok;
    const message = optionalString(r, "message");
    if (message !== undefined) result.message = message;
    const redirectTo = optionalString(r, "redirectTo");
    if (redirectTo !== undefined) result.redirectTo = redirectTo;
    const groupId = optionalString(r, "groupId");
    if (groupId !== undefined) result.groupId = groupId;
    if ("threadId" in r) {
      if (r.threadId !== null && typeof r.threadId !== "string") invalid();
      if (typeof r.threadId === "string") result.threadId = r.threadId;
    }
    const regenerateKey = parseOptionalBoolean(r, "regenerateKey");
    if (regenerateKey !== undefined) result.regenerateKey = regenerateKey;
    const code = optionalString(r, "code");
    if (code !== undefined) result.code = code;
    return result;
  }
  if ("error" in r) invalid();
  const result: ActionResult = { success: true };
  const ok = parseOptionalBoolean(r, "ok");
  if (ok !== undefined) result.ok = ok;
  const message = optionalString(r, "message");
  if (message !== undefined) result.message = message;
  const redirectTo = optionalString(r, "redirectTo");
  if (redirectTo !== undefined) result.redirectTo = redirectTo;
  const groupId = optionalString(r, "groupId");
  if (groupId !== undefined) result.groupId = groupId;
  const threadId = optionalString(r, "threadId");
  if (threadId !== undefined) result.threadId = threadId;
  const regenerateKey = parseOptionalBoolean(r, "regenerateKey");
  if (regenerateKey !== undefined) result.regenerateKey = regenerateKey;
  const inserted = parseOptionalNonNegativeInteger(r, "inserted");
  if (inserted !== undefined) result.inserted = inserted;
  const created = parseOptionalNonNegativeInteger(r, "created");
  if (created !== undefined) result.created = created;
  const unchanged = parseOptionalNonNegativeInteger(r, "unchanged");
  if (unchanged !== undefined) result.unchanged = unchanged;
  let name: string | undefined;
  if ("data" in r) {
    const nested = requireRecord(r.data);
    name = requireString(nested.name);
  }
  const topName = optionalString(r, "name");
  if (name !== undefined && topName !== undefined && name !== topName) invalid();
  const resolvedName = topName ?? name;
  if (resolvedName !== undefined) result.name = resolvedName;
  if ("preferences" in r) {
    const preferences = parseNotificationPreferences(r.preferences);
    if (preferences === null) invalid();
    result.preferences = preferences;
  }
  if ("candidates" in r) result.candidates = parseMuteCandidates(r.candidates);
  const code = optionalString(r, "code");
  if (code !== undefined) result.code = code;
  const state = optionalString(r, "state");
  if (state !== undefined) result.state = state;
  return result;
}

function parseOptionalBoolean(r: Record<string, unknown>, key: string): boolean | undefined {
  if (!(key in r)) return undefined;
  return requireBoolean(r[key]);
}

function parseOptionalNonNegativeInteger(
  r: Record<string, unknown>,
  key: string,
): number | undefined {
  if (!(key in r)) return undefined;
  return requireNonNegativeInteger(r[key]);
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
  const data = await apiGet("/api/messages/layout", signal);
  return normalizeLayoutData(data);
}

export async function fetchMessageGroups(
  params: { cursor?: string } = {},
  signal?: AbortSignal,
): Promise<GroupsListData> {
  const data = await apiGet(withQuery("/api/messages/groups", [["cursor", params.cursor]]), signal);
  return normalizeGroupsListData(data);
}

export async function fetchConversationDetail(
  groupId: string,
  params: { cursor?: string } = {},
  signal?: AbortSignal,
): Promise<ConversationDetailData> {
  const data = await apiGet(
    withQuery(`/api/messages/groups/${encodeURIComponent(groupId)}`, [["cursor", params.cursor]]),
    signal,
  );
  return normalizeConversationDetailData(data);
}

export async function fetchNewMessageData(
  mode: "direct" | "group",
  signal?: AbortSignal,
): Promise<NewMessageData> {
  const data = await apiGet(withQuery("/api/messages/new", [["type", mode]]), signal);
  return normalizeNewMessageData(data, mode);
}

export async function fetchInboxList(
  params: { state?: "active" | "archived"; cursor?: string } = {},
  signal?: AbortSignal,
): Promise<InboxListData> {
  const data = await apiGet(
    withQuery("/api/messages/inbox", [
      ["state", params.state === "archived" ? "archived" : undefined],
      ["cursor", params.cursor],
    ]),
    signal,
  );
  return normalizeInboxListData(data);
}

export async function fetchInboxDetail(id: string, signal?: AbortSignal): Promise<InboxDetailData> {
  const data = await apiGet(`/api/messages/inbox/${encodeURIComponent(id)}`, signal);
  return normalizeInboxDetailData(data);
}

export async function fetchOutboxList(
  params: { cursor?: string } = {},
  signal?: AbortSignal,
): Promise<OutboxListData> {
  const data = await apiGet(withQuery("/api/messages/outbox", [["cursor", params.cursor]]), signal);
  return normalizeOutboxListData(data);
}

export async function fetchOutboxDetail(
  id: string,
  params: { deliveriesCursor?: string } = {},
  signal?: AbortSignal,
): Promise<OutboxDetailData> {
  const data = await apiGet(
    withQuery(`/api/messages/outbox/${encodeURIComponent(id)}`, [
      ["deliveriesCursor", params.deliveriesCursor],
    ]),
    signal,
  );
  return normalizeOutboxDetailData(data);
}

export async function fetchThreadDetail(
  id: string,
  params: { cursor?: string; rootDelivery?: string } = {},
  signal?: AbortSignal,
): Promise<ThreadDetailData> {
  const data = await apiGet(
    withQuery(`/api/messages/threads/${encodeURIComponent(id)}`, [
      ["cursor", params.cursor],
      ["rootDelivery", params.rootDelivery],
    ]),
    signal,
  );
  return normalizeThreadDetailData(data);
}

export async function fetchMessageSettings(signal?: AbortSignal): Promise<MessageSettingsData> {
  const data = await apiGet("/api/messages/settings", signal);
  return normalizeSettingsData(data);
}

export async function fetchConfirmAddress(
  token: string,
  signal?: AbortSignal,
): Promise<ConfirmAddressData> {
  const data = await apiGet(
    withQuery("/api/messages/settings/confirm", [["token", token]]),
    signal,
  );
  return normalizeConfirmData(data);
}

export async function fetchWrapSetup(
  groupId: string,
  signal?: AbortSignal,
): Promise<WrapSetupContextData> {
  const data = await apiGet(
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
  const data = await apiPost("/api/messages/groups", payload);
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
  const data = await apiPost(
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
  const data = await apiPatch(`/api/messages/groups/${encodeURIComponent(groupId)}`, payload);
  return normalizeActionResult(data);
}

export async function deleteConversation(groupId: string): Promise<ActionResult> {
  const data = await apiDelete(`/api/messages/groups/${encodeURIComponent(groupId)}`);
  return normalizeActionResult(data, "Conversation deleted.");
}

export async function addConversationMembers(
  groupId: string,
  usernames: string,
): Promise<ActionResult> {
  const data = await apiPost(`/api/messages/groups/${encodeURIComponent(groupId)}/members`, {
    usernames,
  });
  return normalizeActionResult(data);
}

export async function removeConversationMembers(
  groupId: string,
  usernames: string,
): Promise<ActionResult> {
  const data = await apiDelete(`/api/messages/groups/${encodeURIComponent(groupId)}/members`, {
    usernames,
  });
  return normalizeActionResult(data);
}

export async function setConversationMemberRole(
  groupId: string,
  sub: string,
  role: GroupRole,
): Promise<ActionResult> {
  const data = await apiPatch(
    `/api/messages/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(sub)}`,
    { role },
  );
  return normalizeActionResult(data, "Member role updated.");
}

export async function submitInitialWraps(
  groupId: string,
  wraps: MessageWrapFields[],
): Promise<ActionResult> {
  const data = await apiPost(`/api/messages/groups/${encodeURIComponent(groupId)}/wraps`, {
    wraps,
  });
  return normalizeActionResult(data);
}

export async function submitWrapRepairs(
  groupId: string,
  wraps: MessageWrapFields[],
): Promise<ActionResult> {
  const data = await apiPost(`/api/messages/groups/${encodeURIComponent(groupId)}/wrap-repairs`, {
    wraps,
  });
  return normalizeActionResult(data);
}

export async function dismissModerationWarning(warningId: string): Promise<ActionResult> {
  const data = await apiPost(
    `/api/messages/moderation/warnings/${encodeURIComponent(warningId)}/dismiss`,
    {},
  );
  return normalizeActionResult(data);
}

export async function setInboxState(id: string, state: DeliveryState): Promise<ActionResult> {
  const data = await apiPatch(`/api/messages/inbox/${encodeURIComponent(id)}`, {
    state,
  });
  return normalizeActionResult(data);
}

export async function deleteInbox(id: string): Promise<ActionResult> {
  const data = await apiDelete(`/api/messages/inbox/${encodeURIComponent(id)}`);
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
  const data = await apiPost("/api/messages/direct", payload);
  return normalizeActionResult(data);
}

export async function retryFanout(messageId: string): Promise<ActionResult> {
  const data = await apiPost(`/api/messages/outbox/${encodeURIComponent(messageId)}/retry`, {});
  return normalizeActionResult(data);
}

export async function saveDisplayName(name: string): Promise<ActionResult> {
  const data = await apiPatch("/api/messages/settings/profile", { name });
  const result = normalizeActionResult(data);
  if (result.name === undefined) invalid();
  return result;
}

export async function saveAddress(address: string): Promise<ActionResult> {
  const data = await apiPut("/api/messages/settings/address", { address });
  return normalizeActionResult(data);
}

export async function removeAddress(): Promise<ActionResult> {
  const data = await apiDelete("/api/messages/settings/address");
  return normalizeActionResult(data);
}

export async function confirmAddress(token: string): Promise<ActionResult> {
  const data = await apiPost("/api/messages/settings/address/confirm", { token });
  return normalizeActionResult(data, "Email address verified.");
}

export async function savePreferences(preferences: {
  direct: boolean;
  group: boolean;
  thread: boolean;
}): Promise<ActionResult> {
  const data = await apiPut("/api/messages/settings/preferences", {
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
  const data = await apiPost("/api/messages/settings/mutes", {
    category,
    candidateIndex,
  });
  return normalizeActionResult(data, "Sender muted for this category.");
}

export async function removeMute(authSub: string, category: MuteCategory): Promise<ActionResult> {
  const data = await apiDelete(`/api/messages/settings/mutes/${encodeURIComponent(authSub)}`, {
    category,
  });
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
  const data = await apiPost("/api/messages/crypto/identity", payload);
  return normalizeActionResult(data, "Encryption identity and backup saved.");
}

export interface UpdateCryptoBackupPayload extends CryptoIdentityPayload {
  expectedBackupVersion: number;
}

export async function updateCryptoBackup(
  payload: UpdateCryptoBackupPayload,
): Promise<ActionResult> {
  const data = await apiPut("/api/messages/crypto/backup", payload);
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
  const data = await apiPost("/api/messages/crypto/identity/reset", payload);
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
  const data = await apiPost("/api/messages/threads", payload);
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
  const data = await apiPost(
    `/api/messages/threads/${encodeURIComponent(threadId)}/replies`,
    payload,
  );
  return normalizeActionResult(data, "Reply sent.");
}
