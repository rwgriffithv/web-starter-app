import type { AppUser } from "@/lib/auth";
import type { IdentityUser } from "@/lib/auth-client";
import { buildPlaintextEnvelope } from "@/lib/message-crypto-protocol";
import type {
  Delivery,
  EmailJob,
  InboxDetail,
  Message,
  MessageSettingDefinition,
  MessageSettings,
  MessageStats,
  OutboxDetail,
} from "@/lib/message-client";

export const VIEWER = {
  sub: "sub-viewer",
  username: "viewer",
  name: "Viewer User",
};

export function makeAppUser(overrides: Partial<AppUser> = {}): AppUser {
  return {
    ...VIEWER,
    bannedUntil: null,
    banReason: null,
    role: "guest",
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

export function makeIdentity(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    sub: "sub-other",
    username: "other.user",
    name: "Other User",
    bannedUntil: null,
    banReason: null,
    isActive: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    deletedAt: null,
    ...overrides,
  };
}

export function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    sourceApp: "app",
    senderPrincipal: "user:sub-sender",
    senderAuthSub: "sub-sender",
    senderKind: "user",
    contentProtection: "plaintext",
    contentEnvelope: buildPlaintextEnvelope({
      kind: "demo_note",
      subject: "Hello there",
      body: "Line one\nLine two",
    }),
    idempotencyKey: "secret-idempotency-key",
    createdAt: 1_700_000_000,
    ...overrides,
  };
}

