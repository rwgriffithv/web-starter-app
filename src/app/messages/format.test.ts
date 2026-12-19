import { describe, expect, it } from "vitest";
import type {
  EmailJob,
  InboxDetail,
  InboxItemResponse,
  Message,
  OutboxDetail,
} from "@/lib/message-client";
import {
  formatUtcTimestamp,
  prettyJsonData,
  recipientDisplayLabel,
  replySubjectFor,
  safeHttpUrl,
  senderDisplayLabel,
  toEmailJobView,
  toInboxDetailView,
  toInboxListRowView,
  toOutboxDetailView,
  toOutboxListRowView,
  deliveryStateLabel,
} from "./format";

const message = {
  id: "m1",
  sourceApp: "app",
  senderPrincipal: "user:sub-sender",
  senderAuthSub: "sub-sender",
  senderKind: "user" as const,
  kind: "demo_note",
  subject: "Hello there",
  body: "Line one\nLine two",
  data: { ticket: 42, nested: { ok: true } },
  actionUrl: "https://app.example.test/open?x=1",
  idempotencyKey: "secret-idempotency-key",
  createdAt: 1_700_000_000,
};

const delivery = {
  id: "d1",
  messageId: "m1",
  recipientAuthSub: "sub-recipient",
  state: "unread" as const,
  readAt: 1_700_000_010,
  archivedAt: 1_700_000_020,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_020,
};

const labels = new Map([
  ["sub-sender", { label: "Admin User", admin: true, canReply: true, username: "admin" }],
  ["sub-recipient", { label: "Peer User", admin: false, canReply: true, username: "peer" }],
  ["sub-former", { label: "Former user", admin: false, canReply: false }],
]);

describe("format helpers", () => {
  it("formats Unix seconds as deterministic UTC strings", () => {
    expect(formatUtcTimestamp(0)).toBe("1970-01-01 00:00 UTC");
    expect(formatUtcTimestamp(1_700_000_000)).toBe("2023-11-14 22:13 UTC");
    expect(formatUtcTimestamp(Number.NaN)).toBe("Unknown time");
  });

  it("labels delivery states", () => {
    expect(deliveryStateLabel("unread")).toBe("Unread");
    expect(deliveryStateLabel("read")).toBe("Read");
    expect(deliveryStateLabel("archived")).toBe("Archived");
  });

  it("re-validates absolute http(s) action URLs without credentials or whitespace", () => {
    expect(safeHttpUrl("https://example.com/path?a=1")).toBe("https://example.com/path?a=1");
    expect(safeHttpUrl("http://127.0.0.1:3000/x")).toBe("http://127.0.0.1:3000/x");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,x")).toBeNull();
    expect(safeHttpUrl("/relative")).toBeNull();
    expect(safeHttpUrl("https://user:pass@example.com")).toBeNull();
    expect(safeHttpUrl("https://example.com/a b")).toBeNull();
    expect(safeHttpUrl("https://example.com/\n")).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
  });

  it("formats data as pretty JSON only when present", () => {
    expect(prettyJsonData(undefined)).toBeNull();
    expect(prettyJsonData({ a: 1 })).toBe('{\n  "a": 1\n}');
  });

  it("derives service and user display labels", () => {
    expect(
      senderDisplayLabel(
        { senderKind: "service", sourceApp: "app" },
        labels,
      ),
    ).toEqual({ label: "System (app)", admin: false });
    expect(senderDisplayLabel(message, labels)).toEqual({ label: "Admin User", admin: true });
    expect(recipientDisplayLabel("sub-recipient", labels)).toEqual({
      label: "Peer User",
      admin: false,
    });
    expect(recipientDisplayLabel("sub-missing", labels)).toEqual({
      label: "App user",
      admin: false,
    });
  });

  it("builds reply subjects truncated to 200 code points", () => {
    expect(replySubjectFor("Topic")).toBe("Re: Topic");
    const long = "😀".repeat(300);
    expect(Array.from(replySubjectFor(long))).toHaveLength(200);
  });
});

