import type {
  AudienceKind,
  Delivery,
  DeliveryState,
  EmailJob,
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

/** Truncate a reply subject to the service's 200 code point limit. */
export function replySubjectFor(subject: string): string {
  const prefixed = `Re: ${subject}`;
  return Array.from(prefixed).slice(0, 200).join("");
}

export interface InboxListRowView {
  id: string;
  senderLabel: string;
  senderAdmin: boolean;
  subject: string;
  kind: string;
  state: DeliveryState;
  stateLabel: string;
  createdAtLabel: string;
  unread: boolean;
}

export function toInboxListRowView(
  item: InboxItemResponse,
  labels: DisplayLabelMap,
): InboxListRowView {
  const sender = senderDisplayLabel(item.message, labels);
  return {
    id: item.delivery.id,
    senderLabel: sender.label,
    senderAdmin: sender.admin,
    subject: item.message.subject,
    kind: item.message.kind,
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
  createdAtLabel: string;
}

export function toOutboxListRowView(message: Message): OutboxListRowView {
  return {
    id: message.id,
    subject: message.subject,
    kind: message.kind,
    createdAtLabel: formatUtcTimestamp(message.createdAt),
  };
}

export interface InboxDetailView {
  deliveryId: string;
  senderLabel: string;
  senderAdmin: boolean;
  recipientLabel: string;
  subject: string;
  kind: string;
  body: string;
  state: DeliveryState;
  stateLabel: string;
  createdAtLabel: string;
  actionUrl?: string;
  dataJson?: string;
  reply?: { username: string; subject: string };
  groupId?: string;
  threadId?: string;
  replyToMessageId?: string;
}

export function toInboxDetailView(
  detail: InboxDetail,
  labels: DisplayLabelMap,
): InboxDetailView {
  const sender = senderDisplayLabel(detail.message, labels);
  const actionUrl = safeHttpUrl(detail.message.actionUrl);
  const dataJson = prettyJsonData(detail.message.data);
  const senderSub = detail.message.senderAuthSub;
  const senderLabel = senderSub ? labels.get(senderSub) : undefined;
  const reply =
    detail.message.groupId === undefined &&
    detail.message.senderKind === "user" &&
    senderLabel?.canReply === true &&
    typeof senderLabel.username === "string"
      ? { username: senderLabel.username, subject: replySubjectFor(detail.message.subject) }
      : undefined;
  return {
    deliveryId: detail.delivery.id,
    senderLabel: sender.label,
    senderAdmin: sender.admin,
    recipientLabel: MESSAGE_VIEWER_LABEL,
    subject: detail.message.subject,
    kind: detail.message.kind,
    body: detail.message.body,
    state: detail.delivery.state,
    stateLabel: deliveryStateLabel(detail.delivery.state),
    createdAtLabel: formatUtcTimestamp(detail.message.createdAt),
    ...(actionUrl === null ? {} : { actionUrl }),
    ...(dataJson === null ? {} : { dataJson }),
    ...(reply === undefined ? {} : { reply }),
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

/** Exactly the rendered email-job fields; never authSub/deliveryId/leasedUntil. */
export interface EmailJobView {
  purpose: string;
  state: string;
  attempts: number;
  skipReason?: string;
  lastError?: string;
  nextAttemptAt?: string;
  sentAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function toEmailJobView(job: EmailJob): EmailJobView {
  return {
    purpose: job.purpose,
    state: job.state,
    attempts: job.attempts,
    ...(job.skipReason === undefined ? {} : { skipReason: job.skipReason }),
    ...(job.lastError === undefined ? {} : { lastError: job.lastError }),
    ...(job.nextAttemptAt === undefined
      ? {}
      : { nextAttemptAt: formatUtcTimestamp(job.nextAttemptAt) }),
    ...(job.sentAt === undefined ? {} : { sentAt: formatUtcTimestamp(job.sentAt) }),
    createdAt: formatUtcTimestamp(job.createdAt),
    updatedAt: formatUtcTimestamp(job.updatedAt),
  };
}

export interface OutboxGroupView {
  id: string;
  label: string;
  displayName: string;
  kind: string;
  kindLabel: string;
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
  pending?: number;
  sending?: number;
  sent?: number;
  failed?: number;
  skipped?: number;
  total: number;
}

export interface OutboxDetailView {
  messageId: string;
  subject: string;
  kind: string;
  body: string;
  createdAtLabel: string;
  actionUrl?: string;
  dataJson?: string;
  group?: OutboxGroupView;
  thread?: OutboxThreadView;
  fanout?: OutboxFanoutView;
  recipientLimit: number;
  deliverySummary?: OutboxSummaryView;
  emailJobSummary?: OutboxSummaryView;
  nextDeliveriesCursor?: string;
  nextEmailJobsCursor?: string;
  deliveriesHasMore: boolean;
  emailJobsHasMore: boolean;
  deliveries: OutboxDeliveryView[];
  emailJobs: EmailJobView[];
}

export function toOutboxDetailView(
  detail: OutboxDetail,
  labels: DisplayLabelMap,
  labelNames?: { group?: string; thread?: string },
): OutboxDetailView {
  const actionUrl = safeHttpUrl(detail.message.actionUrl);
  const dataJson = prettyJsonData(detail.message.data);
  const group = detail.group
    ? {
        id: detail.group.id,
        label: detail.group.label,
        displayName: labelNames?.group ?? detail.group.label,
        kind: detail.group.kind,
        kindLabel: groupKindLabel(detail.group.kind),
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
  const emailJobSummary = detail.emailJobSummary
    ? {
        pending: detail.emailJobSummary.pending,
        sending: detail.emailJobSummary.sending,
        sent: detail.emailJobSummary.sent,
        failed: detail.emailJobSummary.failed,
        skipped: detail.emailJobSummary.skipped,
        total: detail.emailJobSummary.total,
      }
    : undefined;
  return {
    messageId: detail.message.id,
    subject: detail.message.subject,
    kind: detail.message.kind,
    body: detail.message.body,
    createdAtLabel: formatUtcTimestamp(detail.message.createdAt),
    ...(actionUrl === null ? {} : { actionUrl }),
    ...(dataJson === null ? {} : { dataJson }),
    ...(group === undefined ? {} : { group }),
    ...(thread === undefined ? {} : { thread }),
    ...(fanout === undefined ? {} : { fanout }),
    recipientLimit: detail.recipientLimit,
    ...(deliverySummary === undefined ? {} : { deliverySummary }),
    ...(emailJobSummary === undefined ? {} : { emailJobSummary }),
    ...(detail.nextDeliveriesCursor === undefined
      ? {}
      : { nextDeliveriesCursor: detail.nextDeliveriesCursor }),
    ...(detail.nextEmailJobsCursor === undefined
      ? {}
      : { nextEmailJobsCursor: detail.nextEmailJobsCursor }),
    deliveriesHasMore: detail.deliveriesHasMore,
    emailJobsHasMore: detail.emailJobsHasMore,
    deliveries: detail.deliveries.map((delivery) => toOutboxDeliveryView(delivery, labels)),
    emailJobs: detail.emailJobs.map(toEmailJobView),
  };
}

const GROUP_KIND_LABELS: Record<string, string> = {
  list: "List",
  room: "Room",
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
  createdAtLabel: string;
  state?: DeliveryState;
  stateLabel?: string;
  unread: boolean;
  threadId?: string;
  threadDisplayName?: string;
  replyToMessageId?: string;
  parentReference?: string;
  parentHidden?: boolean;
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
  } = {},
): ConversationMessageRowView {
  const sender = senderDisplayLabel(item.message, labels);
  const delivery = item.delivery;
  const replyTo = item.message.replyToMessageId;
  let parentReference: string | undefined;
  let parentHidden = false;
  if (replyTo !== undefined) {
    if (options.visibleParents !== undefined) {
      const parentSubject = options.visibleParents.get(replyTo);
      if (parentSubject === undefined) parentHidden = true;
      else parentReference = parentSubject;
    }
  }
  const threadId = item.thread?.id ?? item.message.threadId;
  return {
    id: item.message.id,
    senderLabel: sender.label,
    senderAdmin: sender.admin,
    subject: item.message.subject,
    body: item.message.body,
    kind: item.message.kind,
    createdAtLabel: formatUtcTimestamp(item.message.createdAt),
    ...(delivery === undefined
      ? {}
      : {
          state: delivery.state,
          stateLabel: deliveryStateLabel(delivery.state),
        }),
    unread: delivery?.state === "unread",
    ...(threadId === undefined ? {} : { threadId }),
    ...(options.threadDisplayName === undefined
      ? {}
      : { threadDisplayName: options.threadDisplayName }),
    ...(replyTo === undefined ? {} : { replyToMessageId: replyTo }),
    ...(parentReference === undefined ? {} : { parentReference }),
    ...(parentHidden ? { parentHidden: true } : {}),
  };
}

export interface ThreadView {
  id: string;
  groupId?: string;
  label?: string;
  displayName: string;
  rootMessageId?: string;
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
    ...(thread.rootMessageId === undefined ? {} : { rootMessageId: thread.rootMessageId }),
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
    canRetry: job.state === "failed",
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
