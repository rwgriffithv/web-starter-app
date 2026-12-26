import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  dismissModerationWarningAction: vi.fn(),
}));

import { dismissModerationWarningAction } from "./actions";
import { ModerationBanner } from "./moderation-banner";

const mockDismiss = vi.mocked(dismissModerationWarningAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockDismiss.mockResolvedValue({ success: true });
});

describe("ModerationBanner", () => {
  it("renders nothing when there is no ban or warning", () => {
    const { container } = render(<ModerationBanner activeBan={null} warnings={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders a ban without a reason and dismisses each warning", async () => {
    mockDismiss.mockResolvedValueOnce({ success: false, error: "That warning is no longer active." });
    render(
      <ModerationBanner
        activeBan={{ bannedUntil: 1_700_086_400 }}
        warnings={[
          { id: "warning-1", reason: "First warning reason", createdAt: 1_700_000_000 },
          { id: "warning-2", reason: "Second warning reason", createdAt: 1_700_000_100 },
        ]}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Messaging is restricted for your account until 2023-11-15 22:13 UTC.",
    );
    expect(screen.queryByText(/^Reason:/)).not.toBeInTheDocument();
    expect(screen.getByText("First warning reason")).toBeInTheDocument();
    expect(screen.getByText("Second warning reason")).toBeInTheDocument();

    const buttons = screen.getAllByRole("button", { name: "Dismiss warning" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledTimes(1));
    const data = mockDismiss.mock.calls[0]?.[1] as FormData;
    expect(data.get("warningId")).toBe("warning-1");
    await waitFor(() =>
      expect(screen.getByText("That warning is no longer active.")).toBeInTheDocument(),
    );
  });

  it("submits the selected warning id for dismissal", async () => {
    render(
      <ModerationBanner
        activeBan={null}
        warnings={[
          { id: "warning-9", reason: "Warned reason", createdAt: 1_700_000_000 },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss warning" }));
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledTimes(1));
    const data = mockDismiss.mock.calls[0]?.[1] as FormData;
    expect(data.get("warningId")).toBe("warning-9");
  });
});
