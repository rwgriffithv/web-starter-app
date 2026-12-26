import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  banUserAction: vi.fn(),
  banUserFromMessagingAction: vi.fn(),
  createUserAction: vi.fn(),
  createVerificationLinkAction: vi.fn(),
  deleteUserAction: vi.fn(),
  purgeUserAction: vi.fn(),
  unbanUserAction: vi.fn(),
  unbanUserFromMessagingAction: vi.fn(),
  warnUserFromMessagingAction: vi.fn(),
}));

import {
  banUserFromMessagingAction,
  unbanUserFromMessagingAction,
  warnUserFromMessagingAction,
} from "./actions";
import { BanControls, MessageModerationControls, RemoveUserForm } from "./user-forms";

const mockWarn = vi.mocked(warnUserFromMessagingAction);
const mockBanFromMessaging = vi.mocked(banUserFromMessagingAction);
const mockUnbanFromMessaging = vi.mocked(unbanUserFromMessagingAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockWarn.mockResolvedValue({ success: true });
  mockBanFromMessaging.mockResolvedValue({ success: true });
  mockUnbanFromMessaging.mockResolvedValue({ success: true });
});

describe("self-action feedback", () => {
  it("explains why the current admin cannot remove themselves", () => {
    render(<RemoveUserForm sub="self" username="admin" isSelf />);
    expect(
      screen.getByText(
        "You cannot remove your own account. Promote another user to admin, then remove this account from there.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
  });

  it("explains why the current admin cannot ban themselves", () => {
    render(
      <BanControls
        sub="self"
        username="admin"
        bannedUntil={null}
        isBanned={false}
        isSelf
      />,
    );
    expect(
      screen.getByText("You cannot ban your own account. Another admin must ban it if needed."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ban" })).toBeDisabled();
  });
});

describe("MessageModerationControls", () => {
  it("shows separate messaging restriction status and self-action guards", () => {
    const { rerender } = render(
      <MessageModerationControls
        sub="self"
        username="admin"
        activeBan={{ bannedUntil: 1_700_086_400, issuedBy: "admin:other", issuedAt: 1, updatedAt: 1 }}
        unacknowledgedWarnings={2}
        totalWarnings={3}
        isSelf
      />,
    );
    expect(screen.getByText("Messaging moderation (web app remains available)")).toBeInTheDocument();
    expect(
      screen.getByText("Messaging banned until 2023-11-15 22:13 UTC"),
    ).toBeInTheDocument();
    expect(screen.getByText("2 unacknowledged / 3 warnings")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Warn" })).toBeDisabled();
    expect(
      screen.getByText("You cannot issue a messaging moderation warning to your own account."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unban messaging" })).toBeEnabled();

    rerender(
      <MessageModerationControls
        sub="self"
        username="admin"
        activeBan={null}
        unacknowledgedWarnings={0}
        totalWarnings={0}
        isSelf
      />,
    );
    expect(screen.getByText("No active messaging ban")).toBeInTheDocument();
    const banButton = screen.getByRole("button", { name: "Ban from messaging" });
    expect(banButton).toBeDisabled();
    expect(
      screen.getByText(
        "You cannot ban your own account from messaging. Another admin must do it if needed.",
      ),
    ).toBeInTheDocument();
  });

  it("submits warning, messaging ban, and unban forms with distinct field names", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { unmount } = render(
      <MessageModerationControls
        sub="target-sub"
        username="target"
        activeBan={null}
        unacknowledgedWarnings={0}
        totalWarnings={0}
        isSelf={false}
      />,
    );

    fireEvent.change(screen.getByLabelText("Warning reason for target"), {
      target: { value: "Repeated spam" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Warn" }));
    await waitFor(() => expect(mockWarn).toHaveBeenCalledTimes(1));
    let data = mockWarn.mock.calls[0]?.[1] as FormData;
    expect(data.get("sub")).toBe("target-sub");
    expect(data.get("warningReason")).toBe("Repeated spam");
    expect(confirm).toHaveBeenCalledWith('Send a messaging moderation warning to "target"?');

    fireEvent.change(screen.getByLabelText("Messaging ban duration for target"), {
      target: { value: "3600" },
    });
    fireEvent.change(screen.getByLabelText("Messaging ban reason for target (optional)"), {
      target: { value: "Spam wave" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ban from messaging" }));
    await waitFor(() => expect(mockBanFromMessaging).toHaveBeenCalledTimes(1));
    data = mockBanFromMessaging.mock.calls[0]?.[1] as FormData;
    expect(data.get("sub")).toBe("target-sub");
    expect(data.get("messagingBanDurationSeconds")).toBe("3600");
    expect(data.get("messagingBanReason")).toBe("Spam wave");
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("This does not ban their account."));
    unmount();

    render(
      <MessageModerationControls
        sub="target-sub"
        username="target"
        activeBan={{ bannedUntil: 1_700_086_400, issuedBy: "admin:admin", issuedAt: 1, updatedAt: 1 }}
        unacknowledgedWarnings={0}
        totalWarnings={0}
        isSelf={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Unban messaging" }));
    await waitFor(() => expect(mockUnbanFromMessaging).toHaveBeenCalledTimes(1));
    data = mockUnbanFromMessaging.mock.calls[0]?.[1] as FormData;
    expect(data.get("sub")).toBe("target-sub");
    confirm.mockRestore();
  });
});
