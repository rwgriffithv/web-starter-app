import { AuthServiceError } from "./auth-client";
import {
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isRecord,
  isString,
} from "./guards";
import {
  MessageCapabilityError,
  mintMessageGroupManageCapability,
  mintMessageGroupReadCapability,
  mintMessageModerationAcknowledgeCapability,
  mintMessageModerationStatusCapability,
  mintMessageNotificationsCapability,
  mintMessageBoxCapability,
  mintMessageSendCapability,
} from "./message-capabilities";
import {
  MESSAGE_ENVELOPE_DECODED_MAX_BYTES,
  MESSAGE_ENVELOPE_ENCODED_MAX_CHARS,
  MessageProtocolError,
  canonicalStringArray,
  decodeBase64UrlStrict,
  decodeContentEnvelope,
  isMessageContentProtection,
  validateNotificationPath,
  validateWrapFields,
  type MessageContentProtection,
  type MessageStructuredPayload,
  type MessageWrapFields,
} from "./message-crypto-protocol";
import {
  MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS,
  MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS,
  MESSAGE_MODERATION_MAX_DIRECTORY_LIMIT,
  MESSAGE_MODERATION_MAX_DIRECTORY_MIN_WARNINGS,
  MESSAGE_MODERATION_MAX_DIRECTORY_OFFSET,
  MESSAGE_MODERATION_MAX_EVENT_PAGE,
  MESSAGE_MODERATION_MAX_LEXICON_TERMS,
  MESSAGE_MODERATION_MAX_SUMMARIES,
  isModerationText,
} from "./message-moderation";

export type {
  MessageContentProtection,
  MessageStructuredPayload,
  MessageWrapFields,
};

/** Interactive reads (lists, details, address, admin stats/settings). */
export const MESSAGE_READ_TIMEOUT_MS = 3_000;
/** Ordinary mutations (send, inbox transitions, address/preferences). */
export const MESSAGE_MUTATION_TIMEOUT_MS = 10_000;
/** Below the message server's 15 s WriteTimeout; a timed-out GC may be partial. */
export const MESSAGE_GC_TIMEOUT_MS = 12_000;

export const MESSAGE_PREFERENCES_MAX_MUTES = 500;

export type MessageErrorSource = "auth" | "message" | "config";

export interface MessageServiceErrorInit {
  source: MessageErrorSource;
  status?: number;
  code: string;
  retryAfterSeconds?: number;
  timedOut?: boolean;
}

const SAFE_CODE = /^[a-z0-9_]+$/;

export class MessageServiceError extends Error {
  readonly source: MessageErrorSource;
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  readonly timedOut: boolean;

  constructor(init: MessageServiceErrorInit) {
    super(`message request failed (${init.source}:${init.status ?? 0}:${init.code})`);
    this.name = "MessageServiceError";
    this.source = init.source;
    this.status = init.status ?? 0;
    this.code = init.code;
    this.timedOut = init.timedOut ?? false;
    if (init.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = init.retryAfterSeconds;
    }
  }
}

export type MessageSenderKind = "user" | "service";
export type DeliveryState = "unread" | "read" | "archived";

export interface Message {
  id: string;
  sourceApp: string;
  senderPrincipal: string;
  senderAuthSub?: string;
  senderKind: MessageSenderKind;
  contentProtection: MessageContentProtection;
  /** Omitted from metadata-only list projections (`includeContent=false`). */
  contentEnvelope?: string;
  notificationPath?: string;
  idempotencyKey: string;
  createdAt: number;
  groupId?: string;
  threadId?: string;
  replyToMessageId?: string;
}

