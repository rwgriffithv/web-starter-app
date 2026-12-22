import { AuthServiceError } from "./auth-client";
import {
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isNullableString,
  isRecord,
  isString,
} from "./guards";
import {
  MessageCapabilityError,
  mintMessageAddressCapability,
  mintMessageGroupManageCapability,
  mintMessageGroupReadCapability,
  mintMessageReadCapability,
  mintMessageSendCapability,
} from "./message-capabilities";

/** Interactive reads (lists, details, address, admin stats/settings). */
export const MESSAGE_READ_TIMEOUT_MS = 3_000;

/** Ordinary mutations (send, inbox transitions, address/preferences). */
export const MESSAGE_MUTATION_TIMEOUT_MS = 10_000;

/** Below the message server's 15 s WriteTimeout; a timed-out GC may be partial. */
export const MESSAGE_GC_TIMEOUT_MS = 12_000;

export type MessageErrorSource = "auth" | "message" | "config";

export interface MessageServiceErrorInit {
  source: MessageErrorSource;
  status?: number;
  code: string;
  retryAfterSeconds?: number;
  timedOut?: boolean;
}

const SAFE_CODE = /^[a-z0-9_]+$/;

/**
 * The single normalized error exposed to message pages and actions. It never
 * carries a response body, token, address, subject, or message content.
 */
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
export type EmailJobState = "pending" | "sending" | "sent" | "failed" | "skipped";

