import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  revokeModerationWarningAction: vi.fn(),
  saveModerationBlockWordsAction: vi.fn(),
}));

import { revokeModerationWarningAction, saveModerationBlockWordsAction } from "./actions";
import {
  ModerationBlockWordsForm,
  RevokeModerationWarningForm,
} from "./moderation-form";

const mockSave = vi.mocked(saveModerationBlockWordsAction);
const mockRevoke = vi.mocked(revokeModerationWarningAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockSave.mockResolvedValue({ success: false, error: "The moderation lexicon is invalid." });
  mockRevoke.mockResolvedValue({ success: false, error: "That warning is no longer active." });
});

describe("ModerationBlockWordsForm", () => {
  it("submits the revision and plain block-word list and reports the result", async () => {
    render(<ModerationBlockWordsForm revision={4} terms={"alpha\nbeta"} />);
    expect(screen.getByLabelText("Blocked words")).toHaveValue("alpha\nbeta");
    expect(screen.getByDisplayValue("4")).toHaveAttribute("type", "hidden");
    fireEvent.change(screen.getByLabelText("Blocked words"), {
      target: { value: "beta\nGamma" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save blocked words" }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    const data = mockSave.mock.calls[0]?.[1] as FormData;
    expect(data.get("expectedRevision")).toBe("4");
    expect(data.get("terms")).toBe("beta\nGamma");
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
    render(<ModerationBlockWordsForm revision={1} terms="" />);
    fireEvent.click(screen.getByRole("button", { name: "Save blocked words" }));
    await waitFor(() =>
      expect(screen.getByText("Blocked words saved.")).toBeInTheDocument(),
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
