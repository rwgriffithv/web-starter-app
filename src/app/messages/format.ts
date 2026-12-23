import type {
  AudienceKind,
  Delivery,
  DeliveryState,
  FanoutAdminJob,
  FanoutState,
  GroupMember,
  GroupRole,
  InboxDetail,
  InboxItemResponse,
  Message,
  MessageGroup,
  MessageListItem,
  OutboxDetail,
  Thread,
  ThreadParticipant,
} from "@/lib/message-client";
import type {
  MessageContentProtection,
  MessageStructuredPayload,
} from "@/lib/message-crypto-protocol";

export const MESSAGE_USER_FALLBACK = "App user";
export const MESSAGE_FORMER_USER = "Former user";
export const MESSAGE_VIEWER_LABEL = "You";

/** Display-only label data; keyed internally by auth_sub on the server. */
export interface DisplayUserLabel {
  label: string;
  admin: boolean;
  canReply?: boolean;
  username?: string;
}

export type DisplayLabelMap = ReadonlyMap<string, DisplayUserLabel>;

export interface DisplayLabel {
  label: string;
  admin: boolean;
}

export function formatUtcTimestamp(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds)) return "Unknown time";
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "Unknown time";
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const DELIVERY_STATE_LABELS: Record<DeliveryState, string> = {
  unread: "Unread",
  read: "Read",
  archived: "Archived",
};

export function deliveryStateLabel(state: DeliveryState): string {
  return DELIVERY_STATE_LABELS[state];
}

/** Re-validate an action URL before rendering it as an external link. */
export function safeHttpUrl(raw: string | undefined | null): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.hostname === "") return null;
    if (url.username !== "" || url.password !== "") return null;
    return raw;
  } catch {
    return null;
  }
}

export function prettyJsonData(data: unknown): string | null {
  if (data === undefined) return null;
  try {
    const pretty = JSON.stringify(data, null, 2);
    return pretty === undefined ? null : pretty;
  } catch {
    return null;
  }
}

export function senderDisplayLabel(
  message: Pick<Message, "senderKind" | "senderAuthSub" | "sourceApp">,
  labels: DisplayLabelMap,
): DisplayLabel {
  if (message.senderKind === "service") {
    return { label: `System (${message.sourceApp})`, admin: false };
  }
  const sub = message.senderAuthSub;
  if (!sub) return { label: MESSAGE_USER_FALLBACK, admin: false };
  const found = labels.get(sub);
  if (!found) return { label: MESSAGE_USER_FALLBACK, admin: false };
  return { label: found.label, admin: found.admin };
}

export function recipientDisplayLabel(sub: string, labels: DisplayLabelMap): DisplayLabel {
  const found = labels.get(sub);
  if (!found) return { label: MESSAGE_USER_FALLBACK, admin: false };
  return { label: found.label, admin: found.admin };
}

/** Truncate a reply subject to the service's 200-code-point limit. */
export function replySubjectFor(subject: string): string {
  const prefixed = `Re: ${subject}`;
  return Array.from(prefixed).slice(0, 200).join("");
}

const PROTECTION_LABELS: Record<MessageContentProtection, string> = {
  e2ee: "End-to-end encrypted",
  managed: "Managed encryption",
  plaintext: "Plaintext",
};

export function protectionLabel(protection: MessageContentProtection): string {
  return PROTECTION_LABELS[protection];
}

export const E2EE_LIST_PLACEHOLDER = "Encrypted message — open to view";
export const METADATA_LIST_PLACEHOLDER = "Message — open to view";

export type MessageContentState = "decoded" | "e2ee" | "metadata" | "invalid";

/** Server/client-safe view of a message envelope; never includes E2EE keys. */
export interface MessageContentView {
  protection: MessageContentProtection;
  state: MessageContentState;
  subject?: string;
  body?: string;
  kind?: string;
  data?: unknown;
  actionUrl?: string;
  contentEnvelope?: string;
}