describe("view-model mappers", () => {
  it("strips internal fields from inbox list rows", () => {
    const item: InboxItemResponse = { delivery, message };
    const row = toInboxListRowView(item, labels);
    expect(row).toEqual({
      id: "d1",
      senderLabel: "Admin User",
      senderAdmin: true,
      subject: "Hello there",
      kind: "demo_note",
      state: "unread",
      stateLabel: "Unread",
      createdAtLabel: "2023-11-14 22:13 UTC",
      unread: true,
    });
    const serialized = JSON.stringify(row);
    expect(serialized).not.toContain("sub-sender");
    expect(serialized).not.toContain("sub-recipient");
    expect(serialized).not.toContain("secret-idempotency-key");
    expect(serialized).not.toContain("senderPrincipal");
  });

  it("maps inbox detail with sender badge, You recipient, safe action URL, data, and reply eligibility", () => {
    const detail: InboxDetail = { delivery, message };
    const view = toInboxDetailView(detail, labels);
    expect(view).toMatchObject({
      deliveryId: "d1",
      senderLabel: "Admin User",
      senderAdmin: true,
      recipientLabel: "You",
      subject: "Hello there",
      kind: "demo_note",
      body: "Line one\nLine two",
      state: "unread",
      stateLabel: "Unread",
      actionUrl: "https://app.example.test/open?x=1",
      reply: { username: "admin", subject: "Re: Hello there" },
    });
    expect(view.dataJson).toContain('"ticket": 42');
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("sub-sender");
    expect(serialized).not.toContain("sub-recipient");
    expect(serialized).not.toContain("secret-idempotency-key");
    expect(serialized).not.toContain("recipientAuthSub");
  });

  it("omits reply for ineligible senders and service senders, and unsafe action URLs", () => {
    const ineligible = new Map([
      ["sub-sender", { label: "Former user", admin: false, canReply: false }],
    ]);
    const view = toInboxDetailView(
      { delivery, message: { ...message, actionUrl: "javascript:alert(1)" } },
      ineligible,
    );
    expect(view.reply).toBeUndefined();
    expect(view.actionUrl).toBeUndefined();

    const serviceMessage: Message = { ...message, senderKind: "service", sourceApp: "app" };
    delete serviceMessage.senderAuthSub;
    const service = toInboxDetailView({ delivery, message: serviceMessage }, labels);
    expect(service.senderLabel).toBe("System (app)");
    expect(service.senderAdmin).toBe(false);
    expect(service.reply).toBeUndefined();
  });

  it("maps outbox detail recipients, deliveries, and pinned email-job fields only", () => {
    const job: EmailJob = {
      id: "job-secret-id",
      purpose: "forward",
      authSub: "sub-secret-auth",
      deliveryId: "d1",
      state: "sent",
      skipReason: "email_disabled",
      attempts: 2,
      nextAttemptAt: 1_700_000_030,
      leasedUntil: 1_700_000_025,
      sentAt: 1_700_000_040,
      lastError: "smtp_550",
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_040,
    };
    const detail: OutboxDetail = {
      message,
      deliveries: [delivery],
      emailJobs: [job],
    };
    const view = toOutboxDetailView(detail, labels);
    expect(view.deliveries[0]).toMatchObject({
      recipientLabel: "Peer User",
      recipientAdmin: false,
      state: "unread",
      stateLabel: "Unread",
      readAtLabel: "2023-11-14 22:13 UTC",
      archivedAtLabel: "2023-11-14 22:13 UTC",
      createdAtLabel: "2023-11-14 22:13 UTC",
    });
    expect(Object.keys(view.emailJobs[0] ?? {}).sort()).toEqual(
      [
        "attempts",
        "createdAt",
        "lastError",
        "nextAttemptAt",
        "purpose",
        "sentAt",
        "skipReason",
        "state",
        "updatedAt",
      ].sort(),
    );
    expect(view.emailJobs[0]).toMatchObject({
      purpose: "forward",
      state: "sent",
      attempts: 2,
      skipReason: "email_disabled",
      lastError: "smtp_550",
    });
    const serialized = JSON.stringify(view);
    for (const forbidden of [
      "sub-sender",
      "sub-recipient",
      "sub-secret-auth",
      "secret-idempotency-key",
      "senderPrincipal",
      "senderAuthSub",
      "recipientAuthSub",
      "job-secret-id",
      "deliveryId",
      "leasedUntil",
      "toAddress",
      "verificationUrl",
      "claimToken",
      "requestHash",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("maps outbox list rows and email job views without internal fields", () => {
    expect(toOutboxListRowView(message)).toEqual({
      id: "m1",
      subject: "Hello there",
      kind: "demo_note",
      createdAtLabel: "2023-11-14 22:13 UTC",
    });
    const job: EmailJob = {
      id: "job-secret-id",
      purpose: "verification",
      authSub: "sub-secret-auth",
      state: "pending",
      attempts: 0,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_000,
    };
    expect(toEmailJobView(job)).toEqual({
      purpose: "verification",
      state: "pending",
      attempts: 0,
      createdAt: "2023-11-14 22:13 UTC",
      updatedAt: "2023-11-14 22:13 UTC",
    });
  });
});
