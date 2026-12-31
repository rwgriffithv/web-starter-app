import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, type Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import {
  deleteConversation,
  fetchConversationDetail,
  fetchInboxDetail,
  fetchOutboxDetail,
  fetchThreadDetail,
} from "../api";
import { DELETED_E2EE_CONFIRM_MESSAGE, DELETED_E2EE_HISTORY_MESSAGE } from "../errors";
import type {
  ConversationDetailData,
  InboxDetailData,
  Message,
  MessageGroup,
  OutboxDetailData,
  ThreadDetailData,
} from "../types";
import ConversationDetailView from "./ConversationDetailView.vue";
import InboxDetailView from "./InboxDetailView.vue";
import OutboxDetailView from "./OutboxDetailView.vue";
import ThreadDetailView from "./ThreadDetailView.vue";

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    fetchConversationDetail: vi.fn<typeof actual.fetchConversationDetail>(),
    deleteConversation: vi.fn<typeof actual.deleteConversation>(),
    fetchThreadDetail: vi.fn<typeof actual.fetchThreadDetail>(),
    fetchInboxDetail: vi.fn<typeof actual.fetchInboxDetail>(),
    fetchOutboxDetail: vi.fn<typeof actual.fetchOutboxDetail>(),
  };
});

const fetchConversationMock = vi.mocked(fetchConversationDetail);
const deleteConversationMock = vi.mocked(deleteConversation);
const fetchThreadMock = vi.mocked(fetchThreadDetail);
const fetchInboxMock = vi.mocked(fetchInboxDetail);
const fetchOutboxMock = vi.mocked(fetchOutboxDetail);

const E2eeGroupSetupStub = defineComponent({
  name: "E2eeGroupSetup",
  template: '<div class="e2ee-group-setup" />',
});

const E2eeMessageContentStub = defineComponent({
  name: "E2eeMessageContent",
  props: { groupDeleted: { type: Boolean, default: false } },
  template: '<div class="e2ee-message" />',
});

const SecureMessageFormStub = defineComponent({
  name: "SecureMessageForm",
  template: '<div class="secure-message-form" />',
});

const InboxActionsStub = defineComponent({
  name: "InboxActions",
  template: '<div class="inbox-actions" />',
});

const STUBS: Record<string, Component | boolean> = {
  E2eeGroupSetup: E2eeGroupSetupStub,
  E2eeMessageContent: E2eeMessageContentStub,
  SecureMessageForm: SecureMessageFormStub,
  InboxActions: InboxActionsStub,
  FanoutRetryButton: true,
};

function signIn(): void {
  const auth = useAuthStore();
  auth.user = {
    sub: "owner-1",
    username: "owner",
    name: "Owner",
    bannedUntil: null,
    banReason: null,
    role: "guest",
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function group(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: "group-1",
    label: "general",
    displayName: "General",
    contentProtection: "e2ee",
    postPolicy: "members",
    memberVisibility: "members",
    memberLimit: 20,
    memberCount: 1,
    membershipVersion: 1,
    role: "owner",
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function e2eeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: "msg-1",
    sourceApp: "app",
    senderPrincipal: "user",
    senderKind: "user",
    contentProtection: "e2ee",
    contentEnvelope: "ciphertext",
    createdAt: 1_700_000_000,
    groupId: "group-1",
    ...overrides,
  };
}

function conversationData(overrides: Partial<MessageGroup> = {}): ConversationDetailData {
  const currentGroup = group(overrides);
  return {
    configured: true,
    group: currentGroup,
    mode: currentGroup.role === "owner" ? "owner" : "member",
    membershipRole: currentGroup.role,
    readScope: "member",
    messages: [],
    members: [{ authSub: "owner-1", role: "owner", addedAt: 1_700_000_000 }],
    labels: { "owner-1": { label: "Owner", admin: false, canReply: true, username: "owner" } },
    ownWrap: null,
    coverageComplete: true,
  };
}

function threadData(deletedAt?: number): ThreadDetailData {
  const message = e2eeMessage({ threadId: "thread-1" });
  return {
    thread: {
      id: "thread-1",
      groupId: "group-1",
      label: "general",
      rootMessageId: "msg-1",
      contentProtection: "e2ee",
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_000,
    },
    messages: [{ message }],
    rootItem: { message },
    participants: [],
    group: group({
      role: "member",
      ...(deletedAt === undefined ? {} : { deletedAt }),
    }),
    membershipRole: "member",
    readScope: "member",
    ownWrap: null,
    coverageComplete: true,
    canPost: false,
    sourceApp: "app",
    labels: {},
  };
}

function inboxData(deletedAt?: number): InboxDetailData {
  return {
    detail: {
      message: e2eeMessage(),
      delivery: {
        id: "delivery-1",
        messageId: "msg-1",
        recipientAuthSub: "owner-1",
        state: "unread",
        createdAt: 1_700_000_000,
        updatedAt: 1_700_000_000,
      },
    },
    labels: {},
    group: group({
      role: "member",
      ...(deletedAt === undefined ? {} : { deletedAt }),
    }),
    thread: null,
    ownWrap: null,
    coverageComplete: true,
    canPost: false,
  };
}

function outboxData(groupDeleted: boolean): OutboxDetailData {
  return {
    detail: {
      message: e2eeMessage({ senderAuthSub: "owner-1" }),
      deliveries: [],
      group: {
        id: "group-1",
        label: "general",
        displayName: "General",
        contentProtection: "e2ee",
        postPolicy: "members",
        memberVisibility: "members",
      },
      recipientLimit: 1,
      deliveriesHasMore: false,
    },
    labels: {},
    ownWrap: null,
    groupDeleted,
  };
}

async function mountAt(component: Component, path: string): Promise<VueWrapper> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/messages/:id", component: { template: "<div />" } },
      { path: "/messages/threads/:id", component: { template: "<div />" } },
      { path: "/messages/inbox/:id", component: { template: "<div />" } },
      { path: "/messages/outbox/:id", component: { template: "<div />" } },
      { path: "/:pathMatch(.*)*", component: { template: "<div />" } },
    ],
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(component, {
    global: {
      plugins: [router],
      stubs: STUBS,
    },
  });
  await flushPromises();
  return wrapper;
}