export function decodedContentView(
  protection: MessageContentProtection,
  payload: MessageStructuredPayload,
): MessageContentView {
  return {
    protection,
    state: "decoded",
    subject: payload.subject,
    body: payload.body,
    kind: payload.kind,
    ...(payload.data === undefined ? {} : { data: payload.data }),
    ...(payload.actionUrl === undefined ? {} : { actionUrl: payload.actionUrl }),
  };
}

export function opaqueContentView(
  protection: MessageContentProtection,
  state: "e2ee" | "metadata" | "invalid",
  envelope?: string,
): MessageContentView {
  return {
    protection,
    state,
    ...(state === "e2ee" && envelope !== undefined ? { contentEnvelope: envelope } : {}),
  };
}

export function contentPreviewSubject(content: MessageContentView): string {
  if (content.state === "decoded" && content.subject !== undefined) return content.subject;
  if (content.protection === "e2ee") return E2EE_LIST_PLACEHOLDER;
  if (content.state === "invalid") return "Message unavailable";
  return METADATA_LIST_PLACEHOLDER;
}

export function contentPreviewKind(content: MessageContentView): string {
  if (content.state === "decoded" && content.kind !== undefined) return content.kind;
  return protectionLabel(content.protection);
}

export interface InboxListRowView {
  id: string;
  senderLabel: string;
  senderAdmin: boolean;
  subject: string;
  kind: string;
  protection: MessageContentProtection;
  protectionLabel: string;
  state: DeliveryState;
  stateLabel: string;
  createdAtLabel: string;
  unread: boolean;
}

export function toInboxListRowView(
  item: InboxItemResponse,
  labels: DisplayLabelMap,
  content: MessageContentView = opaqueContentView(item.message.contentProtection, "metadata"),
): InboxListRowView {
  const sender = senderDisplayLabel(item.message, labels);
  return {
    id: item.delivery.id,
    senderLabel: sender.label,
    senderAdmin: sender.admin,
    subject: contentPreviewSubject(content),
    kind: contentPreviewKind(content),
    protection: content.protection,
    protectionLabel: protectionLabel(content.protection),
    state: item.delivery.state,
    stateLabel: deliveryStateLabel(item.delivery.state),
    createdAtLabel: formatUtcTimestamp(item.delivery.createdAt),
    unread: item.delivery.state === "unread",
  };
}

export interface OutboxListRowView {
  id: string;
  subject: string;
  kind: string;
  protection: MessageContentProtection;
  protectionLabel: string;
  createdAtLabel: string;
}

export function toOutboxListRowView(
  message: Message,
  content: MessageContentView = opaqueContentView(message.contentProtection, "metadata"),
): OutboxListRowView {
  return {
    id: message.id,
    subject: contentPreviewSubject(content),
    kind: contentPreviewKind(content),
    protection: content.protection,
    protectionLabel: protectionLabel(content.protection),
    createdAtLabel: formatUtcTimestamp(message.createdAt),
  };
}

export interface InboxDetailView {
  messageId: string;
  deliveryId: string;
  senderLabel: string;
  senderAdmin: boolean;
  recipientLabel: string;
  subject: string;
  kind: string;
  body: string;
  content: MessageContentView;
  protectionLabel: string;
  state: DeliveryState;
  stateLabel: string;
  createdAtLabel: string;
  actionUrl?: string;
  dataJson?: string;
  groupId?: string;
  threadId?: string;
  replyToMessageId?: string;
}

