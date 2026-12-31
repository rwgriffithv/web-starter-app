import type {
  MessageContentProtection,
  MessageStructuredPayload,
  MessageWrapFields,
} from "@/lib/message-crypto-protocol";

export type { MessageContentProtection, MessageStructuredPayload, MessageWrapFields };

export type MessageSenderKind = "user" | "service";
export type DeliveryState = "unread" | "read" | "archived";

export interface Message {
  id: string;
  sourceApp: string;
  senderPrincipal: string;
  senderAuthSub?: string;
  senderKind: MessageSenderKind;
  contentProtection: MessageContentProtection;
  contentEnvelope?: string;
  notificationPath?: string;
  idempotencyKey?: string;
  createdAt: number;
  groupId?: string;
  threadId?: string;
  replyToMessageId?: string;
  /** Optional server-decoded managed/plaintext payload (never used for E2EE). */
  decoded?: MessageStructuredPayload;
  /** Optional pre-resolved sender presentation fields from the BFF. */
  senderLabel?: string;
  senderAdmin?: boolean;
  senderUsername?: string;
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

export type PostPolicy = "members" | "owners";
export type MemberVisibility = "members" | "owners";
export type GroupRole = "owner" | "member";
export type GroupAccessMode = "owner" | "member" | "admin_read_only" | "none";
export type FanoutState = "pending" | "sending" | "complete" | "failed";
export type AudienceKind = "group" | "explicit";

export interface MessageGroup {
  id: string;
  label: string;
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
  displayName: string;
  contentProtection: MessageContentProtection;
  postPolicy: PostPolicy;
  memberVisibility: MemberVisibility;
}

export interface GroupMember {
  authSub: string;
  role: GroupRole;
  addedAt: number;
  /** Optional pre-resolved labels from the BFF. */
  label?: string;
  displayLabel?: string;
  admin?: boolean;
  username?: string;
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
  unread?: number;
  read?: number;
  archived?: number;
  deleted?: number;
  total: number;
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

export interface MessageGroupLabelConfig {
  label: string;
  displayName: string;
  postPolicy: PostPolicy;
  memberVisibility: MemberVisibility;
  createPolicy: "admin" | "users";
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

export interface UserLabelEntry {
  label: string;
  admin: boolean;
  canReply: boolean;
  username?: string;
}

export type UserLabelMap = Record<string, UserLabelEntry>;

export type MuteCategory = "direct" | "group" | "thread";

export interface MuteCandidateView {
  index: number;
  authSub?: string;
  label: string;
  username?: string;
}

export interface MutedSenderView {
  index: number;
  authSub: string;
  label: string;
  username?: string;
}

export interface CryptoBackupView {
  identityFingerprint: string;
  suite: string;
  kdf: string;
  kdfIterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
  version: number;
}

export interface CryptoIdentityView {
  fingerprint: string;
  publicIdentityJson: string;
  backup: CryptoBackupView | null;
}

export interface WrapSetupMember {
  participantSubject: string;
  publicIdentityJson: string;
  fingerprint: string;
  hasWrap: boolean;
}

/* --- normalized API read results --- */

export interface MessagesLayoutData {
  configured: boolean;
  moderationStatus: ModerationStatus | null;
}

export interface GroupsListData {
  groups: MessageGroup[];
  nextCursor?: string;
  catalog?: MessageLabelCatalog;
  labels: UserLabelMap;
  configured?: boolean;
}

export interface ConversationDetailData {
  configured?: boolean;
  sourceApp?: string;
  group: MessageGroup;
  mode: GroupAccessMode;
  membershipRole: GroupRole | null;
  readScope: "member" | "all";
  messages: MessageListItem[];
  nextCursor?: string;
  members: GroupMember[];
  catalog?: MessageLabelCatalog;
  labels: UserLabelMap;
  ownWrap: MessageWrapFields | null;
  coverageComplete: boolean;
}

export interface NewMessageData {
  configured?: boolean | undefined;
  mode: "direct" | "group";
  viewerReady: boolean;
  catalog: MessageLabelCatalog | null;
  groupMemberCap: number | null;
}

export interface InboxListData {
  configured?: boolean;
  items: InboxItemResponse[];
  nextCursor?: string;
  labels: UserLabelMap;
}

export interface InboxDetailData {
  configured?: boolean;
  detail: InboxDetail;
  labels: UserLabelMap;
  group: MessageGroup | null;
  thread: ThreadSummary | null;
  catalog?: MessageLabelCatalog;
  ownWrap: MessageWrapFields | null;
  coverageComplete: boolean;
  canPost?: boolean;
}

export interface OutboxListData {
  configured?: boolean;
  items: Message[];
  nextCursor?: string;
}

export interface OutboxDetailData {
  configured?: boolean;
  detail: OutboxDetail;
  labels: UserLabelMap;
  ownWrap: MessageWrapFields | null;
  catalog?: MessageLabelCatalog;
  groupDeleted: boolean;
}

export interface ThreadDetailData {
  configured?: boolean;
  thread: Thread;
  messages: MessageListItem[];
  nextCursor?: string;
  rootItem: MessageListItem | null;
  participants: ThreadParticipant[];
  group: MessageGroup | null;
  mode?: GroupAccessMode;
  membershipRole: GroupRole | null;
  readScope: "member" | "all";
  ownWrap: MessageWrapFields | null;
  coverageComplete: boolean;
  canPost?: boolean;
  sourceApp?: string;
  labels: UserLabelMap;
  catalog?: MessageLabelCatalog;
}

export interface MessageSettingsData {
  configured: boolean;
  address: AddressState | null;
  preferences: NotificationPreferences | null;
  muted: Record<MuteCategory, MutedSenderView[]>;
  candidates: Record<MuteCategory, MuteCandidateView[]>;
  cryptoReady: boolean;
  identity: CryptoIdentityView | null;
}

export interface ConfirmAddressData {
  configured: boolean;
  validToken: boolean;
}

export interface WrapSetupContextData {
  ok: boolean;
  groupId?: string;
  groupCreatedAt?: number;
  members?: WrapSetupMember[];
  missingSubjects?: string[];
  existingWrapCount?: number;
  error?: string;
}

export interface SecureSubmitPayload {
  subject: string;
  body: string;
  contentProtection: MessageContentProtection;
  idempotencyKey: string;
  contentEnvelope?: string;
  label?: string;
  replyToMessageId?: string;
}

export interface ActionResult {
  success: boolean;
  ok?: boolean;
  message?: string;
  error?: string;
  redirectTo?: string;
  groupId?: string;
  threadId?: string;
  regenerateKey?: boolean;
  inserted?: number;
  created?: number;
  unchanged?: number;
  name?: string;
  preferences?: NotificationPreferences;
  candidates?: Record<MuteCategory, MuteCandidateView[]>;
  code?: string;
  state?: string;
}
