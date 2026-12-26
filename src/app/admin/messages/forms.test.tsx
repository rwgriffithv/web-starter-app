import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  saveMessageSettingsAction: vi.fn(),
  runMessageGcAction: vi.fn(),
}));

import { GC_PARTIAL_MESSAGE } from "@/app/messages/error-message";
import { makeMessageSettings } from "@/test/message-fixtures";
import { runMessageGcAction, saveMessageSettingsAction } from "./actions";
import { GcForm } from "./gc-form";
import { MessageSettingsForm } from "./message-settings-form";

const mockSave = vi.mocked(saveMessageSettingsAction);
const mockGc = vi.mocked(runMessageGcAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockSave.mockResolvedValue({ success: true });
  mockGc.mockResolvedValue({ success: true });
});

describe("MessageSettingsForm", () => {
  it("renders definition-driven inputs and reports saved state", async () => {
    const settings = makeMessageSettings({
      settings: {
        ...makeMessageSettings().settings,
        idempotency_tombstone_days: 31,
      },
    });
    const { container } = render(<MessageSettingsForm settings={settings} />);
    expect(container.querySelectorAll('input[name^="setting_"]')).toHaveLength(38);
    expect(
      screen.getByLabelText("Idempotency tombstone retention (days)"),
    ).toHaveValue(31);
    const field = screen
      .getByLabelText("Idempotency tombstone retention (days)")
      .closest(".message-setting-field") as HTMLElement;
    expect(within(field).getByText(/default 30/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    const data = mockSave.mock.calls[0]?.[1] as FormData;
    expect(data.get("setting_idempotency_tombstone_days")).toBe("31");
    expect(data.get("setting_rate_limit_send")).toBe("30");
    await waitFor(() =>
      expect(screen.getByText("Message settings saved.")).toBeInTheDocument(),
    );
    expect(screen.getByText("Message settings saved.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("shows action errors in the live status", async () => {
    mockSave.mockResolvedValue({ success: false, error: "Some settings were rejected." });
    render(<MessageSettingsForm settings={makeMessageSettings()} />);
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() =>
      expect(screen.getByText("Some settings were rejected.")).toBeInTheDocument(),
    );
    expect(screen.getByText("Some settings were rejected.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });
});

describe("GcForm", () => {
  it("confirms before running, renders the result counts, and reports errors", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockGc.mockResolvedValueOnce({
      success: true,
      result: {
        deliveriesPurged: 1,
        messagesPurged: 2,
        emailJobsPurged: 3,
        audiencesPurged: 4,
        tombstonesCreated: 4,
        tombstonesPurged: 5,
        verificationHashesCleared: 6,
        moderationWarningsPurged: 7,
        moderationEventsPurged: 8,
      },
    });
    render(<GcForm />);
    fireEvent.click(screen.getByRole("button", { name: "Run cleanup" }));
    expect(confirm).toHaveBeenCalledWith(
      "Run message cleanup now? Soft-deleted or expired deliveries and old terminal email jobs will be permanently purged.",
    );
    expect(mockGc).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Run cleanup" }));
    await waitFor(() => expect(mockGc).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText("Cleanup result")).toBeInTheDocument());
    const pairs: Array<[string, string]> = [
      ["Deliveries purged", "1"],
      ["Messages purged", "2"],
      ["Email jobs purged", "3"],
      ["Audiences purged", "4"],
      ["Tombstones created", "4"],
      ["Tombstones purged", "5"],
      ["Verification hashes cleared", "6"],
      ["Moderation warnings purged", "7"],
      ["Moderation events purged", "8"],
    ];
    for (const [label, value] of pairs) {
      const row = screen.getByText(label).closest(".message-gc-row");
      expect(row).not.toBeNull();
      expect(row).toHaveTextContent(value);
    }
    expect(screen.getByLabelText("Cleanup result")).toBeInTheDocument();
    confirm.mockRestore();
  });

  it("shows partial-application and other errors in aria-live", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockGc.mockResolvedValueOnce({ success: false, error: GC_PARTIAL_MESSAGE });
    render(<GcForm />);
    fireEvent.click(screen.getByRole("button", { name: "Run cleanup" }));
    await waitFor(() => expect(screen.getByText(GC_PARTIAL_MESSAGE)).toBeInTheDocument());
    expect(screen.getByText(GC_PARTIAL_MESSAGE).closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(screen.queryByLabelText("Cleanup result")).not.toBeInTheDocument();
    confirm.mockRestore();
  });
});
