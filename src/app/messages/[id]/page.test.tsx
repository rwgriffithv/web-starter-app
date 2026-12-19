import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
const config = new Map<string, string>();
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn((key: string) => config.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    config.set(key, value);
  }),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    isMessageConfigured: vi.fn(),
    getInboxItem: vi.fn(),
    getGroup: vi.fn(),
    getThread: vi.fn(),
  };
});
vi.mock("../threads/start-thread-form", () => ({
  StartThreadForm: (props: Record<string, unknown>) => (
    <div data-testid="start-thread-form" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("./inbox-actions", () => ({
  InboxActions: (props: { id: string; state: string }) => (
    <div data-testid="inbox-actions" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  getGroup,
  getInboxItem,
  getThread,
  isMessageConfigured,
} from "@/lib/message-client";
import {
  VIEWER,
  makeAppUser,
  makeDelivery,
  makeInboxDetail,
  makeMessage,
  makeServiceMessage,
} from "@/test/message-fixtures";
import { MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import { resolveUserLabels } from "../labels";
import InboxDetailPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockGetInboxItem = vi.mocked(getInboxItem);
const mockLabels = vi.mocked(resolveUserLabels);
const mockGetGroup = vi.mocked(getGroup);
const mockGetThread = vi.mocked(getThread);

const DELIVERY_ID = "22222222-2222-4222-8222-222222222222";

function renderPage(id = DELIVERY_ID) {
  return InboxDetailPage({ params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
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
      threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: false }],
    }),
  );
  mockGetInboxItem.mockResolvedValue(makeInboxDetail());
  mockGetGroup.mockResolvedValue({
    group: {
      id: "g1",
      label: "team",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: 20,
      membershipVersion: 1,
      role: "member",
      createdAt: 1,
      updatedAt: 1,
    },
  });
  mockGetThread.mockResolvedValue({
    thread: { id: "t1", groupId: "g1", label: "topic", createdAt: 1, updatedAt: 1 },
  });
  mockLabels.mockResolvedValue(
    new Map([
      [
        "sub-sender",
        {
          label: "Admin User",
          admin: true,
          canReply: true,
          username: "admin.user",
        },
      ],
    ]),
  );
});

describe("InboxDetailPage", () => {
  it("prompts signed-out visitors", async () => {
    mockUser.mockResolvedValue(null);
    render(await renderPage());
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
    expect(mockGetInboxItem).not.toHaveBeenCalled();
  });

  it("shows the not-configured state", async () => {
    mockConfigured.mockReturnValue(false);
    render(await renderPage());
    expect(
      screen.getByText("Messages are not configured for this deployment."),
    ).toBeInTheDocument();
  });

  it("renders sender label, Admin badge, You recipient, body, link, data, reply, and actions leaf props", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        delivery: makeDelivery({ id: DELIVERY_ID, state: "read" }),
        message: makeMessage({
          subject: "Hello there",
          body: "Line one\nLine two",
          actionUrl: "https://example.test/open",
          data: { ticket: 42 },
        }),
      }),
    );

    const { container } = render(await renderPage());
    expect(mockGetInboxItem).toHaveBeenCalledWith("session-token", DELIVERY_ID);
    expect(mockLabels).toHaveBeenCalledWith(["sub-sender"], {
      sub: VIEWER.sub,
      username: VIEWER.username,
    });
    expect(screen.getByRole("heading", { name: "Hello there" })).toBeInTheDocument();
    expect(screen.getByText("Admin User")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByText("Read")).toBeInTheDocument();
    expect(screen.getByText("Line one Line two")).toBeInTheDocument();
    const actionLink = screen.getByRole("link", { name: "Open link" });
    expect(actionLink).toHaveAttribute("href", "https://example.test/open");
    expect(actionLink).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/"ticket": 42/)).toBeInTheDocument();
    const reply = screen.getByRole("link", { name: "Reply" });
    expect(reply.getAttribute("href")).toBe(
      "/messages/new?to=admin.user&subject=Re%3A%20Hello%20there",
    );
    const actions = screen.getByTestId("inbox-actions");
    expect(JSON.parse(actions.getAttribute("data-props") ?? "{}")).toEqual({
      id: DELIVERY_ID,
      state: "read",
    });
    expect(container.textContent).not.toContain("sub-sender");
    expect(container.innerHTML).not.toContain("auth_sub");
    expect(container.innerHTML).not.toContain("senderPrincipal");
  });

  it("omits the Reply link for ineligible or service senders and unsafe links", async () => {
    mockLabels.mockResolvedValue(
      new Map([
        [
          "sub-sender",
          { label: "Banned User", admin: false, canReply: false, username: "banned" },
        ],
      ]),
    );
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        message: makeMessage({ actionUrl: "javascript:alert(1)" }),
      }),
    );
    const { unmount } = render(await renderPage());
    expect(screen.queryByRole("link", { name: "Reply" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open link" })).not.toBeInTheDocument();
    unmount();

    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        message: makeServiceMessage({ sourceApp: "app" }),
      }),
    );
    render(await renderPage());
    expect(screen.getByText("System (app)")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Reply" })).not.toBeInTheDocument();
  });

  it("uses archived nav and restores the correct detail view for archived items", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        delivery: makeDelivery({ state: "archived" }),
        message: makeMessage({ senderAuthSub: "sub-sender" }),
      }),
    );
    render(await renderPage());
    expect(screen.getByRole("link", { name: "Archived" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: /Back to archived/ })).toHaveAttribute(
      "href",
      "/messages?state=archived",
    );
    expect(
      JSON.parse(screen.getByTestId("inbox-actions").getAttribute("data-props") ?? "{}"),
    ).toEqual({ id: DELIVERY_ID, state: "archived" });
  });

  it("renders a uniform not-found state and an unavailable state with reload", async () => {
    mockGetInboxItem.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const { unmount } = render(await renderPage());
    expect(screen.getByRole("heading", { name: "Message not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to inbox" })).toHaveAttribute(
      "href",
      "/messages",
    );
    unmount();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetInboxItem.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage("some-id"));
    expect(screen.getByText("Messages are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/some-id",
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});


describe("InboxDetailPage conversation metadata", () => {
  it("renders group and thread links, suppresses direct reply for group messages, and reports thread_exists", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        message: makeMessage({
          groupId: "g1",
          threadId: "t1",
          replyToMessageId: "m0",
        }),
      }),
    );
    const { container } = render(
      await InboxDetailPage({
        params: Promise.resolve({ id: DELIVERY_ID }),
        searchParams: Promise.resolve({ threadExists: "1" }),
      }),
    );
    expect(mockGetGroup).toHaveBeenCalledWith("session-token", "member", "g1");
    expect(mockGetThread).toHaveBeenCalledWith("session-token", "member", "t1");
    expect(screen.getByText("This message already has a thread.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Team Room" })).toHaveAttribute(
      "href",
      "/messages/groups/g1",
    );
    expect(screen.getByRole("link", { name: "Topic Thread" })).toHaveAttribute(
      "href",
      "/messages/threads/t1",
    );
    expect(screen.getByText("An earlier message")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Reply" })).not.toBeInTheDocument();
    expect(container.querySelector('[data-testid="start-thread-form"]')).toBeNull();
    expect(container.innerHTML).not.toContain("sub-sender");
  });

  it("falls back on metadata errors and passes only bounded safe props to the start-thread form", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetInboxItem.mockResolvedValueOnce(
      makeInboxDetail({ message: makeMessage({ groupId: "g1", threadId: "t1" }) }),
    );
    mockGetGroup.mockRejectedValueOnce(new Error("group down"));
    mockGetThread.mockRejectedValueOnce(new Error("thread down"));
    const { container } = render(
      await InboxDetailPage({
        params: Promise.resolve({ id: DELIVERY_ID }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(screen.getByText("Group message")).toBeInTheDocument();
    expect(screen.getAllByText("Thread").length).toBeGreaterThan(0);
    expect(container.querySelector('[data-testid="start-thread-form"]')).toBeNull();
    expect(container.innerHTML).not.toContain("sub-sender");
    expect(container.innerHTML).not.toContain("cap-token");

    mockGetInboxItem.mockResolvedValueOnce(makeInboxDetail());
    const standalone = render(
      await InboxDetailPage({
        params: Promise.resolve({ id: DELIVERY_ID }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(
      JSON.parse(
        standalone.container
          .querySelector('[data-testid="start-thread-form"]')
          ?.getAttribute("data-props") ?? "{}",
      ),
    ).toMatchObject({
      rootMessageId: "11111111-1111-4111-8111-111111111111",
      initialSubject: "Re: Hello there",
      threadLabels: [{ label: "topic", displayName: "Topic Thread" }],
    });
    standalone.unmount();
    warn.mockRestore();
  });
});