export interface Delivery {
  id: string;
  messageId: string;
  recipientAuthSub: string;
  state: DeliveryState;
  readAt?: number;
  archivedAt?: number;
  deletedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface InboxItemResponse {
  delivery: Delivery;
  message: Message;
}

export interface InboxList {
  items: InboxItemResponse[];
  nextCursor?: string;
}

export interface OutboxList {
  items: Message[];
  nextCursor?: string;
}

export interface InboxDetail {
  delivery: Delivery;
  message: Message;
}

export type GroupKind = "list" | "room" | "direct";
export type PostPolicy = "members" | "owners";
export type MemberVisibility = "members" | "owners";
export type GroupRole = "owner" | "member";
export type GroupManageScope = "owned";
export type GroupReadScope = "member" | "all";
export type FanoutState = "pending" | "sending" | "complete" | "failed";
export type AudienceKind = "group" | "explicit";
export type AudienceState = "collecting" | "sealed" | "sent";

export interface MessageGroup {
  id: string;
  label: string;
  kind: GroupKind;
  displayName: string;
  contentProtection: MessageContentProtection;
  postPolicy: PostPolicy;
  memberVisibility: MemberVisibility;
  memberLimit: number;
  memberCount?: number;
  membershipVersion: number;
  role: GroupRole | null;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface GroupRef {
  id: string;
  label: string;
  kind: GroupKind;
  displayName: string;
  contentProtection: MessageContentProtection;
  postPolicy: PostPolicy;
  memberVisibility: MemberVisibility;
}

export interface GroupMember {
  authSub: string;
  role: GroupRole;
  addedAt: number;
}

export interface Thread {
  id: string;
  groupId?: string;
  label?: string;
  rootMessageId: string;
  contentProtection?: MessageContentProtection;
  createdAt: number;
  updatedAt: number;
}

export interface ThreadSummary {
  id: string;
  label?: string;
  rootMessageId?: string;
  contentProtection?: MessageContentProtection;
  replyCount?: number;
}

export interface ThreadParticipant {
  authSub: string;
  addedAt: number;
}

export interface DeliveryProjection {
  id: string;
  state: DeliveryState;
  readAt?: number;
  archivedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface MessageListItem {
  message: Message;
  delivery?: DeliveryProjection;
  thread?: ThreadSummary;
}

export interface GroupList {
  groups: MessageGroup[];
  nextCursor?: string;
}

export interface CreateGroupResult {
  group: MessageGroup;
  created: boolean;
}

export interface GroupResult {
  group: MessageGroup;
}

export interface GroupMemberResult {
  member: GroupMember;
}

export interface GroupMembersList {
  members: GroupMember[];
  nextCursor?: string;
}

export interface MembershipBatchResult {
  added: number;
  removed: number;
  unchanged: number;
  memberCount: number;
  membershipVersion: number;
}

export interface GroupMessagesList {
  messages: MessageListItem[];
  nextCursor?: string;
}

export interface ThreadResult {
  thread: Thread;
  callerIsParticipant?: boolean;
}

export interface ThreadMessagesList {
  messages: MessageListItem[];
  nextCursor?: string;
}

export interface ThreadParticipantsList {
  participants: ThreadParticipant[];
  nextCursor?: string;
}

export interface FanoutView {
  state: FanoutState;
  audienceKind: AudienceKind;
  groupId?: string;
  membershipVersion?: number;
  recipientLimit: number;
  targetCount: number;
  deliveredCount: number;
  attempts: number;
}

export interface ConversationResult {
  message: Message;
  thread?: Thread;
  fanout?: FanoutView;
  idempotentReplay: boolean;
}

export interface OutboxFanout {
  state: FanoutState;
  audienceKind: AudienceKind;
  groupId?: string;
  membershipVersion?: number;
  recipientLimit: number;
  targetCount: number;
  deliveredCount: number;
  attempts: number;
  lastError?: string;
  failedAt?: number;
}

export interface DeliverySummary {
  unread: number;
  read: number;
  archived: number;
  deleted: number;
  total: number;
}

export interface FanoutAdminJob {
  messageId: string;
  audienceKind: AudienceKind;
  groupId?: string;
  state: FanoutState;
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

export interface FanoutRetryResult {
  success: boolean;
  job: FanoutAdminJob;
}

export interface OutboxDetail {
  message: Message;
  deliveries: Delivery[];
  group?: GroupRef;
  thread?: ThreadSummary;
  fanout?: OutboxFanout;
  recipientLimit: number;
  deliverySummary?: DeliverySummary;
  nextDeliveriesCursor?: string;
  deliveriesHasMore: boolean;
}

export interface DeliveryUpdate {
  delivery: Delivery;
}

export interface AddressState {
  address: string | null;
  verified: boolean;
}

export interface NotificationPreferences {
  direct: boolean;
  group: boolean;
  thread: boolean;
  mutedDirect: string[];
  mutedGroup: string[];
  mutedThread: string[];
}

export interface PreferencesResult {
  success: boolean;
  preferences: NotificationPreferences;
}

export interface SuccessResult {
  success: boolean;
}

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

export interface MessageSettingsUpdate {
  settings: Record<string, number>;
}

export interface MessageStats {
  uptimeSeconds: number;
  counters: {
    requests: number;
    rateLimited: number;
  };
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

export interface AudienceMetadata {
  id: string;
  kind: AudienceKind;
  state: AudienceState;
  entryCount?: number;
  groupId?: string;
  membershipVersion?: number;
  targetCount?: number;
  createdAt: number;
  sealedAt?: number;
  sentAt?: number;
  messageId?: string;
}

export interface CreateAudienceInput {
  clientKey?: string;
}

export interface CreateAudienceResult {
  audience: AudienceMetadata;
  created: boolean;
}

export interface AudienceEntriesResult {
  added: number;
  unchanged: number;
  entryCount: number;
}

export interface GcResponse {
  result: GcResult;
}

export type ModerationEventKind =
  | "warning_issued"
  | "warning_revoked"
  | "ban_issued"
  | "ban_lifted"
  | "lexicon_replaced";

export interface ModerationActiveBan {
  bannedUntil: number;
  reason?: string;
}

export interface ModerationUserWarning {
  id: string;
  reason: string;
  createdAt: number;
}

export interface ModerationStatus {
  activeBan: ModerationActiveBan | null;
  warnings: ModerationUserWarning[];
}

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

export interface ModerationUserSummary {
  authSub: string;
  activeBan: ModerationAdminBan | null;
  unacknowledgedWarnings: number;
  totalWarnings: number;
}

export interface ModerationSummaries {
  users: ModerationUserSummary[];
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

export interface ModerationDirectoryQuery {
  authSubs?: string[];
  limit?: number;
  offset?: number;
  banStatus?: ModerationBanStatus;
  warningStatus?: ModerationWarningStatus;
  minWarnings?: number;
  sort?: ModerationDirectorySort;
  direction?: ModerationDirectoryDirection;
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

export interface ModerationWarningResult {
  warning: ModerationAdminWarning;
}

export interface ModerationBanResult {
  ban: ModerationAdminBan;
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

export interface ReplaceModerationLexiconInput {
  expectedRevision: number;
  terms: string[];
  actorAuthSub?: string;
}

export interface ModerationActorInput {
  actorAuthSub?: string;
}

export interface CreateModerationWarningInput extends ModerationActorInput {
  reason: string;
}

export interface BanUserFromMessagingInput extends ModerationActorInput {
  durationSeconds: number;
  reason?: string;
}

export interface ListModerationEventsOptions {
  limit?: number;
  cursor?: string;
}

function isInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value);
}

function isIntegerRecord(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every(isInteger);
}

function optionalString(value: unknown): boolean {
  return value === undefined || isString(value);
}

function optionalInteger(value: unknown): boolean {
  return value === undefined || isInteger(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  const set = new Set(allowed);
  return Object.keys(record).every((key) => set.has(key));
}

const MESSAGE_KEYS = [
  "id",
  "sourceApp",
  "senderPrincipal",
  "senderAuthSub",
  "senderKind",
  "contentProtection",
  "contentEnvelope",
  "notificationPath",
  "idempotencyKey",
  "createdAt",
  "groupId",
  "threadId",
  "replyToMessageId",
] as const;

function isValidEnvelopeForProtection(
  envelope: string,
  protection: MessageContentProtection,
): boolean {
  if (
    envelope.length < 1 ||
    envelope.length > MESSAGE_ENVELOPE_ENCODED_MAX_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(envelope)
  ) {
    return false;
  }
  try {
    const bytes = decodeBase64UrlStrict(envelope, "invalid_envelope");
    if (bytes.length > MESSAGE_ENVELOPE_DECODED_MAX_BYTES) return false;
    const decoded = decodeContentEnvelope(envelope);
    if (decoded.body.protection !== protection) return false;
    return true;
  } catch {
    return false;
  }
}

function isValidNotificationPathValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return validateNotificationPath(value) === value;
  } catch {
    return false;
  }
}

/** Validate one Message wire object; unknown content/notification fields reject. */
export function isMessage(value: unknown): value is Message {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, MESSAGE_KEYS)) return false;
  if (
    !isString(value.id) ||
    !isString(value.sourceApp) ||
    !isString(value.senderPrincipal) ||
    !optionalString(value.senderAuthSub) ||
    (value.senderKind !== "user" && value.senderKind !== "service") ||
    !isMessageContentProtection(value.contentProtection) ||
    !isString(value.idempotencyKey) ||
    !isFiniteNumber(value.createdAt) ||
    !optionalString(value.groupId) ||
    !optionalString(value.threadId) ||
    !optionalString(value.replyToMessageId)
  ) {
    return false;
  }
  if (value.contentEnvelope !== undefined) {
    if (
      !isString(value.contentEnvelope) ||
      !isValidEnvelopeForProtection(value.contentEnvelope, value.contentProtection)
    ) {
      return false;
    }
  }
  if (value.notificationPath !== undefined && !isValidNotificationPathValue(value.notificationPath)) {
    return false;
  }
  return true;
}

export function isDelivery(value: unknown): value is Delivery {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.messageId) &&
    isString(value.recipientAuthSub) &&
    (value.state === "unread" || value.state === "read" || value.state === "archived") &&
    optionalInteger(value.readAt) &&
    optionalInteger(value.archivedAt) &&
    optionalInteger(value.deletedAt) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

function isInboxItem(value: unknown): value is InboxItemResponse {
  return isRecord(value) && isDelivery(value.delivery) && isMessage(value.message);
}

export function isInboxList(value: unknown): value is InboxList {
  return (
    isRecord(value) &&
    isArrayOf(value.items, isInboxItem) &&
    (value.nextCursor === undefined || isString(value.nextCursor))
  );
}

export function isOutboxList(value: unknown): value is OutboxList {
  return (
    isRecord(value) &&
    isArrayOf(value.items, isMessage) &&
    (value.nextCursor === undefined || isString(value.nextCursor))
  );
}

export function isInboxDetail(value: unknown): value is InboxDetail {
  return isRecord(value) && isDelivery(value.delivery) && isMessage(value.message);
}

function isGroupKind(value: unknown): value is GroupKind {
  return value === "list" || value === "room" || value === "direct";
}

function isPostPolicy(value: unknown): value is PostPolicy {
  return value === "members" || value === "owners";
}

function isMemberVisibility(value: unknown): value is MemberVisibility {
  return value === "members" || value === "owners";
}

function isGroupRole(value: unknown): value is GroupRole {
  return value === "owner" || value === "member";
}

function isFanoutState(value: unknown): value is FanoutState {
  return (
    value === "pending" ||
    value === "sending" ||
    value === "complete" ||
    value === "failed"
  );
}

function isAudienceKind(value: unknown): value is AudienceKind {
  return value === "group" || value === "explicit";
}

function isAudienceState(value: unknown): value is AudienceState {
  return value === "collecting" || value === "sealed" || value === "sent";
}

function isCreatedCursor(value: unknown): boolean {
  return value === undefined || isString(value);
}

export function isAudienceMetadata(value: unknown): value is AudienceMetadata {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isAudienceKind(value.kind) &&
    isAudienceState(value.state) &&
    (value.entryCount === undefined || isInteger(value.entryCount)) &&
    optionalString(value.groupId) &&
    optionalInteger(value.membershipVersion) &&
    optionalInteger(value.targetCount) &&
    isFiniteNumber(value.createdAt) &&
    optionalInteger(value.sealedAt) &&
    optionalInteger(value.sentAt) &&
    optionalString(value.messageId)
  );
}

export function isCreateAudienceResult(value: unknown): value is CreateAudienceResult {
  return isRecord(value) && isAudienceMetadata(value.audience) && isBoolean(value.created);
}

export function isAudienceEntriesResult(value: unknown): value is AudienceEntriesResult {
  return (
    isRecord(value) &&
    isInteger(value.added) &&
    isInteger(value.unchanged) &&
    isInteger(value.entryCount)
  );
}

export function isGroupRef(value: unknown): value is GroupRef {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.label) &&
    isGroupKind(value.kind) &&
    typeof value.displayName === "string" &&
    isMessageContentProtection(value.contentProtection) &&
    isPostPolicy(value.postPolicy) &&
    isMemberVisibility(value.memberVisibility)
  );
}

const GROUP_KEYS = [
  "id",
  "label",
  "kind",
  "displayName",
  "contentProtection",
  "postPolicy",
  "memberVisibility",
  "memberLimit",
  "memberCount",
  "membershipVersion",
  "role",
  "createdAt",
  "updatedAt",
  "deletedAt",
] as const;

