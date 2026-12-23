import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock("./actions", () => ({ confirmAddressAction: vi.fn() }));

import { getCurrentUser } from "@/lib/auth";
import { makeAppUser } from "@/test/message-fixtures";
import { INVALID_VERIFICATION_MESSAGE } from "../../error-message";
import ConfirmAddressPage, { metadata } from "./page";

const mockUser = vi.mocked(getCurrentUser);

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return ConfirmAddressPage({ searchParams: Promise.resolve(params) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
});

describe("ConfirmAddressPage", () => {
  it("sets no-referrer and noindex metadata", () => {
    expect(metadata.referrer).toBe("no-referrer");
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("instructs signed-out visitors to sign in in another tab without a sign-in link", async () => {
    mockUser.mockResolvedValue(null);
    render(await renderPage({ token: "secret-token" }));
    expect(
      screen.getByText("Sign in in another tab, then reload this page."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("secret-token");
  });

  it.each([
    [{}],
    [{ token: "" }],
    [{ token: "x".repeat(1025) }],
    [{ token: ["a", "b"] }],
  ])("shows the generic invalid link state for missing/malformed tokens", async (params) => {
    render(await renderPage(params));
    expect(screen.getByText(INVALID_VERIFICATION_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to message settings" })).toHaveAttribute(
      "href",
      "/messages/settings",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders an explicit confirm form with the hidden token and no auto-submit", async () => {
    const { container } = render(await renderPage({ token: "secret-token" }));
    const hidden = container.querySelector(
      'input[type="hidden"][name="token"]',
    ) as HTMLInputElement | null;
    expect(hidden).not.toBeNull();
    expect(hidden?.value).toBe("secret-token");
    expect(
      screen.getByRole("button", { name: "Confirm email address" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/messages/settings",
    );
    expect(document.body.textContent).not.toContain("secret-token");
  });
});
