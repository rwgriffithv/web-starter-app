import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  revokeModerationWarningAction: vi.fn(),
  saveModerationLexiconAction: vi.fn(),
}));

import { revokeModerationWarningAction, saveModerationLexiconAction } from "./actions";
import {
  ModerationLexiconForm,
  RevokeModerationWarningForm,
} from "./moderation-form";

const mockSave = vi.mocked(saveModerationLexiconAction);
const mockRevoke = vi.mocked(revokeModerationWarningAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockSave.mockResolvedValue({ success: false, error: "The moderation lexicon is invalid." });
  mockRevoke.mockResolvedValue({ success: false, error: "That warning is no longer active." });
});

describe("ModerationLexiconForm", () => {
  it("submits the revision and terms JSON and reports the result", async () => {
    render(<ModerationLexiconForm revision={4} termsJson='[{"term":"alpha","action":"warn"}]' />);
    expect(screen.getByLabelText("Moderation lexicon JSON")).toHaveValue(
      '[{"term":"alpha","action":"warn"}]',
    );
    expect(screen.getByDisplayValue("4")).toHaveAttribute("type", "hidden");
    fireEvent.change(screen.getByLabelText("Moderation lexicon JSON"), {
      target: { value: '[{"term":"beta","action":"block"}]' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save lexicon" }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    const data = mockSave.mock.calls[0]?.[1] as FormData;
    expect(data.get("expectedRevision")).toBe("4");
    expect(data.get("terms")).toBe('[{"term":"beta","action":"block"}]');
    await waitFor(() =>
      expect(screen.getByText("The moderation lexicon is invalid.")).toBeInTheDocument(),
    );
    expect(screen.getByText("The moderation lexicon is invalid.")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("shows the saved confirmation on success", async () => {
    mockSave.mockResolvedValueOnce({ success: true });
    render(<ModerationLexiconForm revision={1} termsJson="[]" />);
    fireEvent.click(screen.getByRole("button", { name: "Save lexicon" }));
    await waitFor(() =>
      expect(screen.getByText("Moderation lexicon saved.")).toBeInTheDocument(),
    );
  });
});

describe("RevokeModerationWarningForm", () => {
  it("requires confirmation and submits the target warning", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    render(<RevokeModerationWarningForm sub="target-sub" warningId="warning-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke warning" }));
    expect(confirm).toHaveBeenCalledWith(
      "Revoke this moderation warning? It will no longer be shown as an active warning.",
    );
    expect(mockRevoke).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "Revoke warning" }));
    await waitFor(() => expect(mockRevoke).toHaveBeenCalledTimes(1));
    const data = mockRevoke.mock.calls[0]?.[1] as FormData;
    expect(data.get("sub")).toBe("target-sub");
    expect(data.get("warningId")).toBe("warning-1");
    await waitFor(() =>
      expect(screen.getByText("That warning is no longer active.")).toBeInTheDocument(),
    );
    confirm.mockRestore();
  });

  it("shows the revoked confirmation on success", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mockRevoke.mockResolvedValueOnce({ success: true });
    render(<RevokeModerationWarningForm sub="target-sub" warningId="warning-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke warning" }));
    await waitFor(() => expect(screen.getByText("Warning revoked.")).toBeInTheDocument());
  });
});