export function isMessageGroup(value: unknown): value is MessageGroup {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, GROUP_KEYS)) return false;
  return (
    isString(value.id) &&
    isString(value.label) &&
    isGroupKind(value.kind) &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    isMessageContentProtection(value.contentProtection) &&
    isPostPolicy(value.postPolicy) &&
    isMemberVisibility(value.memberVisibility) &&
    isInteger(value.memberLimit) &&
    value.memberLimit >= 1 &&
    (value.memberCount === undefined || isInteger(value.memberCount)) &&
    isInteger(value.membershipVersion) &&
    (value.role === null || isGroupRole(value.role)) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    optionalInteger(value.deletedAt)
  );
}

export function isGroupMember(value: unknown): value is GroupMember {
  if (!isRecord(value)) return false;
  return isString(value.authSub) && isGroupRole(value.role) && isFiniteNumber(value.addedAt);
}

export function isThread(value: unknown): value is Thread {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    optionalString(value.groupId) &&
    optionalString(value.label) &&
    isString(value.rootMessageId) &&
    (value.contentProtection === undefined ||
      isMessageContentProtection(value.contentProtection)) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

export function isThreadSummary(value: unknown): value is ThreadSummary {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    optionalString(value.label) &&
    (value.rootMessageId === undefined || isString(value.rootMessageId)) &&
    (value.contentProtection === undefined ||
      isMessageContentProtection(value.contentProtection)) &&
    (value.replyCount === undefined || isInteger(value.replyCount))
  );
}

export function isDeliveryProjection(value: unknown): value is DeliveryProjection {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    (value.state === "unread" || value.state === "read" || value.state === "archived") &&
    optionalInteger(value.readAt) &&
    optionalInteger(value.archivedAt) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

export function isMessageListItem(value: unknown): value is MessageListItem {
  if (!isRecord(value)) return false;
  return (
    isMessage(value.message) &&
    (value.delivery === undefined || isDeliveryProjection(value.delivery)) &&
    (value.thread === undefined || isThreadSummary(value.thread))
  );
}

export function isGroupList(value: unknown): value is GroupList {
  return (
    isRecord(value) &&
    isArrayOf(value.groups, isMessageGroup) &&
    isCreatedCursor(value.nextCursor)
  );
}

export function isCreateGroupResult(value: unknown): value is CreateGroupResult {
  return isRecord(value) && isMessageGroup(value.group) && isBoolean(value.created);
}

export function isGroupResult(value: unknown): value is GroupResult {
  return isRecord(value) && isMessageGroup(value.group);
}

export function isGroupMemberResult(value: unknown): value is GroupMemberResult {
  return isRecord(value) && isGroupMember(value.member);
}

export function isGroupMembersList(value: unknown): value is GroupMembersList {
  return (
    isRecord(value) &&
    isArrayOf(value.members, isGroupMember) &&
    isCreatedCursor(value.nextCursor)
  );
}

export function isMembershipBatchResult(value: unknown): value is MembershipBatchResult {
  return (
    isRecord(value) &&
    isInteger(value.added) &&
    isInteger(value.removed) &&
    isInteger(value.unchanged) &&
    isInteger(value.memberCount) &&
    isInteger(value.membershipVersion)
  );
}

export function isGroupMessagesList(value: unknown): value is GroupMessagesList {
  return (
    isRecord(value) &&
    isArrayOf(value.messages, isMessageListItem) &&
    isCreatedCursor(value.nextCursor)
  );
}

export function isThreadResult(value: unknown): value is ThreadResult {
  return (
    isRecord(value) &&
    isThread(value.thread) &&
    (value.callerIsParticipant === undefined || isBoolean(value.callerIsParticipant))
  );
}

export function isThreadMessagesList(value: unknown): value is ThreadMessagesList {
  return (
    isRecord(value) &&
    isArrayOf(value.messages, isMessageListItem) &&
    isCreatedCursor(value.nextCursor)
  );
}

export function isThreadParticipantsList(value: unknown): value is ThreadParticipantsList {
  return (
    isRecord(value) &&
    isArrayOf(
      value.participants,
      (item): item is ThreadParticipant =>
        isRecord(item) && isString(item.authSub) && isFiniteNumber(item.addedAt),
    ) &&
    isCreatedCursor(value.nextCursor)
  );
}

export function isFanoutView(value: unknown): value is FanoutView {
  if (!isRecord(value)) return false;
  return (
    isFanoutState(value.state) &&
    isAudienceKind(value.audienceKind) &&
    optionalString(value.groupId) &&
    optionalInteger(value.membershipVersion) &&
    isInteger(value.recipientLimit) &&
    isInteger(value.targetCount) &&
    isInteger(value.deliveredCount) &&
    isInteger(value.attempts)
  );
}

export function isConversationResult(value: unknown): value is ConversationResult {
  if (!isRecord(value)) return false;
  return (
    isMessage(value.message) &&
    (value.thread === undefined || isThread(value.thread)) &&
    (value.fanout === undefined || isFanoutView(value.fanout)) &&
    isBoolean(value.idempotentReplay)
  );
}

export function isImmediateConversationResult(value: unknown): value is ConversationResult {
  return isConversationResult(value) && value.fanout === undefined;
}

export function isAsyncConversationResult(value: unknown): value is ConversationResult {
  return isConversationResult(value) && value.fanout !== undefined;
}

export function isGroupSnapshotConversationResult(value: unknown): value is ConversationResult {
  return (
    isConversationResult(value) &&
    value.fanout !== undefined &&
    value.fanout.audienceKind === "group"
  );
}

export function isStagedAudienceConversationResult(value: unknown): value is ConversationResult {
  return (
    isConversationResult(value) &&
    value.fanout !== undefined &&
    value.fanout.audienceKind === "explicit"
  );
}

export function isOutboxFanout(value: unknown): value is OutboxFanout {
  if (!isRecord(value)) return false;
  return (
    isFanoutState(value.state) &&
    isAudienceKind(value.audienceKind) &&
    optionalString(value.groupId) &&
    optionalInteger(value.membershipVersion) &&
    isInteger(value.recipientLimit) &&
    isInteger(value.targetCount) &&
    isInteger(value.deliveredCount) &&
    isInteger(value.attempts) &&
    optionalString(value.lastError) &&
    optionalInteger(value.failedAt)
  );
}

export function isDeliverySummary(value: unknown): value is DeliverySummary {
  if (!isRecord(value)) return false;
  return (
    isInteger(value.unread) &&
    isInteger(value.read) &&
    isInteger(value.archived) &&
    isInteger(value.deleted) &&
    isInteger(value.total)
  );
}

export function isFanoutAdminJob(value: unknown): value is FanoutAdminJob {
  if (!isRecord(value)) return false;
  return (
    isString(value.messageId) &&
    isAudienceKind(value.audienceKind) &&
    optionalString(value.groupId) &&
    isFanoutState(value.state) &&
    optionalInteger(value.membershipVersion) &&
    isInteger(value.targetCount) &&
    isInteger(value.deliveredCount) &&
    isInteger(value.attempts) &&
    optionalString(value.lastError) &&
    optionalInteger(value.failedAt) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

export function isFanoutJobsList(value: unknown): value is FanoutJobsList {
  return (
    isRecord(value) &&
    isArrayOf(value.jobs, isFanoutAdminJob) &&
    isCreatedCursor(value.nextCursor)
  );
}

export function isFanoutRetryResult(value: unknown): value is FanoutRetryResult {
  return isRecord(value) && isBoolean(value.success) && isFanoutAdminJob(value.job);
}

const OUTBOX_DETAIL_ALLOWED = new Set([
  "message",
  "deliveries",
  "group",
  "thread",
  "fanout",
  "recipientLimit",
  "deliverySummary",
  "nextDeliveriesCursor",
  "deliveriesHasMore",
]);

export function isOutboxDetail(value: unknown): value is OutboxDetail {
  if (!isRecord(value)) return false;
  // Sender outbox never exposes notification email jobs, skip reasons, or
  // recipient preference outcomes.
  if (!hasOnlyKeys(value, [...OUTBOX_DETAIL_ALLOWED])) return false;
  return (
    isMessage(value.message) &&
    isArrayOf(value.deliveries, isDelivery) &&
    (value.group === undefined || isGroupRef(value.group)) &&
    (value.thread === undefined || isThreadSummary(value.thread)) &&
    (value.fanout === undefined || isOutboxFanout(value.fanout)) &&
    isInteger(value.recipientLimit) &&
    (value.deliverySummary === undefined || isDeliverySummary(value.deliverySummary)) &&
    optionalString(value.nextDeliveriesCursor) &&
    isBoolean(value.deliveriesHasMore)
  );
}

export function isDeliveryUpdate(value: unknown): value is DeliveryUpdate {
  return isRecord(value) && isDelivery(value.delivery);
}

export function isAddressState(value: unknown): value is AddressState {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["address", "verified"]) &&
    (value.address === null || isString(value.address)) &&
    isBoolean(value.verified)
  );
}

function isMuteArray(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > MESSAGE_PREFERENCES_MAX_MUTES) return false;
  if (
    !value.every(
      (item) =>
        typeof item === "string" &&
        item.length >= 1 &&
        item.length <= 128 &&
        /^[^\s\u0000-\u001f\u007f-\u009f]+$/.test(item),
    )
  ) {
    return false;
  }
  const canonical = canonicalStringArray(value as string[]);
  if (canonical.length !== value.length) return false;
  return canonical.every((item, index) => item === value[index]);
}