export interface Message {
  id: string;
  sourceApp: string;
  senderPrincipal: string;
  senderAuthSub?: string;
  senderKind: MessageSenderKind;
  kind: string;
  subject: string;
  body: string;
  data?: unknown;
  actionUrl?: string;
  sourceRef?: string;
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

export interface EmailJob {
  id: string;
  purpose: string;
  authSub: string;
  deliveryId?: string;
  state: EmailJobState;
  skipReason?: string;
  attempts: number;
  nextAttemptAt?: number;
  leasedUntil?: number;
  sentAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SendResult {
  message: Message;
  deliveries: Delivery[];
  idempotentReplay: boolean;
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

export type GroupKind = "list" | "room";
export type PostPolicy = "members" | "owners";
export type MemberVisibility = "members" | "owners";
export type GroupRole = "owner" | "member";
export type GroupManageScope = "owned" | "all";
export type GroupReadScope = "member" | "all";
export type FanoutState = "pending" | "sending" | "complete" | "failed";
export type AudienceKind = "group" | "explicit";
export type AudienceState = "collecting" | "sealed" | "sent";

export interface MessageGroup {
  id: string;
  label: string;
  kind: GroupKind;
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
  rootMessageId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ThreadSummary {
  id: string;
  label?: string;
  rootMessageId?: string;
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
  /**
   * Standalone threads only: whether the caller is in the participant set.
   * Group-bound threads omit it because reply eligibility follows group
   * membership and posting policy instead.
   */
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

export interface EmailJobSummary {
  pending: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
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
  emailJobs: EmailJob[];
  group?: GroupRef;
  thread?: ThreadSummary;
  fanout?: OutboxFanout;
  recipientLimit: number;
  deliverySummary?: DeliverySummary;
  emailJobSummary?: EmailJobSummary;
  nextDeliveriesCursor?: string;
  nextEmailJobsCursor?: string;
  deliveriesHasMore: boolean;
  emailJobsHasMore: boolean;
}

export interface DeliveryUpdate {
  delivery: Delivery;
}

export interface AddressState {
  address: string | null;
  verified: boolean;
  forwardToEmail: boolean;
}

export interface PreferencesResult {
  success: boolean;
  forwardToEmail: boolean;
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

export function isMessage(value: unknown): value is Message {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) ||
    !isString(value.sourceApp) ||
    !isString(value.senderPrincipal) ||
    !optionalString(value.senderAuthSub) ||
    (value.senderKind !== "user" && value.senderKind !== "service") ||
    !isString(value.kind) ||
    !isString(value.subject) ||
    !isString(value.body) ||
    !optionalString(value.actionUrl) ||
    !optionalString(value.sourceRef) ||
    !isString(value.idempotencyKey) ||
    !isFiniteNumber(value.createdAt) ||
    !optionalString(value.groupId) ||
    !optionalString(value.threadId) ||
    !optionalString(value.replyToMessageId)
  ) {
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

const EMAIL_JOB_STATES: readonly EmailJobState[] = [
  "pending",
  "sending",
  "sent",
  "failed",
  "skipped",
];

export function isEmailJob(value: unknown): value is EmailJob {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.purpose) &&
    isString(value.authSub) &&
    optionalString(value.deliveryId) &&
    isString(value.state) &&
    EMAIL_JOB_STATES.includes(value.state as EmailJobState) &&
    optionalString(value.skipReason) &&
    isInteger(value.attempts) &&
    optionalInteger(value.nextAttemptAt) &&
    optionalInteger(value.leasedUntil) &&
    optionalInteger(value.sentAt) &&
    optionalString(value.lastError) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

export function isSendResult(value: unknown): value is SendResult {
  return (
    isRecord(value) &&
    isMessage(value.message) &&
    isArrayOf(value.deliveries, isDelivery) &&
    isBoolean(value.idempotentReplay)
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
  return value === "list" || value === "room";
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
    value === "pending" || value === "sending" || value === "complete" || value === "failed"
  );
}

function isAudienceState(value: unknown): value is AudienceState {
  return value === "collecting" || value === "sealed" || value === "sent";
}

function isNonNegativeInteger(value: unknown): value is number {
  return isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return isInteger(value) && value >= 1;
}

function isExplicitAudienceMetadata(value: unknown): value is AudienceMetadata {
  if (!isRecord(value)) return false;
  if (
    value.kind !== "explicit" ||
    !isString(value.id) ||
    !isAudienceState(value.state) ||
    !isNonNegativeInteger(value.entryCount) ||
    !isFiniteNumber(value.createdAt) ||
    value.groupId !== undefined ||
    value.membershipVersion !== undefined
  ) {
    return false;
  }
  if (value.state === "collecting") {
    return (
      value.targetCount === undefined &&
      value.sealedAt === undefined &&
      value.sentAt === undefined &&
      value.messageId === undefined
    );
  }
  if (!isNonNegativeInteger(value.targetCount) || !isInteger(value.sealedAt)) {
    return false;
  }
  if (value.state === "sealed") {
    return value.sentAt === undefined && value.messageId === undefined;
  }
  return (
    isPositiveInteger(value.targetCount) &&
    isInteger(value.sentAt) &&
    optionalString(value.messageId)
  );
}

function isGroupAudienceMetadata(value: unknown): value is AudienceMetadata {
  if (!isRecord(value)) return false;
  return (
    value.kind === "group" &&
    value.state === "sent" &&
    isString(value.id) &&
    isString(value.groupId) &&
    isPositiveInteger(value.membershipVersion) &&
    isPositiveInteger(value.targetCount) &&
    isFiniteNumber(value.createdAt) &&
    isInteger(value.sealedAt) &&
    isInteger(value.sentAt) &&
    optionalString(value.messageId) &&
    value.entryCount === undefined
  );
}

export function isAudienceMetadata(value: unknown): value is AudienceMetadata {
  return isExplicitAudienceMetadata(value) || isGroupAudienceMetadata(value);
}

export function isCreateAudienceResult(value: unknown): value is CreateAudienceResult {
  return (
    isRecord(value) &&
    isExplicitAudienceMetadata(value.audience) &&
    isBoolean(value.created)
  );
}

export function isAudienceEntriesResult(value: unknown): value is AudienceEntriesResult {
  return (
    isRecord(value) &&
    isNonNegativeInteger(value.added) &&
    isNonNegativeInteger(value.unchanged) &&
    isNonNegativeInteger(value.entryCount)
  );
}

export function isGroupRef(value: unknown): value is GroupRef {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.label) &&
    isGroupKind(value.kind) &&
    isPostPolicy(value.postPolicy) &&
    isMemberVisibility(value.memberVisibility)
  );
}

export function isMessageGroup(value: unknown): value is MessageGroup {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isString(value.label) &&
    isGroupKind(value.kind) &&
    isPostPolicy(value.postPolicy) &&
    isMemberVisibility(value.memberVisibility) &&
    isInteger(value.memberLimit) &&
    (value.memberCount === undefined || isInteger(value.memberCount)) &&
    isInteger(value.membershipVersion) &&
    (value.role === null || isGroupRole(value.role)) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    optionalInteger(value.deletedAt)
  );
}

export function isGroupMember(value: unknown): value is GroupMember {
  return (
    isRecord(value) &&
    isString(value.authSub) &&
    isGroupRole(value.role) &&
    isFiniteNumber(value.addedAt)
  );
}

export function isThread(value: unknown): value is Thread {
  return (
    isRecord(value) &&
    isString(value.id) &&
    optionalString(value.groupId) &&
    optionalString(value.label) &&
    optionalString(value.rootMessageId) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

export function isThreadSummary(value: unknown): value is ThreadSummary {
  return (
    isRecord(value) &&
    isString(value.id) &&
    optionalString(value.label) &&
    optionalString(value.rootMessageId)
  );
}

export function isDeliveryProjection(value: unknown): value is DeliveryProjection {
  return (
    isRecord(value) &&
    isString(value.id) &&
    (value.state === "unread" || value.state === "read" || value.state === "archived") &&
    optionalInteger(value.readAt) &&
    optionalInteger(value.archivedAt) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

export function isMessageListItem(value: unknown): value is MessageListItem {
  return (
    isRecord(value) &&
    isMessage(value.message) &&
    (value.delivery === undefined || isDeliveryProjection(value.delivery)) &&
    (value.thread === undefined || isThreadSummary(value.thread))
  );
}

export function isGroupList(value: unknown): value is GroupList {
  return (
    isRecord(value) &&
    isArrayOf(value.groups, isMessageGroup) &&
    optionalString(value.nextCursor)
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
    optionalString(value.nextCursor)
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
    optionalString(value.nextCursor)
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
    optionalString(value.nextCursor)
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
    optionalString(value.nextCursor)
  );
}

function isFanoutAudienceShape(value: Record<string, unknown>): boolean {
  if (value.audienceKind === "group") {
    return isString(value.groupId) && isInteger(value.membershipVersion);
  }
  if (value.audienceKind === "explicit") {
    return value.groupId === undefined && value.membershipVersion === undefined;
  }
  return false;
}

export function isFanoutView(value: unknown): value is FanoutView {
  return (
    isRecord(value) &&
    isFanoutState(value.state) &&
    isFanoutAudienceShape(value) &&
    isNonNegativeInteger(value.recipientLimit) &&
    isNonNegativeInteger(value.targetCount) &&
    isNonNegativeInteger(value.deliveredCount) &&
    isNonNegativeInteger(value.attempts)
  );
}

export function isConversationResult(value: unknown): value is ConversationResult {
  return (
    isRecord(value) &&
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

export function isGroupSnapshotConversationResult(
  value: unknown,
): value is ConversationResult {
  return (
    isAsyncConversationResult(value) &&
    value.fanout?.audienceKind === "group"
  );
}

export function isStagedAudienceConversationResult(
  value: unknown,
): value is ConversationResult {
  return (
    isAsyncConversationResult(value) &&
    value.fanout?.audienceKind === "explicit"
  );
}

export function isOutboxFanout(value: unknown): value is OutboxFanout {
  return (
    isRecord(value) &&
    isFanoutState(value.state) &&
    isFanoutAudienceShape(value) &&
    isNonNegativeInteger(value.recipientLimit) &&
    isNonNegativeInteger(value.targetCount) &&
    isNonNegativeInteger(value.deliveredCount) &&
    isNonNegativeInteger(value.attempts) &&
    optionalString(value.lastError) &&
    optionalInteger(value.failedAt)
  );
}

export function isDeliverySummary(value: unknown): value is DeliverySummary {
  return (
    isRecord(value) &&
    isNonNegativeInteger(value.unread) &&
    isNonNegativeInteger(value.read) &&
    isNonNegativeInteger(value.archived) &&
    isNonNegativeInteger(value.deleted) &&
    isNonNegativeInteger(value.total)
  );
}

export function isEmailJobSummary(value: unknown): value is EmailJobSummary {
  return (
    isRecord(value) &&
    isNonNegativeInteger(value.pending) &&
    isNonNegativeInteger(value.sending) &&
    isNonNegativeInteger(value.sent) &&
    isNonNegativeInteger(value.failed) &&
    isNonNegativeInteger(value.skipped) &&
    isNonNegativeInteger(value.total)
  );
}

export function isFanoutAdminJob(value: unknown): value is FanoutAdminJob {
  return (
    isRecord(value) &&
    isString(value.messageId) &&
    isFanoutAudienceShape(value) &&
    isFanoutState(value.state) &&
    isNonNegativeInteger(value.targetCount) &&
    isNonNegativeInteger(value.deliveredCount) &&
    isNonNegativeInteger(value.attempts) &&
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
    optionalString(value.nextCursor)
  );
}

export function isFanoutRetryResult(value: unknown): value is FanoutRetryResult {
  return isRecord(value) && isBoolean(value.success) && isFanoutAdminJob(value.job);
}

export function isOutboxDetail(value: unknown): value is OutboxDetail {
  return (
    isRecord(value) &&
    isMessage(value.message) &&
    isArrayOf(value.deliveries, isDelivery) &&
    isArrayOf(value.emailJobs, isEmailJob) &&
    (value.group === undefined || isGroupRef(value.group)) &&
    (value.thread === undefined || isThreadSummary(value.thread)) &&
    (value.fanout === undefined || isOutboxFanout(value.fanout)) &&
    isInteger(value.recipientLimit) &&
    (value.deliverySummary === undefined || isDeliverySummary(value.deliverySummary)) &&
    (value.emailJobSummary === undefined || isEmailJobSummary(value.emailJobSummary)) &&
    optionalString(value.nextDeliveriesCursor) &&
    optionalString(value.nextEmailJobsCursor) &&
    isBoolean(value.deliveriesHasMore) &&
    isBoolean(value.emailJobsHasMore)
  );
}

function isDeliveryUpdate(value: unknown): value is DeliveryUpdate {
  return isRecord(value) && isDelivery(value.delivery);
}

export function isAddressState(value: unknown): value is AddressState {
  return (
    isRecord(value) &&
    isNullableString(value.address) &&
    isBoolean(value.verified) &&
    isBoolean(value.forwardToEmail)
  );
}

function isPreferencesResult(value: unknown): value is PreferencesResult {
  return (
    isRecord(value) &&
    isBoolean(value.success) &&
    isBoolean(value.forwardToEmail)
  );
}

function isSuccessResult(value: unknown): value is SuccessResult {
  return isRecord(value) && isBoolean(value.success);
}

function isMessageSettingDefinition(value: unknown): value is MessageSettingDefinition {
  if (!isRecord(value)) return false;
  return (
    isString(value.key) &&
    isString(value.label) &&
    isInteger(value.default) &&
    isInteger(value.min) &&
    isInteger(value.max) &&
    (value.unit === undefined || isString(value.unit))
  );
}

export function isMessageSettings(value: unknown): value is MessageSettings {
  return (
    isRecord(value) &&
    isIntegerRecord(value.settings) &&
    isArrayOf(value.definitions, isMessageSettingDefinition)
  );
}

function isMessageSettingsUpdate(value: unknown): value is MessageSettingsUpdate {
  return isRecord(value) && isIntegerRecord(value.settings);
}

export function isMessageStats(value: unknown): value is MessageStats {
  if (!isRecord(value)) return false;
  const counters = value.counters;
  const storage = value.storage;
  const emailJobs = value.emailJobs;
  if (!isRecord(counters) || !isRecord(storage) || !isRecord(emailJobs)) return false;
  return (
    isFiniteNumber(value.uptimeSeconds) &&
    isFiniteNumber(counters.requests) &&
    isFiniteNumber(counters.rateLimited) &&
    isFiniteNumber(storage.messages) &&
    isFiniteNumber(storage.deliveries) &&
    isFiniteNumber(storage.unread) &&
    isFiniteNumber(storage.read) &&
    isFiniteNumber(storage.archived) &&
    isFiniteNumber(storage.softDeleted) &&
    isFiniteNumber(storage.addresses) &&
    isFiniteNumber(storage.tombstones) &&
    isFiniteNumber(storage.preferences) &&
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
    isInteger(value.verificationHashesCleared)
  );
}

export function isGcResponse(value: unknown): value is GcResponse {
  return isRecord(value) && isGcResult(value.result);
}

function configuredServiceUrl(): string | null {
  const value = process.env.MESSAGE_SERVICE_URL?.trim();
  return value ? value : null;
}

function configuredServiceToken(): string | null {
  const value = process.env.MESSAGE_API_TOKEN?.trim();
  return value ? value : null;
}

/** User routes need only the service URL; admin routes also need the token. */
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
      // Keep the status-derived code when the error body cannot be read.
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
    // A mid-body transport failure is a transport error (relevant to GC).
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

function authMessageError(
  status: number,
  code: string,
): MessageServiceError {
  return new MessageServiceError({ source: "auth", status, code });
}

/**
 * Normalize AuthServiceError by credential/operation so a contract drift or a
 * management lookup failure is never reported as an expired user session.
 */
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

async function mintRead(
  sessionToken: string,
  box: "inbox" | "outbox",
  timeoutMs: number,
): Promise<string> {
  try {
    const capability = await mintMessageReadCapability(sessionToken, box, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintSend(sessionToken: string, timeoutMs: number, maxRecipients = 1): Promise<string> {
  try {
    const capability = await mintMessageSendCapability(
      sessionToken,
      maxRecipients,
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
  grant: { scope: "owned" | "all"; maxMembers: number },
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

async function mintAddress(sessionToken: string, timeoutMs: number): Promise<string> {
  try {
    const capability = await mintMessageAddressCapability(sessionToken, { timeoutMs });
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

export interface ListInboxOptions {
  state: "active" | "archived";
  limit: number;
  cursor?: string;
}

export async function listInbox(
  sessionToken: string,
  options: ListInboxOptions,
): Promise<InboxList> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({
    state: options.state,
    limit: String(options.limit),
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
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_READ_TIMEOUT_MS);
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
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_MUTATION_TIMEOUT_MS);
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
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_MUTATION_TIMEOUT_MS);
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
}

export async function listOutbox(
  sessionToken: string,
  options: ListOutboxOptions,
): Promise<OutboxList> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "outbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({ limit: String(options.limit) });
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
  emailJobsLimit?: number;
  emailJobsCursor?: string;
}

export async function getOutboxItem(
  sessionToken: string,
  id: string,
  options: OutboxDetailOptions = {},
): Promise<OutboxDetail> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "outbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams();
  if (options.deliveriesLimit !== undefined) {
    params.set("deliveriesLimit", String(options.deliveriesLimit));
  }
  if (options.deliveriesCursor !== undefined) {
    params.set("deliveriesCursor", options.deliveriesCursor);
  }
  if (options.emailJobsLimit !== undefined) {
    params.set("emailJobsLimit", String(options.emailJobsLimit));
  }
  if (options.emailJobsCursor !== undefined) {
    params.set("emailJobsCursor", options.emailJobsCursor);
  }
  const query = params.toString();
  return messageFetch(
    url,
    `/message/api/v1/outbox/${encodeURIComponent(id)}${query === "" ? "" : `?${query}`}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isOutboxDetail,
  );
}

export interface SendMessageInput {
  subject: string;
  body: string;
  idempotencyKey: string;
  forwardToEmail: boolean;
}

/**
 * Send one point-to-point message from the signed-in human (including admins).
 * `sourceApp` is never sent: the service derives it from the capability.
 */
export async function sendMessage(
  sessionToken: string,
  recipientSub: string,
  input: SendMessageInput,
): Promise<SendResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/messages",
    {
      method: "POST",
      body: {
        recipients: [recipientSub],
        kind: "demo_note",
        subject: input.subject,
        body: input.body,
        idempotencyKey: input.idempotencyKey,
        forwardToEmail: input.forwardToEmail,
      },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSendResult,
  );
}

export async function getAddress(sessionToken: string): Promise<AddressState> {
  const url = requireServiceUrl();
  const capability = await mintAddress(sessionToken, MESSAGE_READ_TIMEOUT_MS);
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
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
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
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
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
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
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

export async function setForwarding(
  sessionToken: string,
  forwardToEmail: boolean,
): Promise<PreferencesResult> {
  const url = requireServiceUrl();
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/preferences",
    {
      method: "PATCH",
      body: { forwardToEmail },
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
  postPolicy: string;
  memberVisibility: string;
  memberLimit: number;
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

export interface GroupPatchInput {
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
}

export async function listGroupMessages(
  sessionToken: string,
  scope: GroupReadScope,
  id: string,
  options: GroupMessagesOptions,
): Promise<GroupMessagesList> {
  const url = requireServiceUrl();
  const capability = await mintGroupRead(sessionToken, scope, MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({ limit: String(options.limit) });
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
  const params = new URLSearchParams({ limit: String(options.limit) });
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

export interface ConversationContentInput {
  kind: string;
  subject: string;
  body: string;
  data?: unknown;
  actionUrl?: string;
  sourceRef?: string;
  idempotencyKey: string;
  forwardToEmail: boolean;
}

function conversationBody(input: ConversationContentInput, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...extra,
    kind: input.kind,
    subject: input.subject,
    body: input.body,
    ...(input.data === undefined ? {} : { data: input.data }),
    ...(input.actionUrl === undefined ? {} : { actionUrl: input.actionUrl }),
    ...(input.sourceRef === undefined ? {} : { sourceRef: input.sourceRef }),
    idempotencyKey: input.idempotencyKey,
    forwardToEmail: input.forwardToEmail,
  };
}

export interface SendGroupSnapshotMessageInput extends ConversationContentInput {
  threadLabel?: string;
}

function clientInvalidRequest(): MessageServiceError {
  return new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
}

export async function sendGroupSnapshotMessage(
  sessionToken: string,
  maxRecipients: number,
  groupId: string,
  input: SendGroupSnapshotMessageInput,
): Promise<ConversationResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/groups/${encodeURIComponent(groupId)}/messages`,
    {
      method: "POST",
      body: conversationBody(input, {
        ...(input.threadLabel === undefined ? {} : { threadLabel: input.threadLabel }),
      }),
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isGroupSnapshotConversationResult,
  );
}

export interface CreateThreadInput extends ConversationContentInput {
  rootMessageId?: string;
  label?: string;
  recipients?: string[];
}

async function createThreadRequest(
  sessionToken: string,
  maxRecipients: number,
  input: CreateThreadInput,
  guard: (value: unknown) => value is ConversationResult,
): Promise<ConversationResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    "/message/api/v1/threads",
    {
      method: "POST",
      body: conversationBody(input, {
        ...(input.rootMessageId === undefined ? {} : { rootMessageId: input.rootMessageId }),
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.recipients === undefined ? {} : { recipients: input.recipients }),
      }),
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    guard,
  );
}

/** Immediate standalone thread create or standalone root-message attach. */
export async function createStandaloneThread(
  sessionToken: string,
  maxRecipients: number,
  input: CreateThreadInput,
): Promise<ConversationResult> {
  if (input.recipients !== undefined && input.recipients.length === 0) {
    throw clientInvalidRequest();
  }
  if (input.rootMessageId === undefined && input.recipients === undefined) {
    throw clientInvalidRequest();
  }
  return createThreadRequest(sessionToken, maxRecipients, input, isImmediateConversationResult);
}

/** Async group-snapshot thread root attach (group-bound, recipients omitted). */
export async function createGroupThreadSnapshot(
  sessionToken: string,
  maxRecipients: number,
  input: CreateThreadInput,
): Promise<ConversationResult> {
  if (input.rootMessageId === undefined || input.recipients !== undefined) {
    throw clientInvalidRequest();
  }
  return createThreadRequest(sessionToken, maxRecipients, input, isGroupSnapshotConversationResult);
}

/** Immediate group-thread root attach to selected active members for this message only. */
export async function createGroupThreadSelectedSubset(
  sessionToken: string,
  maxRecipients: number,
  input: CreateThreadInput,
): Promise<ConversationResult> {
  if (
    input.rootMessageId === undefined ||
    input.recipients === undefined ||
    input.recipients.length === 0
  ) {
    throw clientInvalidRequest();
  }
  return createThreadRequest(sessionToken, maxRecipients, input, isImmediateConversationResult);
}

export interface SendThreadReplyInput extends ConversationContentInput {
  replyToMessageId?: string;
  recipients?: string[];
}

async function sendThreadReplyRequest(
  sessionToken: string,
  maxRecipients: number,
  threadId: string,
  input: SendThreadReplyInput,
  guard: (value: unknown) => value is ConversationResult,
): Promise<ConversationResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/threads/${encodeURIComponent(threadId)}/messages`,
    {
      method: "POST",
      body: conversationBody(input, {
        ...(input.replyToMessageId === undefined
          ? {}
          : { replyToMessageId: input.replyToMessageId }),
        ...(input.recipients === undefined ? {} : { recipients: input.recipients }),
      }),
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    guard,
  );
}

/** Immediate standalone thread reply; supplied recipients extend thread participants. */
export async function sendStandaloneThreadReply(
  sessionToken: string,
  maxRecipients: number,
  threadId: string,
  input: SendThreadReplyInput,
): Promise<ConversationResult> {
  if (input.recipients !== undefined && input.recipients.length === 0) {
    throw clientInvalidRequest();
  }
  return sendThreadReplyRequest(
    sessionToken,
    maxRecipients,
    threadId,
    input,
    isImmediateConversationResult,
  );
}

/** Immediate group-thread reply to selected active members for this message only. */
export async function sendGroupThreadSelectedSubset(
  sessionToken: string,
  maxRecipients: number,
  threadId: string,
  input: SendThreadReplyInput,
): Promise<ConversationResult> {
  if (input.recipients === undefined || input.recipients.length === 0) {
    throw clientInvalidRequest();
  }
  return sendThreadReplyRequest(
    sessionToken,
    maxRecipients,
    threadId,
    input,
    isImmediateConversationResult,
  );
}

/** Async group-snapshot group-thread reply (recipients omitted). */
export async function sendGroupThreadSnapshotReply(
  sessionToken: string,
  maxRecipients: number,
  threadId: string,
  input: SendThreadReplyInput,
): Promise<ConversationResult> {
  if (input.recipients !== undefined) {
    throw clientInvalidRequest();
  }
  return sendThreadReplyRequest(
    sessionToken,
    maxRecipients,
    threadId,
    input,
    isGroupSnapshotConversationResult,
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
  input: ConversationContentInput,
): Promise<ConversationResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS, maxRecipients);
  return messageFetch(
    url,
    `/message/api/v1/audiences/${encodeURIComponent(audienceId)}/messages`,
    {
      method: "POST",
      body: conversationBody(input),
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

export async function retryFanoutJob(messageId: string): Promise<FanoutRetryResult> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    `/message/api/v1/admin/fanout/${encodeURIComponent(messageId)}/retry`,
    {
      method: "POST",
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isFanoutRetryResult,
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
