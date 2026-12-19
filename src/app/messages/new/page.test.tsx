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
vi.mock("./send-form", () => ({
  SendForm: (props: Record<string, unknown>) => (
    <div data-testid="send-form" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  getAddress,
  isMessageConfigured,
} from "@/lib/message-client";
import { makeAppUser } from "@/test/message-fixtures";
import NewMessagePage, { metadata } from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockGetAddress = vi.mocked(getAddress);

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return NewMessagePage({ searchParams: Promise.resolve(params) });
}

function formProps(container: HTMLElement): Record<string, unknown> {
  return JSON.parse(
    container.querySelector('[data-testid="send-form"]')?.getAttribute("data-props") ?? "{}",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockGetAddress.mockResolvedValue({
    address: "viewer@example.test",
    verified: true,
    forwardToEmail: true,
  });
});

describe("NewMessagePage", () => {
  it("sets no-referrer and noindex metadata", () => {
    expect(metadata.referrer).toBe("no-referrer");
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("prompts signed-out visitors and shows not-configured state", async () => {
    mockUser.mockResolvedValueOnce(null);
    const { unmount } = render(await renderPage());
    expect(screen.getByText("Sign in to send messages.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(mockGetAddress).not.toHaveBeenCalled();
    unmount();

    mockConfigured.mockReturnValue(false);
    render(await renderPage());
    expect(
      screen.getByText("Messages are not configured for this deployment."),
    ).toBeInTheDocument();
    expect(mockGetAddress).not.toHaveBeenCalled();
  });

  it("prefills only single-string recipient and subject values with bounds", async () => {
    const { container } = render(
      await renderPage({
        to: "  Peer.User  ",
        subject: `  ${"😀".repeat(250)}  `,
      }),
    );
    const props = formProps(container);
    expect(props.initialRecipient).toBe("Peer.User");
    expect(Array.from(props.initialSubject as string)).toHaveLength(200);
    expect(props.initialSubject).toBe("😀".repeat(200));
    expect(Object.keys(props).sort()).toEqual(
      ["canForward", "initialIdempotencyKey", "initialRecipient", "initialSubject"].sort(),
    );
    expect(props.canForward).toBe(true);
    expect(props.initialIdempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(mockGetAddress).toHaveBeenCalledWith("session-token");
  });

  it("ignores array prefill values and invalid usernames", async () => {
    const { container: arrays } = render(
      await renderPage({
        to: ["peer.user", "other.user"],
        subject: ["Hello", "World"],
      }),
    );
    expect(formProps(arrays)).toMatchObject({
      initialRecipient: "",
      initialSubject: "",
    });

    const { container: invalid } = render(
      await renderPage({ to: "bad name", subject: "  Re: Topic  " }),
    );
    expect(formProps(invalid)).toMatchObject({
      initialRecipient: "",
      initialSubject: "Re: Topic",
    });
  });

  it.each([
    [{ address: null, verified: true, forwardToEmail: true }, false],
    [{ address: "", verified: true, forwardToEmail: true }, false],
    [{ address: "viewer@example.test", verified: false, forwardToEmail: true }, false],
    [{ address: "viewer@example.test", verified: true, forwardToEmail: false }, false],
    [{ address: "viewer@example.test", verified: true, forwardToEmail: true }, true],
  ])("enables forwarding only for verified enabled addresses", async (state, expected) => {
    mockGetAddress.mockResolvedValue(state);
    const { container } = render(await renderPage());
    expect(formProps(container).canForward).toBe(expected);
  });

  it("treats a bounds-bounded forwarding read failure as not forwarding", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetAddress.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    const { container } = render(await renderPage());
    expect(formProps(container).canForward).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      "[server] forwarding eligibility read failed: source=message status=503 code=unavailable",
    );
    warn.mockRestore();
  });

  it("never passes internal identity fields to the client leaf", async () => {
    const { container } = render(
      await renderPage({ to: "peer.user", subject: "Hello" }),
    );
    const serialized = container.innerHTML;
    expect(serialized).not.toContain("sub-viewer");
    expect(serialized).not.toContain("auth_sub");
    expect(serialized).not.toContain("MESSAGE_API_TOKEN");
  });
});
