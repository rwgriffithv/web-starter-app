import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ retryFailedFanoutAction: vi.fn() }));

import { retryFailedFanoutAction } from "./actions";
import { FailedFanoutRetryButton } from "./retry-fanout-button";

const mockRetry = vi.mocked(retryFailedFanoutAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockRetry.mockResolvedValue({
    success: false,
    error: "Retry unavailable.",
  });
});

describe("FailedFanoutRetryButton", () => {
  it("submits the message id and renders status text", async () => {
    render(<FailedFanoutRetryButton messageId="m1" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry fan-out" }));
    await waitFor(() => expect(mockRetry).toHaveBeenCalledTimes(1));
    expect((mockRetry.mock.calls[0]?.[1] as FormData).get("messageId")).toBe("m1");
    await waitFor(() => expect(screen.getByText("Retry unavailable.")).toBeInTheDocument());
  });

  it("renders the queued retry message", async () => {
    mockRetry.mockResolvedValueOnce({
      success: true,
      message: "Retry queued; job state is pending.",
    });
    render(<FailedFanoutRetryButton messageId="m1" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry fan-out" }));
    await waitFor(() =>
      expect(screen.getByText("Retry queued; job state is pending.")).toBeInTheDocument(),
    );
  });
});
