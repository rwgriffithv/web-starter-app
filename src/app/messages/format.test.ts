import { describe, expect, it } from "vitest";
import {
  E2EE_LIST_PLACEHOLDER,
  MESSAGE_FORMER_USER,
  MESSAGE_USER_FALLBACK,
  METADATA_LIST_PLACEHOLDER,
  contentPreviewKind,
  contentPreviewSubject,
  decodedContentView,
  deliveryStateLabel,
  fanoutStateLabel,
  audienceKindLabel,
  formatUtcTimestamp,
  groupKindLabel,
  groupRoleLabel,
  memberVisibilityLabel,
  opaqueContentView,
  postPolicyLabel,
  prettyJsonData,
  protectionLabel,
  recipientDisplayLabel,
  replySubjectFor,
  safeHttpUrl,
  senderDisplayLabel,
  toConversationMessageRowView,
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
import type {
  Delivery,
  FanoutAdminJob,
  Message,
  MessageGroup,
  MessageListItem,
  OutboxDetail,
  Thread,
} from "@/lib/message-client";
import type { MessageStructuredPayload } from "@/lib/message-crypto-protocol";

const NOW = 1_700_000_000;
const payload: MessageStructuredPayload = {
  kind: "demo_note",
  subject: "Hello",
  body: "Body text",
  data: { ticket: 7, nested: { ok: true } },
  actionUrl: "https://app.example.test/action?x=1",
};

const message: Message = {
  id: "m1",
  sourceApp: "app",
  senderPrincipal: "user:sub-sender",
  senderAuthSub: "sub-sender",
  senderKind: "user",
  contentProtection: "plaintext",
  idempotencyKey: "secret-key",
  createdAt: NOW,
};

const delivery: Delivery = {
  id: "d1",
  messageId: "m1",
  recipientAuthSub: "sub-recipient",
  state: "unread",
  createdAt: NOW,
  updatedAt: NOW,
};

const labels = new Map([
  ["sub-sender", { label: "Sender User", admin: false, username: "sender" }],
  ["sub-recipient", { label: "Recipient Admin", admin: true, username: "recipient" }],
]);

describe("format helpers", () => {
  it("formats timestamps, states, protection, and enum labels", () => {
    expect(formatUtcTimestamp(NOW)).toBe("2023-11-14 22:13 UTC");
    expect(formatUtcTimestamp(Number.NaN)).toBe("Unknown time");
    expect(deliveryStateLabel("unread")).toBe("Unread");
    expect(deliveryStateLabel("read")).toBe("Read");
    expect(deliveryStateLabel("archived")).toBe("Archived");
    expect(protectionLabel("e2ee")).toBe("End-to-end encrypted");
    expect(protectionLabel("managed")).toBe("Managed encryption");
    expect(protectionLabel("plaintext")).toBe("Plaintext");
    expect(groupKindLabel("direct")).toBe("Direct");
    expect(groupKindLabel("custom")).toBe("custom");
    expect(postPolicyLabel("owners")).toContain("Owners");
    expect(memberVisibilityLabel("members")).toContain("Members");
    expect(groupRoleLabel("owner")).toBe("Owner");
    expect(fanoutStateLabel("failed")).toBe("Failed");
    expect(fanoutStateLabel("other")).toBe("other");
    expect(audienceKindLabel("group")).toBe("Group snapshot");
  });

  it("validates action URLs and serializes optional data safely", () => {
    expect(safeHttpUrl("https://app.example.test/x?a=1")).toBe(
      "https://app.example.test/x?a=1",
    );
    expect(safeHttpUrl("http://example.test")).toBe("http://example.test");
    for (const bad of [
      "javascript:alert(1)",
      "ftp://example.test",
      "https://user:pass@example.test",
      "https://example.test/a b",
      "not a url",
      "",
      undefined,
    ]) {
      expect(safeHttpUrl(bad)).toBeNull();
    }
    expect(prettyJsonData(payload.data)).toBe('{\n  "ticket": 7,\n  "nested": {\n    "ok": true\n  }\n}');
    expect(prettyJsonData(undefined)).toBeNull();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(prettyJsonData(cyclic)).toBeNull();
  });

  it("derives sender/recipient labels and reply subjects without raw subs", () => {
    expect(senderDisplayLabel(message, labels)).toEqual({
      label: "Sender User",
      admin: false,
    });
    expect(
      senderDisplayLabel({ ...message, senderAuthSub: "sub-missing" }, labels),
    ).toEqual({ label: MESSAGE_USER_FALLBACK, admin: false });
    expect(
      senderDisplayLabel(
        {
          senderKind: "service",
          sourceApp: "app",
        },
        labels,
      ),
    ).toEqual({ label: "System (app)", admin: false });
    expect(recipientDisplayLabel("sub-recipient", labels)).toEqual({
      label: "Recipient Admin",
      admin: true,
    });
    expect(recipientDisplayLabel("sub-missing", labels).label).toBe(MESSAGE_USER_FALLBACK);
    expect(MESSAGE_FORMER_USER).toBe("Former user");
    expect(replySubjectFor("x".repeat(250))).toHaveLength(200);
    expect(replySubjectFor("Hi")).toBe("Re: Hi");
  });
});

describe("content views and previews", () => {
  it("builds decoded, E2EE, and metadata opaque previews", () => {
    const decoded = decodedContentView("managed", payload);
    expect(decoded).toEqual({ protection: "managed", state: "decoded", ...payload });
    expect(contentPreviewSubject(decoded)).toBe("Hello");
    expect(contentPreviewKind(decoded)).toBe("demo_note");
    expect(contentPreviewSubject(opaqueContentView("e2ee", "e2ee"))).toBe(E2EE_LIST_PLACEHOLDER);
    expect(contentPreviewSubject(opaqueContentView("plaintext", "metadata"))).toBe(
      METADATA_LIST_PLACEHOLDER,
    );
    expect(contentPreviewSubject(opaqueContentView("managed", "invalid"))).toBe(
      "Message unavailable",
    );
    expect(contentPreviewKind(opaqueContentView("managed", "metadata"))).toBe(
      "Managed encryption",
    );
    const envelope = opaqueContentView("e2ee", "e2ee", "envelope-value");
    expect(envelope.contentEnvelope).toBe("envelope-value");
    expect(opaqueContentView("e2ee", "metadata", "ignored")).not.toHaveProperty(
      "contentEnvelope",
    );
  });
});

describe("inbox and outbox mappers", () => {
  it("maps inbox list/detail rows with previews, safety, group, and thread context", () => {
    const listRow = toInboxListRowView(
      { delivery, message },
      labels,
      decodedContentView("managed", payload),
    );
    expect(listRow).toMatchObject({
      id: "d1",
      senderLabel: "Sender User",
      subject: "Hello",
      kind: "demo_note",
      protection: "managed",
      protectionLabel: "Managed encryption",
      stateLabel: "Unread",
      unread: true,
    });
    expect(JSON.stringify(listRow)).not.toContain("sub-sender");
    expect(
      toInboxListRowView({ delivery, message }, labels).subject,
    ).toBe(METADATA_LIST_PLACEHOLDER);

    const detail = toInboxDetailView(
      { delivery, message: { ...message, groupId: "g1", threadId: "t1", replyToMessageId: "m0" } },
      labels,
      decodedContentView("plaintext", payload),
    );
    expect(detail).toMatchObject({
      messageId: "m1",
      deliveryId: "d1",
      recipientLabel: "You",
      actionUrl: payload.actionUrl,
      groupId: "g1",
      threadId: "t1",
      replyToMessageId: "m0",
    });
    expect(detail.dataJson).toContain('"ticket": 7');
    expect(JSON.stringify(detail)).not.toContain("sub-recipient");
    const unsafe = toInboxDetailView(
      { delivery, message },
      labels,
      decodedContentView("plaintext", { ...payload, actionUrl: "javascript:alert(1)" }),
    );
    expect(unsafe).not.toHaveProperty("actionUrl");
    expect(unsafe).not.toHaveProperty("dataJson", undefined);
  });

  it("maps outbox list/detail including group, thread, fanout and sender-only retry rule", () => {
    expect(toOutboxListRowView(message).subject).toBe(METADATA_LIST_PLACEHOLDER);
    const detail: OutboxDetail = {
      message: { ...message, groupId: "g1", threadId: "t1" },
      deliveries: [delivery],
      group: {
        id: "g1",
        label: "team",
        kind: "room",
        displayName: "Team",
        contentProtection: "managed",
        postPolicy: "members",
        memberVisibility: "members",
      },
      thread: {
        id: "t1",
        label: "general",
        rootMessageId: "m0",
        contentProtection: "managed",
        replyCount: 3,
      },
      fanout: {
        state: "failed",
        audienceKind: "explicit",
        recipientLimit: 10,
        targetCount: 2,
        deliveredCount: 1,
        attempts: 1,
        lastError: "failed",
        failedAt: NOW,
      },
      recipientLimit: 10,
      deliverySummary: { unread: 1, read: 0, archived: 0, deleted: 0, total: 1 },
      nextDeliveriesCursor: "next",
      deliveriesHasMore: true,
    };
    const view = toOutboxDetailView(
      detail,
      labels,
      { group: "Team Room", thread: "General" },
      decodedContentView("managed", payload),
      { senderCanRetry: true },
    );
    expect(view).toMatchObject({
      messageId: "m1",
      subject: "Hello",
      protectionLabel: "Managed encryption",
      senderCanRetry: true,
      deliveriesHasMore: true,
      nextDeliveriesCursor: "next",
    });
    expect(view.group).toMatchObject({
      displayName: "Team Room",
      protectionLabel: "Managed encryption",
      kindLabel: "Room",
    });
    expect(view.thread).toMatchObject({
      displayName: "General",
      rootMessageId: "m0",
    });
    expect(view.fanout).toMatchObject({
      state: "failed",
      lastError: "failed",
    });
    expect(view.fanout).not.toHaveProperty("stateLabel");
    expect(view.deliveries[0]).toMatchObject({
      recipientLabel: "Recipient Admin",
      recipientAdmin: true,
    });
    expect(JSON.stringify(view)).not.toContain("sub-recipient");
    expect(JSON.stringify(view)).not.toContain("secret-key");
    expect(view).not.toHaveProperty("emailJobs");

    const { senderAuthSub: _omitted, ...serviceMessage } = {
      ...message,
      senderKind: "service" as const,
    };
    const service = toOutboxDetailView(
      { ...detail, message: serviceMessage },
      labels,
      undefined,
      undefined,
      { senderCanRetry: true },
    );
    expect(service.senderCanRetry).toBe(false);
    const complete = toOutboxDetailView(
      { ...detail, fanout: { ...detail.fanout!, state: "complete" } },
      labels,
      undefined,
      undefined,
      { senderCanRetry: true },
    );
    expect(complete.senderCanRetry).toBe(false);
  });
});

describe("group, thread, directory, and fanout views", () => {
  const group: MessageGroup = {
    id: "g1",
    label: "team",
    kind: "room",
    displayName: "Team",
    contentProtection: "e2ee",
    postPolicy: "members",
    memberVisibility: "owners",
    memberLimit: 20,
    memberCount: 3,
    membershipVersion: 2,
    role: "owner",
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: NOW + 1,
  };
  const thread: Thread = {
    id: "t1",
    groupId: "g1",
    label: "general",
    rootMessageId: "m1",
    contentProtection: "e2ee",
    createdAt: NOW,
    updatedAt: NOW,
  };

  it("maps groups, members, participants, and threads without auth subs", () => {
    const view = toGroupView(group, "Team Room");
    expect(view).toMatchObject({
      displayName: "Team Room",
      kindLabel: "Room",
      protectionLabel: "End-to-end encrypted",
      roleLabel: "Owner",
      deleted: true,
    });
    expect(view).toHaveProperty("deletedAtLabel");
    const { deletedAt: _deletedAt, ...groupWithoutDeletedAt } = group;
    const noRole = toGroupView({ ...groupWithoutDeletedAt, role: null }, "Team");
    expect(noRole).not.toHaveProperty("roleLabel");
    expect(noRole.deleted).toBe(false);

    const member = toGroupMemberRowView(
      { authSub: "sub-sender", role: "owner", addedAt: NOW },
      labels,
    );
    expect(member).toMatchObject({
      displayLabel: "Sender User",
      admin: false,
      username: "sender",
      roleLabel: "Owner",
    });
    expect(JSON.stringify(member)).not.toContain("sub-sender");
    const participant = toThreadParticipantRowView(
      { authSub: "sub-recipient", addedAt: NOW },
      labels,
    );
    expect(participant).toMatchObject({
      displayLabel: "Recipient Admin",
      admin: true,
      username: "recipient",
    });
    const missing = toThreadParticipantRowView({ authSub: "sub-missing", addedAt: NOW }, labels);
    expect(missing.displayLabel).toBe(MESSAGE_USER_FALLBACK);

    const threadView = toThreadView(thread, "General");
    expect(threadView).toMatchObject({
      displayName: "General",
      rootMessageId: "m1",
      contentProtection: "e2ee",
      protectionLabel: "End-to-end encrypted",
    });
    const { label: _label, ...unlabeledThread } = thread;
    expect(toThreadView(unlabeledThread, undefined).displayName).toBe("Thread");
  });

  it("maps conversation rows with metadata/E2EE previews and visible-only parents", () => {
    const item: MessageListItem = {
      message: { ...message, replyToMessageId: "m0" },
      delivery: { id: "d1", state: "unread", createdAt: NOW, updatedAt: NOW },
      thread: {
        id: "t1",
        rootMessageId: "m0",
        contentProtection: "e2ee",
        replyCount: 2,
      },
    };
    const parentRow = toConversationMessageRowView(
      item,
      labels,
      {
        threadDisplayName: "General",
        visibleParents: new Map([["m0", "Root subject"]]),
        content: decodedContentView("plaintext", payload),
      },
    );
    expect(parentRow).toMatchObject({
      id: "m1",
      subject: "Hello",
      body: "Body text",
      threadId: "t1",
      threadRootMessageId: "m0",
      threadReplyCount: 2,
      threadDisplayName: "General",
      replyToMessageId: "m0",
      parentReference: "Root subject",
      contentState: "decoded",
    });
    expect(parentRow.dataJson).toContain('"ticket": 7');
    expect(parentRow.actionUrl).toBe(payload.actionUrl);
    expect(JSON.stringify(parentRow)).not.toContain("sub-sender");

    const hiddenRow = toConversationMessageRowView(
      item,
      labels,
      { visibleParents: new Map() },
    );
    expect(hiddenRow.parentHidden).toBe(true);
    expect(hiddenRow).not.toHaveProperty("parentReference");
    expect(hiddenRow.contentState).toBe("metadata");

    const e2eeRow = toConversationMessageRowView(
      {
        ...item,
        message: {
          ...message,
          contentProtection: "e2ee",
          contentEnvelope: "e2ee-envelope",
        },
      },
      labels,
    );
    expect(e2eeRow).toMatchObject({
      protection: "e2ee",
      contentState: "e2ee",
      contentEnvelope: "e2ee-envelope",
      subject: E2EE_LIST_PLACEHOLDER,
    });
    expect(e2eeRow).not.toHaveProperty("dataJson");
  });

  it("maps fanout jobs and progress without a retry flag", () => {
    const job: FanoutAdminJob = {
      messageId: "m1",
      audienceKind: "group",
      groupId: "g1",
      state: "failed",
      membershipVersion: 2,
      targetCount: 3,
      deliveredCount: 1,
      attempts: 2,
      lastError: "failed",
      failedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const view = toFanoutJobView(job);
    expect(view).toMatchObject({
      messageId: "m1",
      audienceKindLabel: "Group snapshot",
      stateLabel: "Failed",
      canRetry: false,
      membershipVersion: 2,
    });
    expect(view.failedAtLabel).toBe(formatUtcTimestamp(NOW));
    const {
      groupId: _groupId,
      membershipVersion: _membershipVersion,
      lastError: _lastError,
      failedAt: _failedAt,
      ...minimalJob
    } = job;
    const minimal = toFanoutJobView(minimalJob);
    expect(minimal).not.toHaveProperty("groupId");
    expect(minimal).not.toHaveProperty("membershipVersion");
    expect(minimal).not.toHaveProperty("lastError");
    expect(minimal).not.toHaveProperty("failedAtLabel");

    const progress = toOutboxFanoutProgressView({
      state: "complete",
      audienceKind: "explicit",
      recipientLimit: 10,
      targetCount: 1,
      deliveredCount: 1,
      attempts: 1,
    });
    expect(progress).toMatchObject({
      stateLabel: "Complete",
      audienceKindLabel: "Explicit audience",
      complete: true,
      failed: false,
    });
    expect(progress).not.toHaveProperty("lastError");
    const failed = toOutboxFanoutProgressView({
      state: "failed",
      audienceKind: "group",
      groupId: "g1",
      membershipVersion: 2,
      recipientLimit: 10,
      targetCount: 1,
      deliveredCount: 0,
      attempts: 1,
      lastError: "boom",
      failedAt: NOW,
    });
    expect(failed).toMatchObject({ failed: true, complete: false, lastError: "boom" });
    expect(failed).toHaveProperty("failedAtLabel");
  });
});