export function toInboxDetailView(
  detail: InboxDetail,
  labels: DisplayLabelMap,
  content: MessageContentView = opaqueContentView(detail.message.contentProtection, "metadata"),
): InboxDetailView {
  const sender = senderDisplayLabel(detail.message, labels);
  const actionUrl =
    content.actionUrl === undefined ? null : safeHttpUrl(content.actionUrl);
  const dataJson = prettyJsonData(content.data);
  return {
    messageId: detail.message.id,
    deliveryId: detail.delivery.id,
    senderLabel: sender.label,
    senderAdmin: sender.admin,
    recipientLabel: MESSAGE_VIEWER_LABEL,
    subject: content.subject ?? contentPreviewSubject(content),
    kind: content.kind ?? contentPreviewKind(content),
    body: content.body ?? "",
    content,
    protectionLabel: protectionLabel(content.protection),
    state: detail.delivery.state,
    stateLabel: deliveryStateLabel(detail.delivery.state),
    createdAtLabel: formatUtcTimestamp(detail.message.createdAt),
    ...(actionUrl === null ? {} : { actionUrl }),
    ...(dataJson === null ? {} : { dataJson }),
    ...(detail.message.groupId === undefined ? {} : { groupId: detail.message.groupId }),
    ...(detail.message.threadId === undefined ? {} : { threadId: detail.message.threadId }),
    ...(detail.message.replyToMessageId === undefined
      ? {}
      : { replyToMessageId: detail.message.replyToMessageId }),
  };
}

export interface OutboxDeliveryView {
  recipientLabel: string;
  recipientAdmin: boolean;
  state: DeliveryState;
  stateLabel: string;
  readAtLabel?: string;
  archivedAtLabel?: string;
  deletedAtLabel?: string;
  createdAtLabel: string;
}

function toOutboxDeliveryView(delivery: Delivery, labels: DisplayLabelMap): OutboxDeliveryView {
  const recipient = recipientDisplayLabel(delivery.recipientAuthSub, labels);
  return {
    recipientLabel: recipient.label,
    recipientAdmin: recipient.admin,
    state: delivery.state,
    stateLabel: deliveryStateLabel(delivery.state),
    ...(delivery.readAt === undefined
      ? {}
      : { readAtLabel: formatUtcTimestamp(delivery.readAt) }),
    ...(delivery.archivedAt === undefined
      ? {}
      : { archivedAtLabel: formatUtcTimestamp(delivery.archivedAt) }),
    ...(delivery.deletedAt === undefined
      ? {}
      : { deletedAtLabel: formatUtcTimestamp(delivery.deletedAt) }),
    createdAtLabel: formatUtcTimestamp(delivery.createdAt),
  };
}

export interface OutboxGroupView {
  id: string;
  label: string;
  displayName: string;
  kind: string;
  kindLabel: string;
  contentProtection: MessageContentProtection;
  protectionLabel: string;
  postPolicy: string;
  postPolicyLabel: string;
  memberVisibility: string;
  memberVisibilityLabel: string;
}

export interface OutboxThreadView {
  id: string;
  label?: string;
  displayName: string;
  rootMessageId?: string;
}

export interface OutboxFanoutView {
  state: string;
  audienceKind: string;
  audienceKindLabel: string;
  groupId?: string;
  membershipVersion?: number;
  recipientLimit: number;
  targetCount: number;
  deliveredCount: number;
  attempts: number;
  lastError?: string;
  failedAtLabel?: string;
}

export interface OutboxSummaryView {
  unread?: number;
  read?: number;
  archived?: number;
  deleted?: number;
  total: number;
}

export interface OutboxDetailView {
  messageId: string;
  subject: string;
  kind: string;
  body: string;
  content: MessageContentView;
  protectionLabel: string;
  createdAtLabel: string;
  actionUrl?: string;
  dataJson?: string;
  group?: OutboxGroupView;
  thread?: OutboxThreadView;
  fanout?: OutboxFanoutView;
  recipientLimit: number;
  deliverySummary?: OutboxSummaryView;
  nextDeliveriesCursor?: string;
  deliveriesHasMore: boolean;
  deliveries: OutboxDeliveryView[];
  senderCanRetry: boolean;
}

