import type {
  Delivery,
  DeliveryState,
  EmailJob,
  InboxDetail,
  InboxItemResponse,
  Message,
  OutboxDetail,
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

export interface OutboxDetailView {
  messageId: string;
  subject: string;
  kind: string;
  body: string;
  createdAtLabel: string;
  actionUrl?: string;
  dataJson?: string;
  deliveries: OutboxDeliveryView[];
  emailJobs: EmailJobView[];
}

export function toOutboxDetailView(
  detail: OutboxDetail,
  labels: DisplayLabelMap,
): OutboxDetailView {
  const actionUrl = safeHttpUrl(detail.message.actionUrl);
  const dataJson = prettyJsonData(detail.message.data);
  return {
    messageId: detail.message.id,
    subject: detail.message.subject,
    kind: detail.message.kind,
    body: detail.message.body,
    createdAtLabel: formatUtcTimestamp(detail.message.createdAt),
    ...(actionUrl === null ? {} : { actionUrl }),
    ...(dataJson === null ? {} : { dataJson }),
    deliveries: detail.deliveries.map((delivery) => toOutboxDeliveryView(delivery, labels)),
    emailJobs: detail.emailJobs.map(toEmailJobView),
  };
}
