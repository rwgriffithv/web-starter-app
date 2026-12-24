import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  saveDisplayNameAction: vi.fn(),
  saveAddressAction: vi.fn(),
  removeAddressAction: vi.fn(),
  savePreferencesAction: vi.fn(),
  addMuteAction: vi.fn(),
  removeMuteAction: vi.fn(),
}));

import {
  addMuteAction,
  removeAddressAction,
  removeMuteAction,
  saveAddressAction,
  saveDisplayNameAction,
  savePreferencesAction,
} from "./actions";
import { AddressForms } from "./address-forms";
import { DisplayNameForm } from "./display-name-form";
import { PreferencesForms } from "./preferences-forms";

const mockSaveName = vi.mocked(saveDisplayNameAction);
const mockSaveAddress = vi.mocked(saveAddressAction);
const mockRemoveAddress = vi.mocked(removeAddressAction);
const mockSavePreferences = vi.mocked(savePreferencesAction);
const mockAddMute = vi.mocked(addMuteAction);
const mockRemoveMute = vi.mocked(removeMuteAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockSaveName.mockResolvedValue({ success: false, error: "name failed" });
  mockSaveAddress.mockResolvedValue({ success: false, error: "save failed" });
  mockRemoveAddress.mockResolvedValue({ success: false, error: "remove failed" });
  mockSavePreferences.mockResolvedValue({ success: false, error: "prefs failed" });
  mockAddMute.mockResolvedValue({ success: false, error: "mute failed" });
  mockRemoveMute.mockResolvedValue({ success: false, error: "unmute failed" });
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
    await waitFor(() => expect(screen.getByText("Display name saved.")).toBeInTheDocument());
    expect(screen.getByText("Display name saved.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("keeps editing after a successful save and sends the new draft", async () => {
    mockSaveName
      .mockResolvedValueOnce({ success: true, data: { name: "Saved Name" } })
      .mockResolvedValueOnce({ success: true, data: { name: "Next Name" } });
    render(<DisplayNameForm currentName="Viewer User" />);
    const input = screen.getByLabelText("Display name");
    fireEvent.change(input, { target: { value: "  Saved Name  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save display name" }));
    await waitFor(() => expect(input).toHaveValue("Saved Name"));
    await waitFor(() => expect(screen.getByText("Display name saved.")).toBeInTheDocument());

    fireEvent.change(input, { target: { value: "  Next Name  " } });
    expect(input).toHaveValue("  Next Name  ");
    fireEvent.click(screen.getByRole("button", { name: "Save display name" }));
    await waitFor(() => expect(mockSaveName).toHaveBeenCalledTimes(2));
    expect((mockSaveName.mock.calls[1]?.[1] as FormData).get("name")).toBe("  Next Name  ");
    await waitFor(() => expect(input).toHaveValue("Next Name"));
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
  it("shows the notification email form and saves the entered address", async () => {
    mockSaveAddress.mockResolvedValue({ success: true });
    render(<AddressForms address={null} verified={false} />);
    expect(screen.getByText("No notification email address saved.")).toBeInTheDocument();
    const addressInput = screen.getByRole("textbox", { name: "Notification email address" });
    expect(addressInput).toHaveAttribute("type", "email");
    expect(screen.queryByRole("button", { name: "Remove notification address" })).not.toBeInTheDocument();
    expect(screen.getByText(/metadata-only/)).toBeInTheDocument();

    fireEvent.change(addressInput, { target: { value: "peer@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Save notification address" }));
    await waitFor(() => expect(mockSaveAddress).toHaveBeenCalledTimes(1));
    const formData = mockSaveAddress.mock.calls[0]?.[1] as FormData;
    expect(formData.get("address")).toBe("peer@example.test");
    await waitFor(() => expect(screen.getByText("Verification email sent.")).toBeInTheDocument());
    expect(screen.getByText("Verification email sent.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("shows unverified controls with resend and remove confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockSaveAddress.mockResolvedValue({ success: true });
    mockRemoveAddress.mockResolvedValue({ success: true });
    render(<AddressForms address="peer@example.test" verified={false} />);
    expect(screen.getByText("peer@example.test")).toBeInTheDocument();
    expect(screen.getByText("Not verified")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove notification address" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
    await waitFor(() => expect(mockSaveAddress).toHaveBeenCalledTimes(1));
    const resend = mockSaveAddress.mock.calls[0]?.[1] as FormData;
    expect(resend.get("address")).toBe("peer@example.test");
    await waitFor(() => expect(screen.getByText("Verification email sent.")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Remove notification address" }));
    expect(confirm).toHaveBeenCalledWith("Remove your notification email address?");
    expect(mockRemoveAddress).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove notification address" }));
    await waitFor(() => expect(mockRemoveAddress).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("Notification address removed.")).toBeInTheDocument());
    expect(screen.queryByText("Verification email sent.")).not.toBeInTheDocument();
    confirm.mockRestore();
  });

  it("shows only the latest address action status and verified remove controls", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockSaveAddress.mockResolvedValue({ success: false, error: "save failed" });
    mockRemoveAddress.mockResolvedValue({ success: true });
    render(<AddressForms address="peer@example.test" verified={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
    await waitFor(() => expect(screen.getByText("save failed")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Remove notification address" }));
    await waitFor(() => expect(screen.getByText("Notification address removed.")).toBeInTheDocument());
    expect(screen.queryByText("save failed")).not.toBeInTheDocument();
    confirm.mockRestore();

    cleanup();
    render(<AddressForms address="peer@example.test" verified />);
    expect(screen.getAllByText("Verified").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Resend verification email" }),
    ).not.toBeInTheDocument();
  });
});

describe("PreferencesForms", () => {
  const candidates = {
    direct: [{ index: 0, label: "Direct Sender", username: "direct" }],
    group: [],
    thread: [],
  };
  const muted = {
    direct: [{ index: 0, label: "Muted Direct", username: "muted" }],
    group: [{ index: 0, label: "Muted Group" }],
    thread: [],
  };

  it("renders metadata-only copy, toggles, muted lists, candidates, and submits indices", async () => {
    mockSavePreferences.mockResolvedValue({ success: true, message: "Notification preferences saved." });
    mockAddMute.mockResolvedValue({ success: true, message: "Sender muted for this category." });
    mockRemoveMute.mockResolvedValue({ success: true, message: "Sender unmuted for this category." });
    const { container } = render(
      <PreferencesForms
        preferences={{ direct: true, group: false, thread: true }}
        muted={muted}
        candidates={candidates}
      />,
    );
    expect(screen.getByText(/metadata-only/)).toBeInTheDocument();
    expect(screen.getByText("Muted Direct")).toBeInTheDocument();
    expect(screen.getByText("@muted")).toBeInTheDocument();
    expect(screen.getByText("Muted Group")).toBeInTheDocument();
    expect(screen.getAllByText("No muted senders in this category.").length).toBeGreaterThan(0);
    expect(screen.getAllByText("No visible senders are available to mute in this category yet.").length).toBeGreaterThan(0);
    expect(container.innerHTML).not.toContain("authSub");

    fireEvent.click(screen.getByRole("button", { name: "Save notification preferences" }));
    await waitFor(() => expect(mockSavePreferences).toHaveBeenCalledTimes(1));
    const prefForm = mockSavePreferences.mock.calls[0]?.[1] as FormData;
    expect(prefForm.get("preferencesPresent")).toBe("1");
    expect(prefForm.get("direct")).toBe("true");
    expect(prefForm.get("group")).toBeNull();
    expect(prefForm.get("thread")).toBe("true");
    await waitFor(() => expect(screen.getByText("Notification preferences saved.")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Mute sender" }));
    await waitFor(() => expect(mockAddMute).toHaveBeenCalledTimes(1));
    const addForm = mockAddMute.mock.calls[0]?.[1] as FormData;
    expect(addForm.get("category")).toBe("direct");
    expect(addForm.get("candidateIndex")).toBe("0");

    const unmuteButtons = screen.getAllByRole("button", { name: "Unmute" });
    fireEvent.click(unmuteButtons[0]!);
    await waitFor(() => expect(mockRemoveMute).toHaveBeenCalledTimes(1));
    const removeForm = mockRemoveMute.mock.calls[0]?.[1] as FormData;
    expect(removeForm.get("category")).toBe("direct");
    expect(removeForm.get("muteIndex")).toBe("0");
  });
});
