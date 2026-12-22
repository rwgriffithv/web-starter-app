import { describe, expect, it } from "vitest";
import type {
  EmailJob,
  InboxDetail,
  InboxItemResponse,
  Message,
  OutboxDetail,
} from "@/lib/message-client";
import {
  audienceKindLabel,
  deliveryStateLabel,
  fanoutStateLabel,
  formatUtcTimestamp,
  groupKindLabel,
  groupRoleLabel,
  memberVisibilityLabel,
  postPolicyLabel,
  prettyJsonData,
  recipientDisplayLabel,
  replySubjectFor,
  safeHttpUrl,
  senderDisplayLabel,
  toConversationMessageRowView,
  toEmailJobView,
  toFanoutJobView,
  toGroupMemberRowView,
  toGroupView,
  toInboxDetailView,
  toInboxListRowView,
  toOutboxDetailView,
  toOutboxFanoutProgressView,
  toOutboxListRowView,
  toThreadParticipantRowView,
  toThreadView,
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
      recipientLimit: 1,
      deliveriesHasMore: false,
      emailJobsHasMore: false,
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


describe("group, thread, and fanout view mappers", () => {
  const group = {
    id: "g1",
    label: "team",
    kind: "room" as const,
    postPolicy: "members" as const,
    memberVisibility: "owners" as const,
    memberLimit: 50,
    memberCount: 3,
    membershipVersion: 4,
    role: "owner" as const,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    deletedAt: 1_800_000_000,
  };

  const thread = {
    id: "t1",
    groupId: "g1",
    label: "topic",
    rootMessageId: "m1",
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
  };

  const listItem = {
    message: {
      ...message,
      groupId: "g1",
      threadId: "t1",
      replyToMessageId: "m0",
    },
    delivery: {
      id: "d1",
      state: "unread" as const,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_000,
    },
    thread: { id: "t1", label: "topic" },
  };

  it("formats enum labels with safe fallbacks", () => {
    expect(groupKindLabel("room")).toBe("Room");
    expect(groupKindLabel("list")).toBe("List");
    expect(groupKindLabel("forum")).toBe("forum");
    expect(postPolicyLabel("members")).toBe("Any member can post");
    expect(postPolicyLabel("owners")).toBe("Owners only");
    expect(postPolicyLabel("nope")).toBe("nope");
    expect(memberVisibilityLabel("members")).toBe("Members can view the directory");
    expect(memberVisibilityLabel("owners")).toBe("Owners only");
    expect(memberVisibilityLabel("nope")).toBe("nope");
    expect(groupRoleLabel("owner")).toBe("Owner");
    expect(groupRoleLabel("member")).toBe("Member");
    expect(fanoutStateLabel("pending")).toBe("Pending");
    expect(fanoutStateLabel("sending")).toBe("Sending");
    expect(fanoutStateLabel("complete")).toBe("Complete");
    expect(fanoutStateLabel("failed")).toBe("Failed");
    expect(fanoutStateLabel("other")).toBe("other");
  });

  it("projects groups and directory/member rows without auth subs", () => {
    const view = toGroupView(group, "Team Room");
    expect(view).toMatchObject({
      id: "g1",
      label: "team",
      displayName: "Team Room",
      kind: "room",
      kindLabel: "Room",
      postPolicy: "members",
      postPolicyLabel: "Any member can post",
      memberVisibility: "owners",
      memberVisibilityLabel: "Owners only",
      memberLimit: 50,
      memberCount: 3,
      membershipVersion: 4,
      role: "owner",
      roleLabel: "Owner",
      deleted: true,
      deletedAtLabel: "2027-01-15 08:00 UTC",
    });
    expect(JSON.stringify(view)).not.toContain("sub-");

    const active = toGroupView(
      {
        id: group.id,
        label: group.label,
        kind: group.kind,
        postPolicy: group.postPolicy,
        memberVisibility: group.memberVisibility,
        memberLimit: group.memberLimit,
        membershipVersion: group.membershipVersion,
        role: null,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
      },
      "Team",
    );
    expect(active.roleLabel).toBeUndefined();
    expect(active.memberCount).toBeUndefined();
    expect(active.deleted).toBe(false);
    expect(active.deletedAtLabel).toBeUndefined();

    const member = toGroupMemberRowView(
      { authSub: "sub-member", role: "member", addedAt: 1_700_000_000 },
      labels,
    );
    expect(member).toEqual({
      displayLabel: "App user",
      admin: false,
      role: "member",
      roleLabel: "Member",
      addedAtLabel: "2023-11-14 22:13 UTC",
    });
    expect(JSON.stringify(member)).not.toContain("sub-member");

    const participant = toThreadParticipantRowView(
      { authSub: "sub-recipient", addedAt: 1_700_000_000 },
      labels,
    );
    expect(participant).toEqual({
      displayLabel: "Peer User",
      admin: false,
      username: "peer",
      addedAtLabel: "2023-11-14 22:13 UTC",
    });
    expect(JSON.stringify(participant)).not.toContain("sub-recipient");
  });

  it("projects threads and conversation rows with visible-only parent lookups", () => {
    expect(toThreadView(thread, "Topic Thread")).toEqual({
      id: "t1",
      groupId: "g1",
      label: "topic",
      displayName: "Topic Thread",
      rootMessageId: "m1",
      createdAtLabel: "2023-11-14 22:13 UTC",
      updatedAtLabel: "2023-11-14 22:13 UTC",
    });
    expect(
      toThreadView({
        id: thread.id,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      }),
    ).toEqual({
      id: "t1",
      displayName: "Thread",
      createdAtLabel: "2023-11-14 22:13 UTC",
      updatedAtLabel: "2023-11-14 22:13 UTC",
    });

    const row = toConversationMessageRowView(listItem, labels, {
      threadDisplayName: "Topic Thread",
    });
    expect(row).toMatchObject({
      id: "m1",
      senderLabel: "Admin User",
      senderAdmin: true,
      subject: "Hello there",
      body: "Line one\nLine two",
      kind: "demo_note",
      state: "unread",
      stateLabel: "Unread",
      unread: true,
      threadId: "t1",
      threadDisplayName: "Topic Thread",
      replyToMessageId: "m0",
    });
    expect(row.parentReference).toBeUndefined();
    expect(row.parentHidden).toBeUndefined();
    expect(JSON.stringify(row)).not.toContain("sub-sender");
    expect(JSON.stringify(row)).not.toContain("secret-idempotency-key");

    const visible = toConversationMessageRowView(
      { message: { ...message, replyToMessageId: "m0" }, thread: { id: "t1" } },
      labels,
      { visibleParents: new Map([["m0", "Parent subject"]]) },
    );
    expect(visible.parentReference).toBe("Parent subject");
    expect(visible.parentHidden).toBeUndefined();
    expect(visible.state).toBeUndefined();
    expect(visible.threadDisplayName).toBeUndefined();

    const hidden = toConversationMessageRowView(
      { message: { ...message, replyToMessageId: "m0" } },
      labels,
      { visibleParents: new Map() },
    );
    expect(hidden.parentHidden).toBe(true);
    expect(hidden.parentReference).toBeUndefined();
  });

  it("projects outbox group/thread/fanout metadata and pagination cursors", () => {
    const view = toOutboxDetailView(
      {
        message,
        deliveries: [delivery],
        emailJobs: [],
        recipientLimit: 100,
        deliveriesHasMore: true,
        emailJobsHasMore: true,
        nextDeliveriesCursor: "dn",
        nextEmailJobsCursor: "en",
        deliverySummary: { unread: 1, read: 0, archived: 0, deleted: 0, total: 1 },
        emailJobSummary: { pending: 0, sending: 0, sent: 0, failed: 1, skipped: 0, total: 1 },
        group: {
          id: "g1",
          label: "team",
          kind: "list",
          postPolicy: "owners",
          memberVisibility: "owners",
        },
        thread: { id: "t1", label: "topic", rootMessageId: "m1" },
        fanout: {
          state: "failed",
          audienceKind: "group",
          groupId: "g1",
          membershipVersion: 4,
          recipientLimit: 100,
          targetCount: 10,
          deliveredCount: 9,
          attempts: 5,
          lastError: "db_busy",
          failedAt: 1_700_000_020,
        },
      },
      labels,
      { group: "Team Room", thread: "Topic Thread" },
    );
    expect(view.group).toEqual({
      id: "g1",
      label: "team",
      displayName: "Team Room",
      kind: "list",
      kindLabel: "List",
      postPolicy: "owners",
      postPolicyLabel: "Owners only",
      memberVisibility: "owners",
      memberVisibilityLabel: "Owners only",
    });
    expect(view.thread).toEqual({
      id: "t1",
      label: "topic",
      displayName: "Topic Thread",
      rootMessageId: "m1",
    });
    expect(view.fanout).toEqual({
      state: "failed",
      audienceKind: "group",
      audienceKindLabel: "Group snapshot",
      groupId: "g1",
      membershipVersion: 4,
      recipientLimit: 100,
      targetCount: 10,
      deliveredCount: 9,
      attempts: 5,
      lastError: "db_busy",
      failedAtLabel: "2023-11-14 22:13 UTC",
    });
    expect(view.deliverySummary).toEqual({
      unread: 1,
      read: 0,
      archived: 0,
      deleted: 0,
      total: 1,
    });
    expect(view.emailJobSummary).toEqual({
      pending: 0,
      sending: 0,
      sent: 0,
      failed: 1,
      skipped: 0,
      total: 1,
    });
    expect(view.nextDeliveriesCursor).toBe("dn");
    expect(view.nextEmailJobsCursor).toBe("en");
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("receiver");
    expect(serialized).not.toContain("sub-recipient");
  });

  it("projects fanout jobs and progress with retry and terminal flags", () => {
    const job = {
      messageId: "m1",
      audienceKind: "group" as const,
      groupId: "g1",
      state: "failed" as const,
      membershipVersion: 4,
      recipientLimit: 100,
      targetCount: 10,
      deliveredCount: 9,
      attempts: 5,
      lastError: "db_busy",
      failedAt: 1_700_000_020,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_020,
    };
    expect(toFanoutJobView(job)).toMatchObject({
      stateLabel: "Failed",
      canRetry: true,
      lastError: "db_busy",
      failedAtLabel: "2023-11-14 22:13 UTC",
    });
    expect(
      toFanoutJobView({
        messageId: job.messageId,
        audienceKind: "group",
        groupId: job.groupId,
        state: "pending",
        membershipVersion: job.membershipVersion,
        targetCount: job.targetCount,
        deliveredCount: job.deliveredCount,
        attempts: job.attempts,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
      }),
    ).toMatchObject({ stateLabel: "Pending", canRetry: false });

    expect(toOutboxFanoutProgressView(job)).toMatchObject({
      state: "failed",
      stateLabel: "Failed",
      complete: false,
      failed: true,
      lastError: "db_busy",
    });
    expect(
      toOutboxFanoutProgressView({
        state: "complete",
        audienceKind: "explicit",
        recipientLimit: 100,
        targetCount: 10,
        deliveredCount: 10,
        attempts: 1,
      }),
    ).toMatchObject({ complete: true, failed: false });
  });

  it("renders per-kind audience metadata and omits group fields for explicit audiences", () => {
    const explicitJob = {
      messageId: "m1",
      audienceKind: "explicit" as const,
      state: "failed" as const,
      recipientLimit: 100,
      targetCount: 10,
      deliveredCount: 9,
      attempts: 5,
      lastError: "db_busy",
      failedAt: 1_700_000_020,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_020,
    };
    const jobView = toFanoutJobView(explicitJob);
    expect(jobView).toMatchObject({
      audienceKind: "explicit",
      audienceKindLabel: "Explicit audience",
      stateLabel: "Failed",
    });
    expect(jobView).not.toHaveProperty("groupId");
    expect(jobView).not.toHaveProperty("membershipVersion");

    const progress = toOutboxFanoutProgressView(explicitJob);
    expect(progress).toMatchObject({
      audienceKind: "explicit",
      audienceKindLabel: "Explicit audience",
    });
    expect(progress).not.toHaveProperty("groupId");
    expect(progress).not.toHaveProperty("membershipVersion");

    const outboxView = toOutboxDetailView(
      {
        message,
        deliveries: [delivery],
        emailJobs: [],
        recipientLimit: 100,
        deliveriesHasMore: false,
        emailJobsHasMore: false,
        fanout: {
          state: "pending",
          audienceKind: "explicit",
          recipientLimit: 100,
          targetCount: 2,
          deliveredCount: 0,
          attempts: 0,
        },
      },
      labels,
    );
    expect(outboxView.fanout).toEqual({
      state: "pending",
      audienceKind: "explicit",
      audienceKindLabel: "Explicit audience",
      recipientLimit: 100,
      targetCount: 2,
      deliveredCount: 0,
      attempts: 0,
    });
    expect(audienceKindLabel("group")).toBe("Group snapshot");
    expect(audienceKindLabel("explicit")).toBe("Explicit audience");
    expect(audienceKindLabel("unknown")).toBe("unknown");
  });

  it("adds group/thread/reply context to inbox view and suppresses direct reply on group messages", () => {
    const detail: InboxDetail = {
      delivery,
      message: {
        ...message,
        groupId: "g1",
        threadId: "t1",
        replyToMessageId: "m0",
      },
    };
    const view = toInboxDetailView(detail, labels);
    expect(view).toMatchObject({
      groupId: "g1",
      threadId: "t1",
      replyToMessageId: "m0",
    });
    expect(view.reply).toBeUndefined();
  });
});