export function makeDelivery(overrides: Partial<Delivery> = {}): Delivery {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    messageId: "11111111-1111-4111-8111-111111111111",
    recipientAuthSub: "sub-viewer",
    state: "unread",
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

export function makeEmailJob(overrides: Partial<EmailJob> = {}): EmailJob {
  return {
    id: "job-secret-id",
    purpose: "notification",
    authSub: "sub-viewer",
    deliveryId: "22222222-2222-4222-8222-222222222222",
    state: "sent",
    attempts: 1,
    leasedUntil: 1_700_000_025,
    sentAt: 1_700_000_040,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_040,
    ...overrides,
  };
}

export function makeInboxDetail(overrides: Partial<InboxDetail> = {}): InboxDetail {
  return {
    delivery: makeDelivery(),
    message: makeMessage(),
    ...overrides,
  };
}

export function makeServiceMessage(
  overrides: Partial<Omit<Message, "senderKind" | "senderAuthSub">> = {},
): Message {
  const message = makeMessage(overrides);
  message.senderKind = "service";
  delete message.senderAuthSub;
  return message;
}

export function makeOutboxDetail(overrides: Partial<OutboxDetail> = {}): OutboxDetail {
  return {
    message: makeMessage(),
    deliveries: [makeDelivery({ recipientAuthSub: "sub-peer" })],
    recipientLimit: 1,
    deliverySummary: { unread: 1, read: 0, archived: 0, deleted: 0, total: 1 },
    deliveriesHasMore: false,
    ...overrides,
  };
}

/** Mirrors the message-server's 36 definitions in service order. */
export const MESSAGE_SETTING_DEFINITIONS: MessageSettingDefinition[] = [
  { key: "rate_limit_send", label: "Messages sent per principal", default: 30, min: 1, max: 100000, unit: "req/window" },
  { key: "rate_limit_send_global", label: "Messages sent globally", default: 300, min: 1, max: 100000, unit: "req/window" },
  { key: "rate_limit_read", label: "Inbox/outbox requests per principal", default: 120, min: 1, max: 100000, unit: "req/window" },
  { key: "rate_limit_address", label: "Address and preference writes per principal", default: 10, min: 1, max: 10000, unit: "req/window" },
  { key: "rate_limit_gc", label: "Maintenance GC runs per service token", default: 2, min: 1, max: 1000, unit: "req/window" },
  { key: "rate_limit_settings_write", label: "Settings updates per service token", default: 10, min: 1, max: 1000, unit: "req/window" },
  { key: "rate_limit_window_seconds", label: "Rate limit window", default: 60, min: 1, max: 3600, unit: "seconds" },
  { key: "rate_limit_max_entries", label: "Rate limit tracked principals", default: 10000, min: 100, max: 1000000 },
  { key: "soft_delete_retention_days", label: "Soft-deleted delivery retention", default: 90, min: 1, max: 3650, unit: "days" },
  { key: "delivery_max_age_days", label: "Automatic delivery max age (0 = disabled)", default: 0, min: 0, max: 3650, unit: "days" },
  { key: "idempotency_tombstone_days", label: "Idempotency tombstone retention", default: 30, min: 0, max: 3650, unit: "days" },
  { key: "email_job_retention_days", label: "Terminal email job retention", default: 30, min: 1, max: 3650, unit: "days" },
  { key: "gc_interval_hours", label: "Periodic GC interval (0 = off)", default: 24, min: 0, max: 720, unit: "hours" },
  { key: "verification_resend_cooldown_seconds", label: "Verification resend cooldown", default: 60, min: 0, max: 3600, unit: "seconds" },
  { key: "email_max_attempts", label: "Maximum email delivery attempts", default: 5, min: 1, max: 20, unit: "attempts" },
  { key: "email_backoff_base_seconds", label: "Email retry backoff base", default: 30, min: 1, max: 3600, unit: "seconds" },
  { key: "email_backoff_max_seconds", label: "Email retry backoff cap", default: 3600, min: 1, max: 86400, unit: "seconds" },
  { key: "email_global_per_minute", label: "Global email sends per minute", default: 60, min: 1, max: 100000, unit: "emails/min" },
  { key: "email_per_recipient_per_hour", label: "Email sends per recipient per hour", default: 20, min: 1, max: 100000, unit: "emails/hour" },
  { key: "max_group_members", label: "Maximum active members per group", default: 100000, min: 1, max: 1000000, unit: "members" },
  { key: "max_group_recipients", label: "Maximum deliveries per group/thread send or staged audience", default: 100000, min: 1, max: 1000000, unit: "recipients" },
  { key: "max_group_batch_recipients", label: "Maximum entries in a membership batch, recipient list, or audience batch", default: 1000, min: 1, max: 10000, unit: "entries" },
  { key: "max_sync_recipients", label: "Maximum deliveries in a synchronous conversation send", default: 1000, min: 1, max: 10000, unit: "recipients" },
  { key: "fanout_batch_size", label: "Fan-out deliveries inserted per batch", default: 1000, min: 1, max: 10000, unit: "deliveries" },
  { key: "fanout_max_attempts", label: "Maximum fan-out attempts before failed", default: 5, min: 1, max: 20, unit: "attempts" },
  { key: "fanout_retry_base_seconds", label: "Fan-out retry backoff base", default: 30, min: 1, max: 3600, unit: "seconds" },
  { key: "fanout_retry_max_seconds", label: "Fan-out retry backoff cap", default: 3600, min: 1, max: 86400, unit: "seconds" },
  { key: "fanout_failed_retention_days", label: "Failed fan-out retry retention", default: 7, min: 1, max: 365, unit: "days" },
  { key: "fanout_max_pending_deliveries", label: "Global pending fan-out delivery cap (0 = disabled)", default: 1000000, min: 0, max: 100000000, unit: "deliveries" },
  { key: "fanout_max_pending_jobs_per_principal", label: "Pending fan-out jobs per principal (0 = disabled)", default: 10, min: 0, max: 10000, unit: "jobs" },
  { key: "max_open_audiences_per_principal", label: "Open explicit audiences per creator (0 = disabled)", default: 4, min: 0, max: 1000, unit: "audiences" },
  { key: "group_membership_retention_days", label: "Removed membership interval retention", default: 90, min: 1, max: 3650, unit: "days" },
  { key: "audience_retention_days", label: "Unreferenced audience retention", default: 90, min: 1, max: 3650, unit: "days" },
  { key: "rate_limit_group_manage", label: "Group management writes per principal", default: 60, min: 1, max: 100000, unit: "req/window" },
  { key: "rate_limit_group_send", label: "Group/thread sends per principal", default: 30, min: 1, max: 100000, unit: "req/window" },
  { key: "rate_limit_group_send_global", label: "Group/thread sends globally", default: 300, min: 1, max: 100000, unit: "req/window" },
];

export function makeMessageSettings(
  overrides: Partial<MessageSettings> = {},
): MessageSettings {
  return {
    settings: Object.fromEntries(
      MESSAGE_SETTING_DEFINITIONS.map((definition) => [definition.key, definition.default]),
    ),
    definitions: MESSAGE_SETTING_DEFINITIONS,
    ...overrides,
  };
}

export function makeMessageStats(overrides: Partial<MessageStats> = {}): MessageStats {
  return {
    uptimeSeconds: 125,
    counters: { requests: 42, rateLimited: 3 },
    storage: {
      messages: 7,
      deliveries: 9,
      unread: 4,
      read: 3,
      archived: 2,
      softDeleted: 1,
      addresses: 5,
      tombstones: 6,
      preferences: 8,
    },
    emailJobs: { pending: 1, sending: 2, sent: 3, failed: 4, skipped: 5 },
    ...overrides,
  };
}
