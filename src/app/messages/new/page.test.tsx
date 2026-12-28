import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return { ...actual, isMessageConfigured: vi.fn() };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return { ...actual, getCryptoReadiness: vi.fn() };
});
vi.mock("@/lib/message-labels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-labels")>();
  return {
    ...actual,
    getMessageLabelCatalog: vi.fn(),
    getMessageGroupNonAdminCap: vi.fn(),
  };
});
vi.mock("./send-form", () => ({
  SendMessageForm: (props: Record<string, unknown>) => (
    <div data-testid="send-form" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("../create-conversation-form", () => ({
  CreateConversationForm: (props: Record<string, unknown>) => (
    <div data-testid="create-group-form" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import { isMessageConfigured } from "@/lib/message-client";
import {
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
  type MessageLabelCatalog,
} from "@/lib/message-labels";
import { makeAppUser } from "@/test/message-fixtures";
import NewConversationPage, { metadata } from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockReadiness = vi.mocked(getCryptoReadiness);
const mockCatalog = vi.mocked(getMessageLabelCatalog);
const mockCap = vi.mocked(getMessageGroupNonAdminCap);

const catalog: MessageLabelCatalog = {
  groups: [
    {
      label: "general",
      displayName: "General",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    },
  ],
  threads: [{ label: "general", displayName: "Topic Thread" }],
};

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return NewConversationPage({ searchParams: Promise.resolve(params) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockReadiness.mockReturnValue({
    identity: null,
    backup: null,
    ready: false,
    backupVersion: null,
  });
  mockCatalog.mockReturnValue(catalog);
  mockCap.mockReturnValue(20);
});

describe("NewConversationPage", () => {
  it("sets no-referrer and noindex metadata", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("prompts signed-out visitors and shows not-configured state without loading group types", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage({ type: "group" }));
    expect(screen.getByText("Sign in to start a conversation.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(mockReadiness).not.toHaveBeenCalled();
    expect(mockCatalog).not.toHaveBeenCalled();
    signedOut.unmount();

    mockConfigured.mockReturnValue(false);
    render(await renderPage({ type: "group" }));
    expect(screen.getByText("Messages are not configured for this deployment.")).toBeInTheDocument();
    expect(mockReadiness).not.toHaveBeenCalled();
    expect(mockCatalog).not.toHaveBeenCalled();
  });

  it("defaults to Direct message with one-or-more helper and viewer readiness", async () => {
    const { container, unmount } = render(await renderPage());
    expect(screen.getByRole("link", { name: "Direct message" })).toHaveAttribute(
      "href",
      "/messages/new",
    );
    expect(screen.getByRole("link", { name: "Direct message" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Group" })).toHaveAttribute(
      "href",
      "/messages/new?type=group",
    );
    expect(screen.getByRole("link", { name: "Group" })).not.toHaveAttribute("aria-current");
    expect(
      screen.getByText("Message one or more people. This starts a fresh conversation each time."),
    ).toBeInTheDocument();
    expect(screen.getByText(/Open an existing conversation/)).toBeInTheDocument();
    expect(screen.getByText(/controlled by each recipient/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Start a direct message" })).toBeInTheDocument();
    expect(
      JSON.parse(
        container.querySelector('[data-testid="send-form"]')?.getAttribute("data-props") ?? "{}",
      ),
    ).toEqual({ viewerReady: false });
    expect(container.querySelector('[data-testid="create-group-form"]')).toBeNull();
    expect(mockCatalog).not.toHaveBeenCalled();
    expect(container.innerHTML).not.toContain("sub-viewer");
    unmount();

    mockReadiness.mockReturnValue({
      identity: {} as never,
      backup: {} as never,
      ready: true,
      backupVersion: 1,
    });
    const ready = render(await renderPage());
    expect(
      JSON.parse(
        ready.container.querySelector('[data-testid="send-form"]')?.getAttribute("data-props") ??
          "{}",
      ),
    ).toEqual({ viewerReady: true });
  });

  it("falls back to Direct message for unknown or repeated mode values", async () => {
    const unknown = render(await renderPage({ type: "unknown" }));
    expect(unknown.container.querySelector('[data-testid="send-form"]')).not.toBeNull();
    expect(unknown.container.querySelector('[data-testid="create-group-form"]')).toBeNull();
    unknown.unmount();

    const repeated = render(await renderPage({ type: ["group", "group"] }));
    expect(repeated.container.querySelector('[data-testid="send-form"]')).not.toBeNull();
    expect(repeated.container.querySelector('[data-testid="create-group-form"]')).toBeNull();
  });

  it("renders the Group form with catalog groups and non-admin cap", async () => {
    const { container } = render(await renderPage({ type: "group" }));
    expect(screen.getByRole("link", { name: "Direct message" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(screen.getByRole("link", { name: "Group" })).toHaveAttribute("aria-current", "page");
    expect(
      screen.getByText(
        "Create a named group using an available group type and its configured rules.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Create a group" })).toBeInTheDocument();
    expect(
      JSON.parse(
        container
          .querySelector('[data-testid="create-group-form"]')
          ?.getAttribute("data-props") ?? "{}",
      ),
    ).toEqual({ groups: catalog.groups, defaultMemberLimit: 20 });
    expect(container.querySelector('[data-testid="send-form"]')).toBeNull();
    expect(container.innerHTML).not.toContain("sub-viewer");
  });

  it("shows the empty group-type state when no labels are configured", async () => {
    mockCatalog.mockReturnValueOnce({ groups: [], threads: [] });
    const { container } = render(await renderPage({ type: "group" }));
    expect(screen.getByText("No group types are configured.")).toBeInTheDocument();
    expect(container.querySelector('[data-testid="create-group-form"]')).toBeNull();
    expect(container.querySelector('[data-testid="send-form"]')).toBeNull();
  });
});
