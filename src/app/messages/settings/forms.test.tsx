import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  saveDisplayNameAction: vi.fn(),
  saveAddressAction: vi.fn(),
  removeAddressAction: vi.fn(),
  setForwardingAction: vi.fn(),
}));

import {
  removeAddressAction,
  saveAddressAction,
  saveDisplayNameAction,
  setForwardingAction,
} from "./actions";
import { AddressForms } from "./address-forms";
import { DisplayNameForm } from "./display-name-form";

const mockSaveName = vi.mocked(saveDisplayNameAction);
const mockSaveAddress = vi.mocked(saveAddressAction);
const mockRemoveAddress = vi.mocked(removeAddressAction);
const mockSetForwarding = vi.mocked(setForwardingAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockSaveName.mockResolvedValue({ success: false, error: "name failed" });
  mockSaveAddress.mockResolvedValue({ success: false, error: "save failed" });
  mockRemoveAddress.mockResolvedValue({ success: false, error: "remove failed" });
  mockSetForwarding.mockResolvedValue({ success: false, error: "forward failed" });
});

describe("DisplayNameForm", () => {
  it("updates the input from a successful action result", async () => {
    mockSaveName.mockResolvedValue({ success: true, data: { name: "Saved Name" } });
    const { container } = render(<DisplayNameForm currentName="Viewer User" />);
    const input = screen.getByLabelText("Display name");
    expect(input).toHaveValue("Viewer User");
    expect(container.textContent).toContain("1–128 bytes (UTF-8)");
    fireEvent.change(input, { target: { value: "  Saved Name  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save display name" }));
    await waitFor(() => expect(mockSaveName).toHaveBeenCalledTimes(1));
    const formData = mockSaveName.mock.calls[0]?.[1] as FormData;
    expect(formData.get("name")).toBe("  Saved Name  ");
    await waitFor(() => expect(input).toHaveValue("Saved Name"));
    expect(screen.getByText("Display name saved.")).toBeInTheDocument();
    expect(screen.getByText("Display name saved.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("shows action errors in an aria-live region", async () => {
    render(<DisplayNameForm currentName="Viewer User" />);
    fireEvent.click(screen.getByRole("button", { name: "Save display name" }));
    await waitFor(() => expect(screen.getByText("name failed")).toBeInTheDocument());
    expect(screen.getByText("name failed").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });
});

describe("AddressForms", () => {
  it("shows the address form with no saved address and keeps the preference toggle available", async () => {
    const { container } = render(
      <AddressForms address={null} verified={false} forwardToEmail={false} />,
    );
    expect(screen.getByText("No forwarding address saved.")).toBeInTheDocument();
    const addressInput = screen.getByLabelText("Forwarding email address");
    expect(addressInput).toHaveAttribute("type", "email");
    expect(screen.getByText("Forwarding is disabled.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove address" })).not.toBeInTheDocument();
    expect(
      container.querySelector('input[name="forwardToEmail"]'),
    ).toHaveAttribute("value", "true");

    fireEvent.click(screen.getByRole("button", { name: "Enable forwarding" }));
    await waitFor(() => expect(mockSetForwarding).toHaveBeenCalledTimes(1));
    const formData = mockSetForwarding.mock.calls[0]?.[1] as FormData;
    expect(formData.get("forwardToEmail")).toBe("true");
    await waitFor(() => expect(screen.getByText("forward failed")).toBeInTheDocument());
    expect(screen.getByText("forward failed").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("shows unverified controls with resend and remove confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <AddressForms
        address="peer@example.test"
        verified={false}
        forwardToEmail
      />,
    );
    expect(screen.getByText("peer@example.test")).toBeInTheDocument();
    expect(screen.getByText("Not verified")).toBeInTheDocument();
    expect(screen.getByText("Forwarding is enabled.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable forwarding" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
    await waitFor(() => expect(mockSaveAddress).toHaveBeenCalledTimes(1));
    const resend = mockSaveAddress.mock.calls[0]?.[1] as FormData;
    expect(resend.get("address")).toBe("peer@example.test");
    await waitFor(() => expect(screen.getByText("save failed")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Remove address" }));
    expect(confirm).toHaveBeenCalledWith("Remove your forwarding address?");
    expect(mockRemoveAddress).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove address" }));
    await waitFor(() => expect(mockRemoveAddress).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("remove failed")).toBeInTheDocument());
    expect(screen.queryByText("save failed")).not.toBeInTheDocument();
    confirm.mockRestore();
  });

  it("shows only the latest address action status after a prior stale error", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockSaveAddress.mockResolvedValue({ success: false, error: "save failed" });
    mockRemoveAddress.mockResolvedValue({ success: true });
    render(
      <AddressForms address="peer@example.test" verified={false} forwardToEmail={false} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
    await waitFor(() => expect(screen.getByText("save failed")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Remove address" }));
    await waitFor(() => expect(screen.getByText("Address removed.")).toBeInTheDocument());
    expect(screen.queryByText("save failed")).not.toBeInTheDocument();
    confirm.mockRestore();
  });

  it("shows only verified status and remove for a verified address", () => {
    render(
      <AddressForms address="peer@example.test" verified forwardToEmail={false} />,
    );
    expect(screen.getByText("Verified")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Resend verification email" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove address" })).toBeInTheDocument();
  });
});
