import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  startBroadcastAction: vi.fn(),
  advanceBroadcastAction: vi.fn(),
  abandonBroadcastAction: vi.fn(),
}));

import {
  abandonBroadcastAction,
  advanceBroadcastAction,
  startBroadcastAction,
} from "./actions";
import {
  AbandonBroadcastForm,
  AdvanceBroadcastForm,
  StartBroadcastForm,
} from "./broadcast-controls";

const mockStart = vi.mocked(startBroadcastAction);
const mockAdvance = vi.mocked(advanceBroadcastAction);
const mockAbandon = vi.mocked(abandonBroadcastAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockStart.mockResolvedValue({ success: false, error: "Start failed." });
  mockAdvance.mockResolvedValue({ success: false, error: "Scan failed." });
  mockAbandon.mockResolvedValue({ success: true, message: "Broadcast abandoned." });
});

describe("broadcast controls", () => {
  it("submits start and shows its status in aria-live", async () => {
    render(<StartBroadcastForm />);
    fireEvent.click(screen.getByRole("button", { name: "Start new broadcast" }));
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("Start failed.")).toBeInTheDocument());
    expect(screen.getByText("Start failed.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("submits the broadcast id for advance and abandon", async () => {
    render(<AdvanceBroadcastForm broadcastId="bc-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Scan next window" }));
    await waitFor(() => expect(mockAdvance).toHaveBeenCalledTimes(1));
    expect((mockAdvance.mock.calls[0]?.[1] as FormData).get("broadcastId")).toBe("bc-1");
    await waitFor(() => expect(screen.getByText("Scan failed.")).toBeInTheDocument());
  });

  it("confirms before abandoning and only submits when confirmed", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AbandonBroadcastForm broadcastId="bc-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Abandon broadcast" }));
    expect(confirm).toHaveBeenCalledWith(
      "Abandon this broadcast? It will not send or resume and cleanup will retry before the next broadcast.",
    );
    expect(mockAbandon).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Abandon broadcast" }));
    await waitFor(() => expect(mockAbandon).toHaveBeenCalledTimes(1));
    expect((mockAbandon.mock.calls[0]?.[1] as FormData).get("broadcastId")).toBe("bc-1");
    await waitFor(() =>
      expect(screen.getByText("Broadcast abandoned.")).toBeInTheDocument(),
    );
    confirm.mockRestore();
  });
});
