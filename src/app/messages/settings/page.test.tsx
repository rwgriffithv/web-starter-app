import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    isMessageConfigured: vi.fn(),
    getAddress: vi.fn(),
  };
});
vi.mock("./display-name-form", () => ({
  DisplayNameForm: (props: Record<string, unknown>) => (
    <div data-testid="display-name-form" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("./address-forms", () => ({
  AddressForms: (props: Record<string, unknown>) => (
    <div data-testid="address-forms" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  getAddress,
  isMessageConfigured,
} from "@/lib/message-client";
import { makeAppUser } from "@/test/message-fixtures";
import MessageSettingsPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockGetAddress = vi.mocked(getAddress);

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return MessageSettingsPage({ searchParams: Promise.resolve(params) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockGetAddress.mockResolvedValue({
    address: "peer@example.test",
    verified: true,
    forwardToEmail: true,
  });
});

describe("MessageSettingsPage", () => {
  it("prompts signed-out visitors", async () => {
    mockUser.mockResolvedValue(null);
    render(await renderPage());
    expect(
      screen.getByText("Sign in to manage your message settings."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(mockGetAddress).not.toHaveBeenCalled();
  });

  it("shows the display-name form even when message settings are not configured", async () => {
    mockConfigured.mockReturnValue(false);
    const { container } = render(await renderPage({ verified: "1" }));
    expect(
      screen.getByText("Message settings are not configured for this deployment."),
    ).toBeInTheDocument();
    expect(screen.getByText("Email address verified.")).toBeInTheDocument();
    expect(
      JSON.parse(
        container.querySelector('[data-testid="display-name-form"]')?.getAttribute("data-props") ??
          "{}",
      ),
    ).toEqual({ currentName: "Viewer User" });
    expect(container.querySelector('[data-testid="address-forms"]')).toBeNull();
    expect(mockGetAddress).not.toHaveBeenCalled();
  });

  it("renders current name, display-name form, and address state without internal fields", async () => {
    const { container } = render(await renderPage());
    expect(mockGetAddress).toHaveBeenCalledWith("session-token");
    expect(screen.getByText("Viewer User")).toBeInTheDocument();
    expect(
      JSON.parse(
        container.querySelector('[data-testid="display-name-form"]')?.getAttribute("data-props") ??
          "{}",
      ),
    ).toEqual({ currentName: "Viewer User" });
    expect(
      JSON.parse(
        container.querySelector('[data-testid="address-forms"]')?.getAttribute("data-props") ??
          "{}",
      ),
    ).toEqual({
      address: "peer@example.test",
      verified: true,
      forwardToEmail: true,
    });
    expect(screen.queryByText("Email address verified.")).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain("sub-viewer");
    expect(container.innerHTML).not.toContain("auth_sub");
  });

  it("shows the verified notice only for a single string verified=1", async () => {
    const { unmount } = render(await renderPage({ verified: "1" }));
    expect(screen.getByText("Email address verified.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    unmount();

    const { unmount: unmountArray } = render(
      await renderPage({ verified: ["1", "1"] }),
    );
    expect(screen.queryByText("Email address verified.")).not.toBeInTheDocument();
    unmountArray();

    render(await renderPage({ verified: "0" }));
    expect(screen.queryByText("Email address verified.")).not.toBeInTheDocument();
  });

  it("degrades address state on read failure without failing the page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetAddress.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    const { container } = render(await renderPage());
    expect(screen.getByText("Message settings are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/settings",
    );
    expect(container.querySelector('[data-testid="display-name-form"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="address-forms"]')).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[server] message settings read failed: source=message status=503 code=unavailable",
    );
    warn.mockRestore();
  });
});