export function isNotificationPreferences(value: unknown): value is NotificationPreferences {
  if (!isRecord(value)) return false;
  if (
    !hasOnlyKeys(value, [
      "direct",
      "group",
      "thread",
      "mutedDirect",
      "mutedGroup",
      "mutedThread",
    ])
  ) {
    return false;
  }
  return (
    isBoolean(value.direct) &&
    isBoolean(value.group) &&
    isBoolean(value.thread) &&
    isMuteArray(value.mutedDirect) &&
    isMuteArray(value.mutedGroup) &&
    isMuteArray(value.mutedThread)
  );
}

export function isPreferencesResult(value: unknown): value is PreferencesResult {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["success", "preferences"]) &&
    isBoolean(value.success) &&
    isNotificationPreferences(value.preferences)
  );
}

export function isSuccessResult(value: unknown): value is SuccessResult {
  return isRecord(value) && isBoolean(value.success);
}

function isSettingDefinition(value: unknown): value is MessageSettingDefinition {
  if (!isRecord(value)) return false;
  return (
    isString(value.key) &&
    isString(value.label) &&
    isFiniteNumber(value.default) &&
    isFiniteNumber(value.min) &&
    isFiniteNumber(value.max) &&
    (value.unit === undefined || isString(value.unit))
  );
}

export function isMessageSettings(value: unknown): value is MessageSettings {
  return (
    isRecord(value) &&
    isIntegerRecord(value.settings) &&
    isArrayOf(value.definitions, isSettingDefinition)
  );
}

export function isMessageSettingsUpdate(value: unknown): value is MessageSettingsUpdate {
  return isRecord(value) && isIntegerRecord(value.settings);
}

export function isMessageStats(value: unknown): value is MessageStats {
  if (!isRecord(value)) return false;
  const counters = value.counters;
  const storage = value.storage;
  const emailJobs = value.emailJobs;
  return (
    isFiniteNumber(value.uptimeSeconds) &&
    isRecord(counters) &&
    isFiniteNumber(counters.requests) &&
    isFiniteNumber(counters.rateLimited) &&
    isRecord(storage) &&
    isFiniteNumber(storage.messages) &&
    isFiniteNumber(storage.deliveries) &&
    isFiniteNumber(storage.unread) &&
    isFiniteNumber(storage.read) &&
    isFiniteNumber(storage.archived) &&
    isFiniteNumber(storage.softDeleted) &&
    isFiniteNumber(storage.addresses) &&
    isFiniteNumber(storage.tombstones) &&
    isFiniteNumber(storage.preferences) &&
    isRecord(emailJobs) &&
    isFiniteNumber(emailJobs.pending) &&
    isFiniteNumber(emailJobs.sending) &&
    isFiniteNumber(emailJobs.sent) &&
    isFiniteNumber(emailJobs.failed) &&
    isFiniteNumber(emailJobs.skipped)
  );
}

function isGcResult(value: unknown): value is GcResult {
  if (!isRecord(value)) return false;
  return (
    isInteger(value.deliveriesPurged) &&
    isInteger(value.messagesPurged) &&
    isInteger(value.emailJobsPurged) &&
    isInteger(value.audiencesPurged) &&
    isInteger(value.tombstonesCreated) &&
    isInteger(value.tombstonesPurged) &&
    isInteger(value.verificationHashesCleared) &&
    isInteger(value.moderationWarningsPurged) &&
    isInteger(value.moderationEventsPurged)
  );
}

export function isGcResponse(value: unknown): value is GcResponse {
  return isRecord(value) && isGcResult(value.result);
}

function isModerationEventKind(value: unknown): value is ModerationEventKind {
  return (
    value === "warning_issued" ||
    value === "warning_revoked" ||
    value === "ban_issued" ||
    value === "ban_lifted" ||
    value === "lexicon_replaced"
  );
}

function isModerationActiveBan(value: unknown): value is ModerationActiveBan {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["bannedUntil", "reason"]) &&
    isInteger(value.bannedUntil) &&
    optionalString(value.reason)
  );
}

function isModerationUserWarning(value: unknown): value is ModerationUserWarning {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["id", "reason", "createdAt"]) &&
    isString(value.id) &&
    isString(value.reason) &&
    isInteger(value.createdAt)
  );
}

export function isModerationStatus(value: unknown): value is ModerationStatus {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["activeBan", "warnings"]) &&
    (value.activeBan === null || isModerationActiveBan(value.activeBan)) &&
    isArrayOf(value.warnings, isModerationUserWarning)
  );
}

export function isModerationLexicon(value: unknown): value is ModerationLexicon {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["revision", "updatedAt", "terms"]) &&
    isInteger(value.revision) &&
    value.revision >= 1 &&
    isInteger(value.updatedAt) &&
    isArrayOf(value.terms, isString)
  );
}

export function isModerationAdminBan(value: unknown): value is ModerationAdminBan {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["bannedUntil", "reason", "issuedBy", "issuedAt", "updatedAt"]) &&
    isInteger(value.bannedUntil) &&
    optionalString(value.reason) &&
    isString(value.issuedBy) &&
    isInteger(value.issuedAt) &&
    isInteger(value.updatedAt)
  );
}

export function isModerationAdminWarning(value: unknown): value is ModerationAdminWarning {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "id",
      "reason",
      "issuedBy",
      "createdAt",
      "acknowledgedAt",
      "revokedAt",
      "revokedBy",
    ]) &&
    isString(value.id) &&
    isString(value.reason) &&
    isString(value.issuedBy) &&
    isInteger(value.createdAt) &&
    optionalInteger(value.acknowledgedAt) &&
    optionalInteger(value.revokedAt) &&
    optionalString(value.revokedBy)
  );
}

export function isModerationWarningSummary(value: unknown): value is ModerationWarningSummary {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["active", "acknowledged", "revoked", "total"]) &&
    isInteger(value.active) &&
    isInteger(value.acknowledged) &&
    isInteger(value.revoked) &&
    isInteger(value.total)
  );
}

export function isModerationUserDetail(value: unknown): value is ModerationUserDetail {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["authSub", "activeBan", "warningSummary", "warnings"]) &&
    isString(value.authSub) &&
    (value.activeBan === null || isModerationAdminBan(value.activeBan)) &&
    isModerationWarningSummary(value.warningSummary) &&
    isArrayOf(value.warnings, isModerationAdminWarning)
  );
}

export function isModerationUserSummary(value: unknown): value is ModerationUserSummary {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "authSub",
      "activeBan",
      "unacknowledgedWarnings",
      "totalWarnings",
    ]) &&
    isString(value.authSub) &&
    (value.activeBan === null || isModerationAdminBan(value.activeBan)) &&
    isInteger(value.unacknowledgedWarnings) &&
    isInteger(value.totalWarnings)
  );
}

export function isModerationSummaries(value: unknown): value is ModerationSummaries {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["users"]) &&
    isArrayOf(value.users, isModerationUserSummary)
  );
}

export function isModerationDirectoryUser(value: unknown): value is ModerationDirectoryUser {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, [
      "authSub",
      "activeBan",
      "unacknowledgedWarnings",
      "totalWarnings",
      "lastWarningAt",
      "lastBannedAt",
    ]) &&
    isString(value.authSub) &&
    (value.activeBan === null || isModerationAdminBan(value.activeBan)) &&
    isInteger(value.unacknowledgedWarnings) &&
    isInteger(value.totalWarnings) &&
    (value.lastWarningAt === null || isInteger(value.lastWarningAt)) &&
    (value.lastBannedAt === null || isInteger(value.lastBannedAt))
  );
}

export function isModerationDirectoryPage(value: unknown): value is ModerationDirectoryPage {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["users", "total", "limit", "offset"]) &&
    isArrayOf(value.users, isModerationDirectoryUser) &&
    isInteger(value.total) &&
    isInteger(value.limit) &&
    isInteger(value.offset)
  );
}

export function isModerationWarningResult(value: unknown): value is ModerationWarningResult {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["warning"]) &&
    isModerationAdminWarning(value.warning)
  );
}

export function isModerationBanResult(value: unknown): value is ModerationBanResult {
  return isRecord(value) && hasOnlyKeys(value, ["ban"]) && isModerationAdminBan(value.ban);
}