export function toOutboxDetailView(
  detail: OutboxDetail,
  labels: DisplayLabelMap,
  labelNames?: { group?: string; thread?: string },
  content: MessageContentView = opaqueContentView(detail.message.contentProtection, "metadata"),
  options: { senderCanRetry?: boolean } = {},
): OutboxDetailView {
  const actionUrl =
    content.actionUrl === undefined ? null : safeHttpUrl(content.actionUrl);
  const dataJson = prettyJsonData(content.data);
  const group = detail.group
    ? {
        id: detail.group.id,
        label: detail.group.label,
        displayName: labelNames?.group ?? detail.group.label,
        kind: detail.group.kind,
        kindLabel: groupKindLabel(detail.group.kind),
        contentProtection: detail.group.contentProtection,
        protectionLabel: protectionLabel(detail.group.contentProtection),
        postPolicy: detail.group.postPolicy,
        postPolicyLabel: postPolicyLabel(detail.group.postPolicy),
        memberVisibility: detail.group.memberVisibility,
        memberVisibilityLabel: memberVisibilityLabel(detail.group.memberVisibility),
      }
    : undefined;
  const thread = detail.thread
    ? {
        id: detail.thread.id,
        ...(detail.thread.label === undefined ? {} : { label: detail.thread.label }),
        displayName: labelNames?.thread ?? detail.thread.label ?? "Thread",
        ...(detail.thread.rootMessageId === undefined
          ? {}
          : { rootMessageId: detail.thread.rootMessageId }),
      }
    : undefined;
  const fanout = detail.fanout
    ? {
        state: detail.fanout.state,
        audienceKind: detail.fanout.audienceKind,
        audienceKindLabel: audienceKindLabel(detail.fanout.audienceKind),
        ...(detail.fanout.groupId === undefined ? {} : { groupId: detail.fanout.groupId }),
        ...(detail.fanout.membershipVersion === undefined
          ? {}
          : { membershipVersion: detail.fanout.membershipVersion }),
        recipientLimit: detail.fanout.recipientLimit,
        targetCount: detail.fanout.targetCount,
        deliveredCount: detail.fanout.deliveredCount,
        attempts: detail.fanout.attempts,
        ...(detail.fanout.lastError === undefined
          ? {}
          : { lastError: detail.fanout.lastError }),
        ...(detail.fanout.failedAt === undefined
          ? {}
          : { failedAtLabel: formatUtcTimestamp(detail.fanout.failedAt) }),
      }
    : undefined;
  const deliverySummary = detail.deliverySummary
    ? {
        unread: detail.deliverySummary.unread,
        read: detail.deliverySummary.read,
        archived: detail.deliverySummary.archived,
        deleted: detail.deliverySummary.deleted,
        total: detail.deliverySummary.total,
      }
    : undefined;
  return {
    messageId: detail.message.id,
    subject: content.subject ?? contentPreviewSubject(content),
    kind: content.kind ?? contentPreviewKind(content),
    body: content.body ?? "",
    content,
    protectionLabel: protectionLabel(content.protection),
    createdAtLabel: formatUtcTimestamp(detail.message.createdAt),
    ...(actionUrl === null ? {} : { actionUrl }),
    ...(dataJson === null ? {} : { dataJson }),
    ...(group === undefined ? {} : { group }),
    ...(thread === undefined ? {} : { thread }),
    ...(fanout === undefined ? {} : { fanout }),
    recipientLimit: detail.recipientLimit,
    ...(deliverySummary === undefined ? {} : { deliverySummary }),
    ...(detail.nextDeliveriesCursor === undefined
      ? {}
      : { nextDeliveriesCursor: detail.nextDeliveriesCursor }),
    deliveriesHasMore: detail.deliveriesHasMore,
    deliveries: detail.deliveries.map((delivery) => toOutboxDeliveryView(delivery, labels)),
    senderCanRetry:
      options.senderCanRetry === true &&
      detail.message.senderKind === "user" &&
      detail.fanout?.state === "failed",
  };
}

const GROUP_KIND_LABELS: Record<string, string> = {
  list: "List",
  room: "Room",
  direct: "Direct",
};