function submitButtonForm(wrapper: VueWrapper, text: string): Promise<void> {
  const button = wrapper.findAll("button").find((item) => item.text().includes(text));
  if (button === undefined) throw new Error(`missing button containing ${text}`);
  const form = button.element.closest("form");
  if (form === null) throw new Error(`missing form for ${text}`);
  const wrapperForm = wrapper.findAll("form").find((item) => item.element === form);
  if (wrapperForm === undefined) throw new Error(`missing form wrapper for ${text}`);
  return wrapperForm.trigger("submit");
}

beforeEach(() => {
  setActivePinia(createPinia());
  fetchConversationMock.mockReset();
  deleteConversationMock.mockReset();
  fetchThreadMock.mockReset();
  fetchInboxMock.mockReset();
  fetchOutboxMock.mockReset();
  signIn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("E2EE deletion UI", () => {
  it("warns E2EE owners that wraps are deleted and history becomes permanently unreadable", async () => {
    fetchConversationMock.mockResolvedValueOnce(conversationData());
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    const wrapper = await mountAt(ConversationDetailView, "/messages/group-1");
    await submitButtonForm(wrapper, "Delete conversation");

    expect(confirm).toHaveBeenCalledWith(DELETED_E2EE_CONFIRM_MESSAGE);
    expect(confirm.mock.calls[0]?.[0]).toContain("key wraps will be deleted");
    expect(confirm.mock.calls[0]?.[0]).toContain("permanently unreadable");
    expect(deleteConversationMock).not.toHaveBeenCalled();
  });

  it("keeps readable-history wording for non-E2EE delete confirmation", async () => {
    fetchConversationMock.mockResolvedValueOnce(
      conversationData({ contentProtection: "plaintext" }),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    const wrapper = await mountAt(ConversationDetailView, "/messages/group-1");
    await submitButtonForm(wrapper, "Delete conversation");

    const message = confirm.mock.calls[0]?.[0] ?? "";
    expect(message).toContain("Members may retain readable history");
    expect(message).not.toBe(DELETED_E2EE_CONFIRM_MESSAGE);
  });

  it("shows an unrecoverable deleted-E2EE notice in conversation and hides setup", async () => {
    fetchConversationMock.mockResolvedValueOnce(conversationData({ deletedAt: 1_700_000_100 }));

    const wrapper = await mountAt(ConversationDetailView, "/messages/group-1");
    const text = wrapper.text();

    expect(text).toContain(DELETED_E2EE_HISTORY_MESSAGE);
    expect(text).not.toMatch(/repair|restore/i);
    expect(wrapper.find(".e2ee-group-setup").exists()).toBe(false);
    expect(
      wrapper.findAll("button").some((item) => item.text().includes("Delete conversation")),
    ).toBe(false);
  });

  it("shows the unrecoverable notice in a deleted-E2EE thread", async () => {
    fetchThreadMock.mockResolvedValueOnce(threadData(1_700_000_100));

    const wrapper = await mountAt(ThreadDetailView, "/messages/threads/thread-1");
    const text = wrapper.text();

    expect(text).toContain(DELETED_E2EE_HISTORY_MESSAGE);
    expect(text).not.toMatch(/repair|restore/i);
  });

  it("shows the unrecoverable notice in a deleted-E2EE inbox detail", async () => {
    fetchInboxMock.mockResolvedValueOnce(inboxData(1_700_000_100));

    const wrapper = await mountAt(InboxDetailView, "/messages/inbox/delivery-1");
    const text = wrapper.text();

    expect(text).toContain(DELETED_E2EE_HISTORY_MESSAGE);
    expect(text).not.toMatch(/repair|restore/i);
  });

  it("shows the unrecoverable notice in deleted-E2EE outbox detail and hides reply", async () => {
    fetchOutboxMock.mockResolvedValueOnce(outboxData(true));

    const wrapper = await mountAt(OutboxDetailView, "/messages/outbox/msg-1");
    const text = wrapper.text();

    expect(text).toContain(DELETED_E2EE_HISTORY_MESSAGE);
    expect(text).not.toContain("open with an encryption key setup");
    expect(text).not.toContain("Reply in thread");
    expect(wrapper.find(".secure-message-form").exists()).toBe(false);
    expect(text).not.toMatch(/repair|restore/i);
  });

  it("keeps missing-wrap copy distinct from deleted-E2EE outbox copy", async () => {
    fetchOutboxMock.mockResolvedValueOnce(outboxData(false));

    const wrapper = await mountAt(OutboxDetailView, "/messages/outbox/msg-1");
    const text = wrapper.text();

    expect(text).toContain("open with an encryption key setup to decrypt");
    expect(text).not.toContain(DELETED_E2EE_HISTORY_MESSAGE);
  });
});