export function isModerationEvent(value: unknown): value is ModerationEvent {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["seq", "kind", "authSub", "actor", "detail", "createdAt"]) &&
    isInteger(value.seq) &&
    isModerationEventKind(value.kind) &&
    optionalString(value.authSub) &&
    isString(value.actor) &&
    optionalString(value.detail) &&
    isInteger(value.createdAt)
  );
}

export function isModerationEventsList(value: unknown): value is ModerationEventsList {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ["events", "nextCursor"]) &&
    isArrayOf(value.events, isModerationEvent) &&
    optionalString(value.nextCursor)
  );
}

function configuredServiceUrl(): string | null {
  const value = process.env.MESSAGE_SERVICE_URL?.trim();
  return value ? value : null;
}

function configuredServiceToken(): string | null {
  const value = process.env.MESSAGE_API_TOKEN?.trim();
  return value ? value : null;
}

export function isMessageConfigured(): boolean {
  return configuredServiceUrl() !== null;
}

function configError(): MessageServiceError {
  return new MessageServiceError({ source: "config", status: 0, code: "not_configured" });
}

function requireServiceUrl(): string {
  const url = configuredServiceUrl();
  if (url === null) throw configError();
  return url;
}

function requireAdminConfig(): { url: string; token: string } {
  const url = configuredServiceUrl();
  const token = configuredServiceToken();
  if (url === null || token === null) throw configError();
  return { url, token };
}

function isTimeoutError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

function transportError(error: unknown): MessageServiceError {
  const timedOut = isTimeoutError(error);
  return new MessageServiceError({
    source: "message",
    status: 0,
    code: timedOut ? "timeout" : "unavailable",
    timedOut,
  });
}

function parseRetryAfter(headers: Headers | undefined): number | undefined {
  if (!headers || typeof headers.get !== "function") return undefined;
  const raw = headers.get("retry-after");
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : undefined;
}

function errorCodeFromBody(body: string, status: number): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return status === 429 ? "rate_limited" : `http_${status}`;
  }
  if (isRecord(parsed) && isString(parsed.error) && SAFE_CODE.test(parsed.error)) {
    if (status === 429) {
      if (parsed.error === "fanout_backlog_full" || parsed.error === "audience_limit") {
        return parsed.error;
      }
      return "rate_limited";
    }
    return parsed.error;
  }
  return status === 429 ? "rate_limited" : `http_${status}`;
}

interface MessageFetchInit {
  method?: string;
  body?: unknown;
  auth: { kind: "capability" | "service"; token: string };
  timeoutMs: number;
}

type Guard<T> = (value: unknown) => value is T;

async function messageFetch<T>(
  url: string,
  path: string,
  init: MessageFetchInit,
  guard: Guard<T>,
): Promise<T> {
  const headers: Record<string, string> = {
    accept: "application/json",
    authorization:
      init.auth.kind === "capability"
        ? `Capability ${init.auth.token}`
        : `Bearer ${init.auth.token}`,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    const requestInit: RequestInit = {
      method: init.method ?? "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs),
    };
    if (init.body !== undefined) requestInit.body = JSON.stringify(init.body);
    response = await fetch(`${url}${path}`, requestInit);
  } catch (error) {
    throw transportError(error);
  }
  if (!response.ok) {
    let text = "";
    try {
      text = await response.text();
    } catch {
      // Keep status-derived code when body cannot be read.
    }
    const retryAfter = parseRetryAfter(response.headers);
    throw new MessageServiceError({
      source: "message",
      status: response.status,
      code: errorCodeFromBody(text, response.status),
      ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }),
    });
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw transportError(error);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_response" });
  }
  if (!guard(payload)) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_response" });
  }
  return payload;
}

export type AuthErrorOperation = "mint" | "lookup" | "profile";

function authErrorCode(error: AuthServiceError): string | null {
  return SAFE_CODE.test(error.message) ? error.message : null;
}

function authMessageError(status: number, code: string): MessageServiceError {
  return new MessageServiceError({ source: "auth", status, code });
}

export function normalizeAuthError(
  error: unknown,
  operation: AuthErrorOperation,
): MessageServiceError {
  if (error instanceof MessageServiceError) return error;
  if (!(error instanceof AuthServiceError)) {
    return authMessageError(0, "auth_unavailable");
  }
  const { status } = error;
  if (operation === "mint") {
    if (status === 401) return authMessageError(status, "session_invalid");
    if (status === 400 || status === 403) return authMessageError(status, "auth_contract_error");
    if (status === 429) return authMessageError(status, "rate_limited");
    return authMessageError(status, "auth_unavailable");
  }
  if (operation === "lookup") {
    if (status === 404) return authMessageError(status, "not_found");
    if (status === 401 || status === 403) return authMessageError(status, "auth_contract_error");
    if (status === 429) return authMessageError(status, "rate_limited");
    return authMessageError(status, "auth_unavailable");
  }
  if (status === 401 || status === 403) return authMessageError(status, "session_invalid");
  if (status === 400) {
    const code = authErrorCode(error);
    if (code === "name_required" || code === "name_too_long" || code === "no_fields_provided") {
      return authMessageError(status, code);
    }
    return authMessageError(status, code ?? "http_400");
  }
  if (status === 429) return authMessageError(status, "rate_limited");
  return authMessageError(status, "auth_unavailable");
}

