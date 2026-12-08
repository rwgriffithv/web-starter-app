import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  banUserAction: vi.fn(),
  createUserAction: vi.fn(),
  createVerificationLinkAction: vi.fn(),
  deleteUserAction: vi.fn(),
  unbanUserAction: vi.fn(),
}));

import { BanControls, RemoveUserForm } from "./user-forms";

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