const POST_POLICY_LABELS: Record<string, string> = {
  members: "Any member can post",
  owners: "Owners only",
};

const MEMBER_VISIBILITY_LABELS: Record<string, string> = {
  members: "Members can view the directory",
  owners: "Owners only",
};

const GROUP_ROLE_LABELS: Record<GroupRole, string> = {
  owner: "Owner",
  member: "Member",
};

export function groupKindLabel(kind: string): string {
  return GROUP_KIND_LABELS[kind] ?? kind;
}

export function postPolicyLabel(policy: string): string {
  return POST_POLICY_LABELS[policy] ?? policy;
}

export function memberVisibilityLabel(visibility: string): string {
  return MEMBER_VISIBILITY_LABELS[visibility] ?? visibility;
}

export function groupRoleLabel(role: GroupRole): string {
  return GROUP_ROLE_LABELS[role];
}

export interface GroupView {
  id: string;
  label: string;
  displayName: string;
  kind: string;
  kindLabel: string;
  contentProtection: MessageContentProtection;
  protectionLabel: string;
  postPolicy: string;
  postPolicyLabel: string;
  memberVisibility: string;
  memberVisibilityLabel: string;
  memberLimit: number;
  memberCount?: number;
  membershipVersion: number;
  role: GroupRole | null;
  roleLabel?: string;
  createdAtLabel: string;
  updatedAtLabel: string;
  deletedAtLabel?: string;
  deleted: boolean;
}

/** Display-only group projection; labels resolve server-side, never raw auth subs. */
export function toGroupView(group: MessageGroup, displayName: string): GroupView {
  return {
    id: group.id,
    label: group.label,
    displayName,
    kind: group.kind,
    kindLabel: groupKindLabel(group.kind),
    contentProtection: group.contentProtection,
    protectionLabel: protectionLabel(group.contentProtection),
    postPolicy: group.postPolicy,
    postPolicyLabel: postPolicyLabel(group.postPolicy),
    memberVisibility: group.memberVisibility,
    memberVisibilityLabel: memberVisibilityLabel(group.memberVisibility),
    memberLimit: group.memberLimit,
    ...(group.memberCount === undefined ? {} : { memberCount: group.memberCount }),
    membershipVersion: group.membershipVersion,
    role: group.role,
    ...(group.role === null ? {} : { roleLabel: groupRoleLabel(group.role) }),
    createdAtLabel: formatUtcTimestamp(group.createdAt),
    updatedAtLabel: formatUtcTimestamp(group.updatedAt),
    ...(group.deletedAt === undefined
      ? {}
      : { deletedAtLabel: formatUtcTimestamp(group.deletedAt) }),
    deleted: group.deletedAt !== undefined,
  };
}

export interface DirectoryMemberRowView {
  displayLabel: string;
  admin: boolean;
  username?: string;
  role?: GroupRole;
  roleLabel?: string;
  addedAtLabel: string;
}

function directoryNameLabel(sub: string, labels: DisplayLabelMap): {
  displayLabel: string;
  admin: boolean;
  username?: string;
} {
  const found = labels.get(sub);
  return {
    displayLabel: found?.label ?? MESSAGE_USER_FALLBACK,
    admin: found?.admin ?? false,
    ...(found?.username === undefined ? {} : { username: found.username }),
  };
}

export function toGroupMemberRowView(
  member: GroupMember,
  labels: DisplayLabelMap,
): DirectoryMemberRowView {
  return {
    ...directoryNameLabel(member.authSub, labels),
    role: member.role,
    roleLabel: groupRoleLabel(member.role),
    addedAtLabel: formatUtcTimestamp(member.addedAt),
  };
}

export function toThreadParticipantRowView(
  participant: ThreadParticipant,
  labels: DisplayLabelMap,
): DirectoryMemberRowView {
  return {
    ...directoryNameLabel(participant.authSub, labels),
    addedAtLabel: formatUtcTimestamp(participant.addedAt),
  };
}