async function mintBox(
  sessionToken: string,
  box: "inbox" | "outbox",
  timeoutMs: number,
): Promise<string> {
  try {
    const capability = await mintMessageBoxCapability(sessionToken, box, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintSend(
  sessionToken: string,
  timeoutMs: number,
  maxRecipients = 1,
): Promise<string> {
  try {
    const capability = await mintMessageSendCapability(sessionToken, maxRecipients, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintGroupRead(
  sessionToken: string,
  scope: "member" | "all",
  timeoutMs: number,
): Promise<string> {
  try {
    const capability = await mintMessageGroupReadCapability(sessionToken, scope, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintGroupManage(
  sessionToken: string,
  grant: { scope: GroupManageScope; maxMembers: number },
  timeoutMs: number,
): Promise<string> {
  try {
    const capability = await mintMessageGroupManageCapability(
      sessionToken,
      grant.scope,
      grant.maxMembers,
      { timeoutMs },
    );
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintNotifications(sessionToken: string, timeoutMs: number): Promise<string> {
  try {
    const capability = await mintMessageNotificationsCapability(sessionToken, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintModerationStatus(sessionToken: string, timeoutMs: number): Promise<string> {
  try {
    const capability = await mintMessageModerationStatusCapability(sessionToken, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintModerationAcknowledge(
  sessionToken: string,
  timeoutMs: number,
): Promise<string> {
  try {
    const capability = await mintMessageModerationAcknowledgeCapability(sessionToken, {
      timeoutMs,
    });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

function capabilityAuth(token: string): { kind: "capability"; token: string } {
  return { kind: "capability", token };
}

function invalidContentError(error: unknown): MessageServiceError {
  if (error instanceof MessageProtocolError) {
    return new MessageServiceError({
      source: "message",
      status: 0,
      code:
        error.code === "envelope_too_large"
          ? "envelope_too_large"
          : "invalid_content_envelope",
    });
  }
  return new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
}

function displayNamePart(value: string | undefined): Record<string, unknown> {
  return value === undefined ? {} : { senderDisplayName: value };
}

function validateEnvelopeInput(input: MessageEnvelopeInput): void {
  if (!isMessageContentProtection(input.contentProtection)) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
  }
  if (!isString(input.contentEnvelope) || !isString(input.idempotencyKey)) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
  }
  if (input.notificationPath !== undefined) {
    try {
      validateNotificationPath(input.notificationPath);
    } catch (error) {
      throw invalidContentError(error);
    }
  }
  if (!isValidEnvelopeForProtection(input.contentEnvelope, input.contentProtection)) {
    throw new MessageServiceError({
      source: "message",
      status: 0,
      code: "invalid_content_envelope",
    });
  }
}

export interface MessageEnvelopeInput {
  idempotencyKey: string;
  contentProtection: MessageContentProtection;
  contentEnvelope: string;
  /**
   * Transient searchable text for app-readable (`plaintext`/`managed`)
   * sends, extracted from the validated structured payload by the parent.
   * Required for those modes and forbidden for `e2ee`.
   */
  moderationText?: string;
  notificationPath?: string;
  senderDisplayName?: string;
}

function envelopeBody(
  input: MessageEnvelopeInput,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  validateEnvelopeInput(input);
  if (input.contentProtection === "e2ee") {
    if (input.moderationText !== undefined) {
      throw new MessageServiceError({
        source: "message",
        status: 0,
        code: "invalid_request",
      });
    }
  } else if (!isModerationText(input.moderationText)) {
    throw new MessageServiceError({
      source: "message",
      status: 0,
      code: "invalid_request",
    });
  }
  return {
    ...extra,
    idempotencyKey: input.idempotencyKey,
    contentProtection: input.contentProtection,
    contentEnvelope: input.contentEnvelope,
    ...(input.contentProtection === "e2ee"
      ? {}
      : { moderationText: input.moderationText }),
    ...(input.notificationPath === undefined
      ? {}
      : { notificationPath: input.notificationPath }),
    ...displayNamePart(input.senderDisplayName),
  };
}

export interface ListInboxOptions {
  state: "active" | "archived";
  limit: number;
  cursor?: string;
  includeContent?: boolean;
}

export async function listInbox(
  sessionToken: string,
  options: ListInboxOptions,
): Promise<InboxList> {
  const url = requireServiceUrl();
  const capability = await mintBox(sessionToken, "inbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({
    state: options.state,
    limit: String(options.limit),
    includeContent: options.includeContent === true ? "true" : "false",
  });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/inbox?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isInboxList,
  );
}

export async function getInboxItem(
  sessionToken: string,
  id: string,
): Promise<InboxDetail> {
  const url = requireServiceUrl();
  const capability = await mintBox(sessionToken, "inbox", MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/inbox/${encodeURIComponent(id)}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isInboxDetail,
  );
}

export async function updateInboxState(
  sessionToken: string,
  id: string,
  state: DeliveryState,
): Promise<DeliveryUpdate> {
  const url = requireServiceUrl();
  const capability = await mintBox(sessionToken, "inbox", MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/inbox/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: { state },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isDeliveryUpdate,
  );
}

export async function deleteInboxItem(
  sessionToken: string,
  id: string,
): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintBox(sessionToken, "inbox", MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/inbox/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export interface ListOutboxOptions {
  limit: number;
  cursor?: string;
  includeContent?: boolean;
}

export async function listOutbox(
  sessionToken: string,
  options: ListOutboxOptions,
): Promise<OutboxList> {
  const url = requireServiceUrl();
  const capability = await mintBox(sessionToken, "outbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({
    limit: String(options.limit),
    includeContent: options.includeContent === true ? "true" : "false",
  });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/outbox?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isOutboxList,
  );
}

export interface OutboxDetailOptions {
  deliveriesLimit?: number;
  deliveriesCursor?: string;
}

export async function getOutboxItem(
  sessionToken: string,
  id: string,
  options: OutboxDetailOptions = {},
): Promise<OutboxDetail> {
  const url = requireServiceUrl();
  const capability = await mintBox(sessionToken, "outbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams();
  if (options.deliveriesLimit !== undefined) {
    params.set("deliveriesLimit", String(options.deliveriesLimit));
  }
  if (options.deliveriesCursor !== undefined) {
    params.set("deliveriesCursor", options.deliveriesCursor);
  }
  const query = params.toString();
  return messageFetch(
    url,
    `/message/api/v1/outbox/${encodeURIComponent(id)}${query === "" ? "" : `?${query}`}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isOutboxDetail,
  );
}

/** Sender-only retry for the caller's own failed fanout on an outbox message. */
export async function retryOutboxFanout(
  sessionToken: string,
  messageId: string,
): Promise<FanoutRetryResult> {
  const url = requireServiceUrl();
  const capability = await mintBox(sessionToken, "outbox", MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/outbox/${encodeURIComponent(messageId)}/fanout/retry`,
    {
      method: "POST",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isFanoutRetryResult,
  );
}

export async function getAddress(sessionToken: string): Promise<AddressState> {
  const url = requireServiceUrl();
  const capability = await mintNotifications(sessionToken, MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses",
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isAddressState,
  );
}

export interface PutAddressInput {
  address: string;
  verificationUrl: string;
}

export async function putAddress(
  sessionToken: string,
  input: PutAddressInput,
): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintNotifications(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses",
    {
      method: "PUT",
      body: { address: input.address, verificationUrl: input.verificationUrl },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function confirmAddress(
  sessionToken: string,
  token: string,
): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintNotifications(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses/confirm",
    {
      method: "POST",
      body: { token },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function deleteAddress(sessionToken: string): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintNotifications(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses",
    {
      method: "DELETE",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function getPreferences(sessionToken: string): Promise<PreferencesResult> {
  const url = requireServiceUrl();
  const capability = await mintNotifications(sessionToken, MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/preferences",
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isPreferencesResult,
  );
}

/** Full-replacement preferences write; all six fields are required. */
export async function putPreferences(
  sessionToken: string,
  preferences: NotificationPreferences,
): Promise<PreferencesResult> {
  if (!isNotificationPreferences(preferences)) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
  }
  const url = requireServiceUrl();
  const capability = await mintNotifications(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/preferences",
    {
      method: "PUT",
      body: {
        direct: preferences.direct,
        group: preferences.group,
        thread: preferences.thread,
        mutedDirect: preferences.mutedDirect,
        mutedGroup: preferences.mutedGroup,
        mutedThread: preferences.mutedThread,
      },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isPreferencesResult,
  );
}

export interface GroupListOptions {
  scope: GroupReadScope;
  limit: number;
  cursor?: string;
  includeDeleted?: boolean;
}

/** Read the signed-in user's active messaging ban and unacknowledged warnings. */
export async function getModerationStatus(sessionToken: string): Promise<ModerationStatus> {
  const url = requireServiceUrl();
  const capability = await mintModerationStatus(sessionToken, MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/moderation/status",
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isModerationStatus,
  );
}

/** Acknowledge one of the signed-in user's own active warnings. */
export async function acknowledgeModerationWarning(
  sessionToken: string,
  warningId: string,
): Promise<SuccessResult> {
  if (!isString(warningId) || warningId.length === 0) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
  }
  const url = requireServiceUrl();
  const capability = await mintModerationAcknowledge(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/moderation/warnings/${encodeURIComponent(warningId)}/acknowledge`,
    {
      method: "POST",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function listGroups(
  sessionToken: string,
  options: GroupListOptions,
): Promise<GroupList> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, options.scope, MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({ limit: String(options.limit) });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  if (options.includeDeleted !== undefined) {
    params.set("includeDeleted", options.includeDeleted ? "true" : "false");
  }
  return messageFetch(
    url,
    `/message/api/v1/groups?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isGroupList,
  );
}

export async function getGroup(
  sessionToken: string,
  scope: GroupReadScope,
  id: string,
): Promise<GroupResult> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, scope, MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(id)}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isGroupResult,
  );
}

export interface GroupCreateInput {
  label: string;
  kind: string;
  displayName: string;
  contentProtection: MessageContentProtection;
  postPolicy: string;
  memberVisibility: string;
  memberLimit: number;
  initialMembers?: string[];
  clientKey?: string;
}

export interface GroupManageGrant {
  scope: GroupManageScope;
  maxMembers: number;
}

export async function createGroup(
  sessionToken: string,
  grant: GroupManageGrant,
  input: GroupCreateInput,
): Promise<CreateGroupResult> {
  const url = requireServiceUrl();
  const capability = await mintGroupManage(sessionToken, grant, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/groups",
    {
      method: "POST",
      body: input,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isCreateGroupResult,
  );
}

export interface DirectGroupCreateInput {
  recipients: string[];
  displayName: string;
  contentProtection: MessageContentProtection;
  clientKey?: string;
}

/** Fresh direct-start group creation (N=1 or N>1; group-only). */
export async function createDirectGroup(
  sessionToken: string,
  maxRecipients: number,
  input: DirectGroupCreateInput,
): Promise<CreateGroupResult> {
  if (!Array.isArray(input.recipients) || input.recipients.length === 0) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
  }
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    "/message/api/v1/direct-groups",
    {
      method: "POST",
      body: input,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isCreateGroupResult,
  );
}

export interface GroupPatchInput {
  displayName?: string;
  postPolicy?: string;
  memberLimit?: number;
}

export async function patchGroup(
  sessionToken: string,
  grant: GroupManageGrant,
  id: string,
  input: GroupPatchInput,
): Promise<GroupResult> {
  const url = requireServiceUrl();
  const capability = await mintGroupManage(sessionToken, grant, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: input,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isGroupResult,
  );
}

export async function deleteGroup(
  sessionToken: string,
  grant: GroupManageGrant,
  id: string,
): Promise<GroupResult> {
  const url = requireServiceUrl();
  const capability = await mintGroupManage(sessionToken, grant, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isGroupResult,
  );
}

export interface GroupMemberListOptions {
  limit: number;
  cursor?: string;
}

export async function listGroupMembers(
  sessionToken: string,
  scope: GroupReadScope,
  id: string,
  options: GroupMemberListOptions,
): Promise<GroupMembersList> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, scope, MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({ limit: String(options.limit) });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(id)}/members?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isGroupMembersList,
  );
}

export interface MembershipBatchInput {
  add?: string[];
  remove?: string[];
}

export async function batchGroupMembers(
  sessionToken: string,
  grant: GroupManageGrant,
  id: string,
  input: MembershipBatchInput,
): Promise<MembershipBatchResult> {
  const url = requireServiceUrl();
  const capability = await mintGroupManage(sessionToken, grant, MESSAGE_MUTATION_TIMEOUT_MS);
  const body: Record<string, unknown> = {};
  if (input.add !== undefined) body.add = input.add;
  if (input.remove !== undefined) body.remove = input.remove;
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(id)}/members`,
    {
      method: "POST",
      body,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isMembershipBatchResult,
  );
}

export async function updateGroupMemberRole(
  sessionToken: string,
  grant: GroupManageGrant,
  id: string,
  authSub: string,
  role: GroupRole,
): Promise<GroupMemberResult> {
  const url = requireServiceUrl();
  const capability = await mintGroupManage(sessionToken, grant, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(id)}/members/${encodeURIComponent(authSub)}`,
    {
      method: "PATCH",
      body: { role },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isGroupMemberResult,
  );
}

export interface GroupMessagesOptions {
  limit: number;
  cursor?: string;
  includeContent?: boolean;
}

export async function listGroupMessages(
  sessionToken: string,
  scope: GroupReadScope,
  id: string,
  options: GroupMessagesOptions,
): Promise<GroupMessagesList> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, scope, MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({
    limit: String(options.limit),
    includeContent: options.includeContent === true ? "true" : "false",
  });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(id)}/messages?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isGroupMessagesList,
  );
}

export async function getThread(
  sessionToken: string,
  scope: GroupReadScope,
  id: string,
): Promise<ThreadResult> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, scope, MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/threads/${encodeURIComponent(id)}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isThreadResult,
  );
}

export async function listThreadMessages(
  sessionToken: string,
  scope: GroupReadScope,
  id: string,
  options: GroupMessagesOptions,
): Promise<ThreadMessagesList> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, scope, MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({
    limit: String(options.limit),
    includeContent: options.includeContent === true ? "true" : "false",
  });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/threads/${encodeURIComponent(id)}/messages?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isThreadMessagesList,
  );
}

export async function listThreadParticipants(
  sessionToken: string,
  scope: GroupReadScope,
  id: string,
  options: GroupMemberListOptions,
): Promise<ThreadParticipantsList> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, scope, MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({ limit: String(options.limit) });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/threads/${encodeURIComponent(id)}/participants?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isThreadParticipantsList,
  );
}

export async function sendGroupMessage(
  sessionToken: string,
  maxRecipients: number,
  groupId: string,
  input: MessageEnvelopeInput,
): Promise<ConversationResult> {
  const url = requireServiceUrl();
  const body = envelopeBody(input);
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(groupId)}/messages`,
    {
      method: "POST",
      body,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isGroupSnapshotConversationResult,
  );
}

export interface CreateThreadInput extends MessageEnvelopeInput {
  rootMessageId: string;
  label?: string;
  replyToMessageId?: string;
}

/** Create a thread with its first reply to an existing visible root. */
export async function createThread(
  sessionToken: string,
  maxRecipients: number,
  input: CreateThreadInput,
): Promise<ConversationResult> {
  if (!isString(input.rootMessageId) || input.rootMessageId.length === 0) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
  }
  const url = requireServiceUrl();
  const body = envelopeBody(input, {
    rootMessageId: input.rootMessageId,
    ...(input.label === undefined ? {} : { label: input.label }),
    ...(input.replyToMessageId === undefined
      ? {}
      : { replyToMessageId: input.replyToMessageId }),
  });
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    "/message/api/v1/threads",
    {
      method: "POST",
      body,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isConversationResult,
  );
}

export interface SendThreadReplyInput extends MessageEnvelopeInput {
  replyToMessageId?: string;
  recipients?: string[];
}

export async function sendThreadReply(
  sessionToken: string,
  maxRecipients: number,
  threadId: string,
  input: SendThreadReplyInput,
): Promise<ConversationResult> {
  const url = requireServiceUrl();
  const body = envelopeBody(input, {
    ...(input.replyToMessageId === undefined
      ? {}
      : { replyToMessageId: input.replyToMessageId }),
    ...(input.recipients === undefined ? {} : { recipients: input.recipients }),
  });
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/threads/${encodeURIComponent(threadId)}/messages`,
    {
      method: "POST",
      body,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isConversationResult,
  );
}

export async function createAudience(
  sessionToken: string,
  maxRecipients: number,
  input: CreateAudienceInput = {},
): Promise<CreateAudienceResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  const body = input.clientKey === undefined ? {} : { clientKey: input.clientKey };
  return messageFetch(
    url,
    "/message/api/v1/audiences",
    {
      method: "POST",
      body,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isCreateAudienceResult,
  );
}

export async function getAudience(
  sessionToken: string,
  maxRecipients: number,
  audienceId: string,
): Promise<AudienceMetadata> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_READ_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/audiences/${encodeURIComponent(audienceId)}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isAudienceMetadata,
  );
}

export async function addAudienceEntries(
  sessionToken: string,
  maxRecipients: number,
  audienceId: string,
  add: string[],
): Promise<AudienceEntriesResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/audiences/${encodeURIComponent(audienceId)}/entries`,
    {
      method: "POST",
      body: { add },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isAudienceEntriesResult,
  );
}

export async function sealAudience(
  sessionToken: string,
  maxRecipients: number,
  audienceId: string,
): Promise<AudienceMetadata> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/audiences/${encodeURIComponent(audienceId)}/seal`,
    {
      method: "POST",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isAudienceMetadata,
  );
}

export async function deleteAudience(
  sessionToken: string,
  maxRecipients: number,
  audienceId: string,
): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/audiences/${encodeURIComponent(audienceId)}`,
    {
      method: "DELETE",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function sendAudienceMessage(
  sessionToken: string,
  maxRecipients: number,
  audienceId: string,
  input: MessageEnvelopeInput,
): Promise<ConversationResult> {
  const url = requireServiceUrl();
  const body = envelopeBody(input);
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/audiences/${encodeURIComponent(audienceId)}/messages`,
    {
      method: "POST",
      body,
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isStagedAudienceConversationResult,
  );
}

