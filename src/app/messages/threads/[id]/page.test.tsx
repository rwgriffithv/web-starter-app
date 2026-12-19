import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const config = new Map<string, string>();
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn((key: string) => config.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    config.set(key, value);
  }),
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    isMessageConfigured: vi.fn(),
    getThread: vi.fn(),
    getGroup: vi.fn(),
    listThreadMessages: vi.fn(),
    listThreadParticipants: vi.fn(),
    listGroupMembers: vi.fn(),
    getAddress: vi.fn(),
  };
});
vi.mock("../../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("./reply-form", () => ({
  ThreadReplyForm: (props: Record<string, unknown>) => (
    <div data-testid="reply-form" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  getAddress,
  getGroup,
  getThread,
  isMessageConfigured,
  listGroupMembers,
  listThreadMessages,
  listThreadParticipants,
} from "@/lib/message-client";
import { MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import { makeAppUser } from "@/test/message-fixtures";
import { resolveUserLabels } from "../../labels";
import ThreadPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockThread = vi.mocked(getThread);
const mockGroup = vi.mocked(getGroup);
const mockMessages = vi.mocked(listThreadMessages);
const mockParticipants = vi.mocked(listThreadParticipants);
const mockMembers = vi.mocked(listGroupMembers);
const mockAddress = vi.mocked(getAddress);
const mockLabels = vi.mocked(resolveUserLabels);

const THREAD_ID = "55555555-5555-4555-8555-555555555555";

function thread(overrides: Record<string, unknown> = {}) {
  return {
    id: THREAD_ID,
    label: "topic",
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function listItem(id: string, subject: string, overrides: Record<string, unknown> = {}) {
  return {
    message: {
      id,
      sourceApp: "app",
      senderPrincipal: "user:sub-sender",
      senderAuthSub: "sub-sender",
      senderKind: "user" as const,
      kind: "demo_note",
      subject,
      body: `Body ${id}`,
      idempotencyKey: "secret-key",
      createdAt: 1_700_000_000,
      threadId: THREAD_ID,
      ...overrides,
    },
    delivery: {
      id: `d-${id}`,
      state: "unread" as const,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_000,
    },
  };
}

function renderPage(query: Record<string, string | string[] | undefined> = {}) {
  return ThreadPage({
    params: Promise.resolve({ id: THREAD_ID }),
    searchParams: Promise.resolve(query),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  config.clear();
  config.set(
    MESSAGE_LABELS_CONFIG_KEY,
    JSON.stringify({
      groups: [
        {
          label: "team",
          displayName: "Team Room",
          kind: "room",
          postPolicy: "members",
          memberVisibility: "members",
          createPolicy: "users",
          defaultForwardToEmail: false,
        },
      ],
      threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: true }],
    }),
  );
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockThread.mockResolvedValue({ thread: thread() });
  mockGroup.mockResolvedValue({
    group: {
      id: "g1",
      label: "team",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: 20,
      memberCount: 3,
      membershipVersion: 1,
      role: "member",
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_000,
    },
  });
  mockMessages.mockResolvedValue({
    messages: [
      listItem("m0", "Root subject"),
      listItem("m1", "Reply subject", { replyToMessageId: "m0" }),
    ],
    nextCursor: "mnext",
  });
  mockParticipants.mockResolvedValue({
    participants: [
      { authSub: "sub-viewer", addedAt: 1_700_000_001 },
      { authSub: "sub-peer", addedAt: 1_700_000_002 },
    ],
    nextCursor: "pnext",
  });
  mockMembers.mockResolvedValue({
    members: [
      { authSub: "sub-peer", role: "member", addedAt: 1_700_000_002 },
      { authSub: "sub-viewer", role: "owner", addedAt: 1_700_000_001 },
    ],
  });
  mockAddress.mockResolvedValue({
    address: "viewer@example.test",
    verified: true,
    forwardToEmail: true,
  });
  mockLabels.mockResolvedValue(
    new Map([
      ["sub-viewer", { label: "You", admin: false, canReply: true, username: "viewer" }],
      ["sub-peer", { label: "Peer User", admin: false, canReply: true, username: "peer" }],
      ["sub-sender", { label: "Sender User", admin: true, canReply: true, username: "sender" }],
    ]),
  );
});

describe("ThreadPage", () => {
  it("handles signed-out, unconfigured, missing thread, and invalid cursor states", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view threads.")).toBeInTheDocument();
    signedOut.unmount();

    mockConfigured.mockReturnValueOnce(false);
    const off = render(await renderPage());
    expect(screen.getByText("Messages are not configured for this deployment.")).toBeInTheDocument();
    off.unmount();

    mockThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const missing = render(await renderPage());
    expect(screen.getByText("This thread is not available.")).toBeInTheDocument();
    missing.unmount();

    mockThread.mockClear();
    render(await renderPage({ cursor: ["a", "b"] }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(mockThread).not.toHaveBeenCalled();
  });

  it("renders a standalone thread with participants, hidden parents, reply-to selection, and candidates", async () => {
    const { container } = render(
      await renderPage({
        replyTo: "m0",
        cursor: "mc",
        participantsCursor: "pc",
      }),
    );
    expect(mockParticipants).toHaveBeenCalledWith("session-token", "member", THREAD_ID, {
      limit: 200,
      cursor: "pc",
    });
    expect(mockMembers).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Topic Thread" })).toBeInTheDocument();
    expect(screen.getByText("Standalone thread")).toBeInTheDocument();
    expect(screen.getByText("Peer User")).toBeInTheDocument();
    expect(screen.getByText("@peer")).toBeInTheDocument();
    expect(screen.getByText("In reply to: Root subject")).toBeInTheDocument();
    const replyLinks = screen.getAllByRole("link", { name: "Reply to this message" });
    expect(replyLinks[0]).toHaveAttribute(
      "href",
      `/messages/threads/${THREAD_ID}?replyTo=m0&cursor=mc&participantsCursor=pc`,
    );
    expect(replyLinks.length).toBe(2);
    expect(replyLinks[1]).toHaveAttribute(
      "href",
      `/messages/threads/${THREAD_ID}?replyTo=m1&cursor=mc&participantsCursor=pc`,
    );
    expect(screen.getByRole("link", { name: "More participants" })).toHaveAttribute(
      "href",
      `/messages/threads/${THREAD_ID}?cursor=mc&participantsCursor=pnext`,
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      `/messages/threads/${THREAD_ID}?cursor=mnext&participantsCursor=pc`,
    );

    const replyProps = JSON.parse(
      screen.getByTestId("reply-form").getAttribute("data-props") ?? "{}",
    );
    expect(replyProps).toMatchObject({
      threadId: THREAD_ID,
      canForward: true,
      defaultForwardToEmail: true,
      replyToMessageId: "m0",
      replyToSubject: "Root subject",
      candidates: [{ username: "peer", label: "Peer User (@peer)" }],
    });
    expect(container.innerHTML).not.toContain("sub-peer");
    expect(container.innerHTML).not.toContain("sub-sender");
    expect(container.innerHTML).not.toContain("secret-key");
  });

  it("scans bounded participant pages when the viewer is not on the loaded page", async () => {
    mockParticipants.mockReset();
    mockParticipants
      .mockResolvedValueOnce({
        participants: [{ authSub: "sub-peer", addedAt: 1_700_000_002 }],
        nextCursor: "pnext",
      })
      .mockResolvedValueOnce({
        participants: [
          { authSub: "sub-other", addedAt: 1_700_000_003 },
          { authSub: "sub-viewer", addedAt: 1_700_000_001 },
        ],
      });
    render(await renderPage());
    expect(mockParticipants).toHaveBeenNthCalledWith(1, "session-token", "member", THREAD_ID, {
      limit: 200,
    });
    expect(mockParticipants).toHaveBeenNthCalledWith(2, "session-token", "member", THREAD_ID, {
      limit: 200,
      cursor: "pnext",
    });
    expect(screen.getByTestId("reply-form")).toBeInTheDocument();
  });

  it("scans from the first participant page when a later page is displayed", async () => {
    mockParticipants.mockReset();
    mockParticipants
      .mockResolvedValueOnce({
        // Displayed page (cursor pc) does not contain the viewer.
        participants: [{ authSub: "sub-other", addedAt: 1_700_000_004 }],
        nextCursor: "pnext-display",
      })
      .mockResolvedValueOnce({
        participants: [{ authSub: "sub-peer", addedAt: 1_700_000_002 }],
        nextCursor: "p2",
      })
      .mockResolvedValueOnce({
        participants: [{ authSub: "sub-viewer", addedAt: 1_700_000_001 }],
      });
    render(await renderPage({ participantsCursor: "pc" }));
    expect(mockParticipants).toHaveBeenNthCalledWith(1, "session-token", "member", THREAD_ID, {
      limit: 200,
      cursor: "pc",
    });
    expect(mockParticipants).toHaveBeenNthCalledWith(2, "session-token", "member", THREAD_ID, {
      limit: 200,
    });
    expect(mockParticipants).toHaveBeenNthCalledWith(3, "session-token", "member", THREAD_ID, {
      limit: 200,
      cursor: "p2",
    });
    expect(screen.getByTestId("reply-form")).toBeInTheDocument();
  });

  it("hides the standalone reply form when the viewer is absent from all participant pages", async () => {
    mockParticipants.mockReset();
    mockParticipants
      .mockResolvedValueOnce({
        participants: [{ authSub: "sub-peer", addedAt: 1_700_000_002 }],
        nextCursor: "pnext",
      })
      .mockResolvedValueOnce({
        participants: [{ authSub: "sub-other", addedAt: 1_700_000_003 }],
      });
    render(await renderPage());
    expect(mockParticipants).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("reply-form")).not.toBeInTheDocument();
    expect(screen.getByText(/Only thread participants can reply/)).toBeInTheDocument();
  });

  it("ignores replyTo values outside the visible page and handles error metadata reads", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockMessages.mockResolvedValueOnce({
      messages: [listItem("m1", "Reply subject", { replyToMessageId: "not-visible" })],
    });
    mockParticipants.mockResolvedValueOnce({ participants: [] });
    mockAddress.mockRejectedValueOnce(new Error("address down"));
    render(await renderPage({ replyTo: "not-visible" }));
    expect(screen.getByText("In reply to an earlier message")).toBeInTheDocument();
    expect(screen.getByText(/Only thread participants can reply/)).toBeInTheDocument();
    expect(screen.queryByTestId("reply-form")).not.toBeInTheDocument();
    warn.mockRestore();
  });

  it("renders group threads using directory visibility and posting policy", async () => {
    mockThread.mockResolvedValueOnce({ thread: thread({ groupId: "g1" }) });
    const { container } = render(await renderPage({ replyTo: "m1" }));
    expect(mockGroup).toHaveBeenCalledWith("session-token", "member", "g1");
    expect(mockMembers).toHaveBeenCalledWith("session-token", "member", "g1", { limit: 200 });
    expect(screen.getByText("Group thread")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Team Room" })).toHaveAttribute(
      "href",
      "/messages/groups/g1",
    );
    const replyProps = JSON.parse(
      screen.getByTestId("reply-form").getAttribute("data-props") ?? "{}",
    );
    expect(replyProps).toMatchObject({
      replyToMessageId: "m1",
      replyToSubject: "Reply subject",
      candidates: [{ username: "peer", label: "Peer User (@peer)" }],
    });
    expect(container.innerHTML).not.toContain("sub-peer");
  });

  it("denies group reply for owner-only posting or hidden metadata and surfaces load failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockThread.mockResolvedValueOnce({ thread: thread({ groupId: "g1" }) });
    mockGroup.mockResolvedValueOnce({
      group: {
        id: "g1",
        label: "team",
        kind: "list",
        postPolicy: "owners",
        memberVisibility: "owners",
        memberLimit: 20,
        memberCount: 3,
        membershipVersion: 1,
        role: "member",
        createdAt: 1_700_000_000,
        updatedAt: 1_700_000_000,
      },
    });
    const denied = render(await renderPage());
    expect(mockMembers).not.toHaveBeenCalled();
    expect(screen.getByText("You cannot reply in this thread.")).toBeInTheDocument();
    denied.unmount();

    mockThread.mockResolvedValueOnce({ thread: thread({ groupId: "g1" }) });
    mockGroup.mockRejectedValueOnce(new Error("group down"));
    mockMessages.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage());
    expect(screen.getByText("You cannot reply in this thread.")).toBeInTheDocument();
    expect(screen.getByText("Thread messages are unavailable right now.")).toBeInTheDocument();
    warn.mockRestore();
  });
});
