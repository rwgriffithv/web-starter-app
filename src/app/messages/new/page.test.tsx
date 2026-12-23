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
vi.mock("./send-form", () => ({
  SendMessageForm: (props: Record<string, unknown>) => (
    <div data-testid="send-form" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import { isMessageConfigured } from "@/lib/message-client";
import { makeAppUser } from "@/test/message-fixtures";
import NewConversationPage, { metadata } from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockReadiness = vi.mocked(getCryptoReadiness);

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
});

describe("NewConversationPage", () => {
  it("sets no-referrer and noindex metadata", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("prompts signed-out visitors and shows not-configured state", async () => {
    mockUser.mockResolvedValueOnce(null);
    const { unmount } = render(await NewConversationPage());
    expect(screen.getByText("Sign in to start a conversation.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(mockReadiness).not.toHaveBeenCalled();
    unmount();

    mockConfigured.mockReturnValue(false);
    render(await NewConversationPage());
    expect(screen.getByText("Messages are not configured for this deployment.")).toBeInTheDocument();
    expect(mockReadiness).not.toHaveBeenCalled();
  });

  it("renders fresh-direct conversation form with viewer crypto readiness only", async () => {
    const { container, unmount } = render(await NewConversationPage());
    const props = JSON.parse(
      container.querySelector('[data-testid="send-form"]')?.getAttribute("data-props") ?? "{}",
    );
    expect(props).toEqual({ viewerReady: false });
    expect(screen.getByText(/fresh direct conversation every time/)).toBeInTheDocument();
    expect(screen.getByText(/controlled by each recipient/)).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("sub-viewer");
    unmount();

    mockReadiness.mockReturnValue({
      identity: {} as never,
      backup: {} as never,
      ready: true,
      backupVersion: 1,
    });
    const ready = render(await NewConversationPage());
    expect(
      JSON.parse(
        ready.container.querySelector('[data-testid="send-form"]')?.getAttribute("data-props") ??
          "{}",
      ),
    ).toEqual({ viewerReady: true });
  });
});