export interface ConversationMessageRowView {
  id: string;
  senderLabel: string;
  senderAdmin: boolean;
  subject: string;
  body: string;
  kind: string;
  protection: MessageContentProtection;
  protectionLabel: string;
  createdAtLabel: string;
  state?: DeliveryState;
  stateLabel?: string;
  unread: boolean;
  threadId?: string;
  threadRootMessageId?: string;
  threadReplyCount?: number;
  threadDisplayName?: string;
  replyToMessageId?: string;
  parentReference?: string;
  parentHidden?: boolean;
  contentEnvelope?: string;
  contentState: MessageContentState;
  dataJson?: string;
  actionUrl?: string;
}

/**
 * Display-only group/thread message row. Parent lookups use the visible page
 * map only, so replies to unseen/hidden parents render without context.
 */
export function toConversationMessageRowView(
  item: MessageListItem,
  labels: DisplayLabelMap,
  options: {
    threadDisplayName?: string;
    visibleParents?: ReadonlyMap<string, string>;
    content?: MessageContentView;
  } = {},
): ConversationMessageRowView {
  const sender = senderDisplayLabel(item.message, labels);
  const delivery = item.delivery;
  const content =
    options.content ??
    opaqueContentView(
      item.message.contentProtection,
      item.message.contentEnvelope === undefined
        ? "metadata"
        : item.message.contentProtection === "e2ee"
          ? "e2ee"
          : "invalid",
      item.message.contentEnvelope,
    );
  const replyTo = item.message.replyToMessageId;
  let parentReference: string | undefined;
  let parentHidden = false;
  if (replyTo !== undefined && options.visibleParents !== undefined) {
    const parentSubject = options.visibleParents.get(replyTo);
    if (parentSubject === undefined) parentHidden = true;
    else parentReference = parentSubject;
  }
  const threadId = item.thread?.id ?? item.message.threadId;
  const dataJson = prettyJsonData(content.data);
  const actionUrl = content.actionUrl === undefined ? null : safeHttpUrl(content.actionUrl);
  return {
    id: item.message.id,
    senderLabel: sender.label,
    senderAdmin: sender.admin,
    subject: content.subject ?? contentPreviewSubject(content),
    body: content.body ?? "",
    kind: content.kind ?? contentPreviewKind(content),
    protection: content.protection,
    protectionLabel: protectionLabel(content.protection),
    createdAtLabel: formatUtcTimestamp(item.message.createdAt),
    ...(delivery === undefined
      ? {}
      : {
          state: delivery.state,
          stateLabel: deliveryStateLabel(delivery.state),
        }),
    unread: delivery?.state === "unread",
    ...(threadId === undefined ? {} : { threadId }),
    ...(item.thread?.rootMessageId === undefined
      ? {}
      : { threadRootMessageId: item.thread.rootMessageId }),
    ...(item.thread?.replyCount === undefined
      ? {}
      : { threadReplyCount: item.thread.replyCount }),
    ...(options.threadDisplayName === undefined
      ? {}
      : { threadDisplayName: options.threadDisplayName }),
    ...(replyTo === undefined ? {} : { replyToMessageId: replyTo }),
    ...(parentReference === undefined ? {} : { parentReference }),
    ...(parentHidden ? { parentHidden: true } : {}),
    ...(content.state === "e2ee" && content.contentEnvelope !== undefined
      ? { contentEnvelope: content.contentEnvelope }
      : {}),
    contentState: content.state,
    ...(dataJson === null ? {} : { dataJson }),
    ...(actionUrl === null ? {} : { actionUrl }),
  };
}

export interface ThreadView {
  id: string;
  groupId?: string;
  label?: string;
  displayName: string;
  rootMessageId: string;
  contentProtection?: MessageContentProtection;
  protectionLabel?: string;
  createdAtLabel: string;
  updatedAtLabel: string;
}