export interface ListFanoutJobsOptions {
  limit?: number;
  state?: FanoutState;
  cursor?: string;
}

export async function listFanoutJobs(
  options: ListFanoutJobsOptions = {},
): Promise<FanoutJobsList> {
  const { url, token } = requireAdminConfig();
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.state !== undefined) params.set("state", options.state);
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  const query = params.toString();
  return messageFetch(
    url,
    `/message/api/v1/admin/fanout${query === "" ? "" : `?${query}`}`,
    {
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_READ_TIMEOUT_MS,
    },
    isFanoutJobsList,
  );
}

export async function getMessageStats(): Promise<MessageStats> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/stats",
    {
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_READ_TIMEOUT_MS,
    },
    isMessageStats,
  );
}

export async function getMessageSettings(): Promise<MessageSettings> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/settings",
    {
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_READ_TIMEOUT_MS,
    },
    isMessageSettings,
  );
}

export async function updateMessageSettings(
  patch: Record<string, number>,
): Promise<MessageSettingsUpdate> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/settings",
    {
      method: "PATCH",
      body: patch,
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isMessageSettingsUpdate,
  );
}

export async function runMessageGc(): Promise<GcResult> {
  const { url, token } = requireAdminConfig();
  try {
    const response = await messageFetch(
      url,
      "/message/api/v1/admin/maintenance/gc",
      {
        method: "POST",
        auth: { kind: "service", token },
        timeoutMs: MESSAGE_GC_TIMEOUT_MS,
      },
      isGcResponse,
    );
    return response.result;
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      error.source === "message" &&
      (error.timedOut || (error.status === 0 && error.code === "unavailable"))
    ) {
      throw new MessageServiceError({
        source: "message",
        status: 0,
        code: "gc_partial",
        timedOut: error.timedOut,
      });
    }
    throw error;
  }
}

function invalidModerationRequest(): MessageServiceError {
  return new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
}

function requireModerationSegment(value: unknown): string {
  if (!isString(value) || value.length === 0 || value.length > 128) {
    throw invalidModerationRequest();
  }
  return encodeURIComponent(value);
}

function moderationActorBody(actorAuthSub: string | undefined): { actorAuthSub?: string } {
  if (actorAuthSub === undefined) return {};
  if (!isString(actorAuthSub) || actorAuthSub.length === 0 || actorAuthSub.length > 128) {
    throw invalidModerationRequest();
  }
  return { actorAuthSub };
}

