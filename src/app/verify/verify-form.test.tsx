import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  confirmVerification: vi.fn(),
}));

import { confirmVerification } from "./actions";
import { VerifyForm } from "./verify-form";

const mockConfirm = vi.mocked(confirmVerification);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("VerifyForm", () => {
  it("shows the invalid-link message when confirmation fails", async () => {
    mockConfirm.mockResolvedValue({
      success: false,
      error: "This link is invalid or has expired.",
    });
    render(<VerifyForm token="t1" />);
    fireEvent.click(screen.getByRole("button", { name: "Verify account" }));
    await waitFor(() =>
      expect(screen.getByText("This link is invalid or has expired.")).toBeInTheDocument(),
    );
  });

  it("tells the user to request a new link when the local write fails", async () => {
    mockConfirm.mockResolvedValue({
      success: false,
      error: "Verification could not be saved. Request a new verification link.",
    });
    render(<VerifyForm token="t1" />);
    fireEvent.click(screen.getByRole("button", { name: "Verify account" }));
    await waitFor(() =>
      expect(
        screen.getByText("Verification could not be saved. Request a new verification link."),
      ).toBeInTheDocument(),
    );
  });

  it("shows the verified username on success", async () => {
    mockConfirm.mockResolvedValue({ success: true, username: "alice" });
    render(<VerifyForm token="t1" />);
    fireEvent.click(screen.getByRole("button", { name: "Verify account" }));
    await waitFor(() => expect(screen.getByText("alice")).toBeInTheDocument());
    expect(screen.getByRole("link", { name: "sign in" })).toHaveAttribute("href", "/login");
  });
});