export function toThreadView(thread: Thread, labelDisplayName?: string | null): ThreadView {
  const displayName = labelDisplayName ?? thread.label ?? "Thread";
  return {
    id: thread.id,
    ...(thread.groupId === undefined ? {} : { groupId: thread.groupId }),
    ...(thread.label === undefined ? {} : { label: thread.label }),
    displayName,
    rootMessageId: thread.rootMessageId,
    ...(thread.contentProtection === undefined
      ? {}
      : {
          contentProtection: thread.contentProtection,
          protectionLabel: protectionLabel(thread.contentProtection),
        }),
    createdAtLabel: formatUtcTimestamp(thread.createdAt),
    updatedAtLabel: formatUtcTimestamp(thread.updatedAt),
  };
}

const FANOUT_STATE_LABELS: Record<FanoutState, string> = {
  pending: "Pending",
  sending: "Sending",
  complete: "Complete",
  failed: "Failed",
};

const AUDIENCE_KIND_LABELS: Record<AudienceKind, string> = {
  group: "Group snapshot",
  explicit: "Explicit audience",
};

export function fanoutStateLabel(state: string): string {
  return FANOUT_STATE_LABELS[state as FanoutState] ?? state;
}

export function audienceKindLabel(kind: string): string {
  return AUDIENCE_KIND_LABELS[kind as AudienceKind] ?? kind;
}

export interface FanoutJobView {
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
  canRetry: boolean;
}

export function toFanoutJobView(job: FanoutAdminJob): FanoutJobView {
  return {
    messageId: job.messageId,
    audienceKind: job.audienceKind,
    audienceKindLabel: audienceKindLabel(job.audienceKind),
    ...(job.groupId === undefined ? {} : { groupId: job.groupId }),
    state: job.state,
    stateLabel: fanoutStateLabel(job.state),
    ...(job.membershipVersion === undefined
      ? {}
      : { membershipVersion: job.membershipVersion }),
    targetCount: job.targetCount,
    deliveredCount: job.deliveredCount,
    attempts: job.attempts,
    ...(job.lastError === undefined ? {} : { lastError: job.lastError }),
    ...(job.failedAt === undefined
      ? {}
      : { failedAtLabel: formatUtcTimestamp(job.failedAt) }),
    createdAtLabel: formatUtcTimestamp(job.createdAt),
    updatedAtLabel: formatUtcTimestamp(job.updatedAt),
    canRetry: false,
  };
}

export interface OutboxFanoutProgressView {
  state: string;
  stateLabel: string;
  audienceKind: string;
  audienceKindLabel: string;
  groupId?: string;
  membershipVersion?: number;
  recipientLimit: number;
  targetCount: number;
  deliveredCount: number;
  attempts: number;
  complete: boolean;
  failed: boolean;
  lastError?: string;
  failedAtLabel?: string;
}

export function toOutboxFanoutProgressView(
  fanout: NonNullable<OutboxDetail["fanout"]>,
): OutboxFanoutProgressView {
  return {
    state: fanout.state,
    stateLabel: fanoutStateLabel(fanout.state),
    audienceKind: fanout.audienceKind,
    audienceKindLabel: audienceKindLabel(fanout.audienceKind),
    ...(fanout.groupId === undefined ? {} : { groupId: fanout.groupId }),
    ...(fanout.membershipVersion === undefined
      ? {}
      : { membershipVersion: fanout.membershipVersion }),
    recipientLimit: fanout.recipientLimit,
    targetCount: fanout.targetCount,
    deliveredCount: fanout.deliveredCount,
    attempts: fanout.attempts,
    complete: fanout.state === "complete",
    failed: fanout.state === "failed",
    ...(fanout.lastError === undefined ? {} : { lastError: fanout.lastError }),
    ...(fanout.failedAt === undefined
      ? {}
      : { failedAtLabel: formatUtcTimestamp(fanout.failedAt) }),
  };
}