export async function getModerationLexicon(): Promise<ModerationLexicon> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/moderation/lexicon",
    { auth: { kind: "service", token }, timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isModerationLexicon,
  );
}

export async function replaceModerationLexicon(
  input: ReplaceModerationLexiconInput,
): Promise<ModerationLexicon> {
  if (
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 1 ||
    !Array.isArray(input.terms) ||
    input.terms.length > MESSAGE_MODERATION_MAX_LEXICON_TERMS ||
    !input.terms.every(isString)
  ) {
    throw invalidModerationRequest();
  }
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/moderation/lexicon",
    {
      method: "PUT",
      body: {
        expectedRevision: input.expectedRevision,
        terms: [...input.terms],
        ...moderationActorBody(input.actorAuthSub),
      },
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isModerationLexicon,
  );
}

export async function getModerationUser(authSub: string): Promise<ModerationUserDetail> {
  const segment = requireModerationSegment(authSub);
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    `/message/api/v1/admin/moderation/users/${segment}`,
    { auth: { kind: "service", token }, timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isModerationUserDetail,
  );
}

export async function getModerationSummaries(
  authSubs: string[],
): Promise<ModerationSummaries> {
  if (
    !Array.isArray(authSubs) ||
    authSubs.length > MESSAGE_MODERATION_MAX_SUMMARIES ||
    !authSubs.every((authSub) => isString(authSub) && authSub.length > 0 && authSub.length <= 128)
  ) {
    throw invalidModerationRequest();
  }
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/moderation/users/summaries",
    {
      method: "POST",
      body: { authSubs },
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_READ_TIMEOUT_MS,
    },
    isModerationSummaries,
  );
}

const MODERATION_BAN_STATUSES: readonly ModerationBanStatus[] = ["any", "active", "none"];
const MODERATION_WARNING_STATUSES: readonly ModerationWarningStatus[] = [
  "any",
  "active",
  "none",
];
const MODERATION_DIRECTORY_SORTS: readonly ModerationDirectorySort[] = [
  "last_warning",
  "total_warnings",
  "unacknowledged_warnings",
  "last_ban",
  "ban_expiry",
];
const MODERATION_DIRECTORY_DIRECTIONS: readonly ModerationDirectoryDirection[] = ["asc", "desc"];

function validDirectoryBanStatus(value: unknown): value is ModerationBanStatus {
  return isString(value) && (MODERATION_BAN_STATUSES as readonly string[]).includes(value);
}

function validDirectoryWarningStatus(value: unknown): value is ModerationWarningStatus {
  return isString(value) && (MODERATION_WARNING_STATUSES as readonly string[]).includes(value);
}

function validDirectorySort(value: unknown): value is ModerationDirectorySort {
  return isString(value) && (MODERATION_DIRECTORY_SORTS as readonly string[]).includes(value);
}

function validDirectoryDirection(value: unknown): value is ModerationDirectoryDirection {
  return (
    isString(value) && (MODERATION_DIRECTORY_DIRECTIONS as readonly string[]).includes(value)
  );
}

export async function getModerationDirectory(
  query: ModerationDirectoryQuery = {},
): Promise<ModerationDirectoryPage> {
  const body: Record<string, unknown> = {};
  if (query.authSubs !== undefined) {
    if (
      !Array.isArray(query.authSubs) ||
      query.authSubs.length > MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS ||
      !query.authSubs.every(
        (authSub) => isString(authSub) && authSub.length > 0 && authSub.length <= 128,
      ) ||
      new Set(query.authSubs).size !== query.authSubs.length
    ) {
      throw invalidModerationRequest();
    }
    body.authSubs = [...query.authSubs];
  }
  if (query.limit !== undefined) {
    if (
      !Number.isInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > MESSAGE_MODERATION_MAX_DIRECTORY_LIMIT
    ) {
      throw invalidModerationRequest();
    }
    body.limit = query.limit;
  }
  if (query.offset !== undefined) {
    if (
      !Number.isInteger(query.offset) ||
      query.offset < 0 ||
      query.offset > MESSAGE_MODERATION_MAX_DIRECTORY_OFFSET
    ) {
      throw invalidModerationRequest();
    }
    body.offset = query.offset;
  }
  if (query.banStatus !== undefined) {
    if (!validDirectoryBanStatus(query.banStatus)) throw invalidModerationRequest();
    body.banStatus = query.banStatus;
  }
  if (query.warningStatus !== undefined) {
    if (!validDirectoryWarningStatus(query.warningStatus)) throw invalidModerationRequest();
    body.warningStatus = query.warningStatus;
  }
  if (query.minWarnings !== undefined) {
    if (
      !Number.isInteger(query.minWarnings) ||
      query.minWarnings < 0 ||
      query.minWarnings > MESSAGE_MODERATION_MAX_DIRECTORY_MIN_WARNINGS
    ) {
      throw invalidModerationRequest();
    }
    body.minWarnings = query.minWarnings;
  }
  if (query.sort !== undefined) {
    if (!validDirectorySort(query.sort)) throw invalidModerationRequest();
    body.sort = query.sort;
  }
  if (query.direction !== undefined) {
    if (!validDirectoryDirection(query.direction)) throw invalidModerationRequest();
    body.direction = query.direction;
  }
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/moderation/directory",
    {
      method: "POST",
      body,
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_READ_TIMEOUT_MS,
    },
    isModerationDirectoryPage,
  );
}

export async function createModerationWarning(
  authSub: string,
  input: CreateModerationWarningInput,
): Promise<ModerationWarningResult> {
  if (!isString(input.reason)) throw invalidModerationRequest();
  const segment = requireModerationSegment(authSub);
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    `/message/api/v1/admin/moderation/users/${segment}/warnings`,
    {
      method: "POST",
      body: { reason: input.reason, ...moderationActorBody(input.actorAuthSub) },
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isModerationWarningResult,
  );
}

export async function revokeModerationWarning(
  authSub: string,
  warningId: string,
  input: ModerationActorInput = {},
): Promise<ModerationWarningResult> {
  const userSegment = requireModerationSegment(authSub);
  const warningSegment = requireModerationSegment(warningId);
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    `/message/api/v1/admin/moderation/users/${userSegment}/warnings/${warningSegment}/revoke`,
    {
      method: "POST",
      body: moderationActorBody(input.actorAuthSub),
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isModerationWarningResult,
  );
}

export async function banUserFromMessaging(
  authSub: string,
  input: BanUserFromMessagingInput,
): Promise<ModerationBanResult> {
  if (
    !Number.isInteger(input.durationSeconds) ||
    input.durationSeconds < 1 ||
    input.durationSeconds > MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS ||
    (input.reason !== undefined && !isString(input.reason))
  ) {
    throw invalidModerationRequest();
  }
  const segment = requireModerationSegment(authSub);
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    `/message/api/v1/admin/moderation/users/${segment}/ban`,
    {
      method: "POST",
      body: {
        durationSeconds: input.durationSeconds,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...moderationActorBody(input.actorAuthSub),
      },
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isModerationBanResult,
  );
}

export async function unbanUserFromMessaging(
  authSub: string,
  input: ModerationActorInput = {},
): Promise<SuccessResult> {
  const segment = requireModerationSegment(authSub);
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    `/message/api/v1/admin/moderation/users/${segment}/unban`,
    {
      method: "POST",
      body: moderationActorBody(input.actorAuthSub),
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function listModerationEvents(
  options: ListModerationEventsOptions = {},
): Promise<ModerationEventsList> {
  if (
    options.limit !== undefined &&
    (!Number.isInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > MESSAGE_MODERATION_MAX_EVENT_PAGE)
  ) {
    throw invalidModerationRequest();
  }
  if (options.cursor !== undefined && !isString(options.cursor)) {
    throw invalidModerationRequest();
  }
  const { url, token } = requireAdminConfig();
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  const query = params.toString();
  return messageFetch(
    url,
    `/message/api/v1/admin/moderation/events${query === "" ? "" : `?${query}`}`,
    { auth: { kind: "service", token }, timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isModerationEventsList,
  );
}

/** Log only operation + sanitized metadata; never bodies, tokens, or content. */
export function logMessageFailure(operation: string, error: unknown): void {
  if (error instanceof MessageServiceError) {
    console.warn(
      `[server] ${operation} failed: source=${error.source} status=${error.status} code=${error.code}`,
    );
    return;
  }
  const name = error instanceof Error ? error.name : "UnknownError";
  console.warn(`[server] ${operation} failed: ${name}`);
}

// Keep errors module-internal helper available for action callers.
void validateWrapFields;
