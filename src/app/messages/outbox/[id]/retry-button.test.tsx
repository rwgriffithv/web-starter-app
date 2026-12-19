import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ retryFanoutAction: vi.fn() }));

import { retryFanoutAction } from "./actions";
import { FanoutRetryButton } from "./retry-button";

const mockRetry = vi.mocked(retryFanoutAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockRetry.mockResolvedValue({
    success: false,
    error: "This fan-out job is not available.",
  });
});

describe("FanoutRetryButton", () => {
  it("submits the message id and renders the error status", async () => {
    render(<FanoutRetryButton messageId="m1" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry fan-out" }));
    await waitFor(() => expect(mockRetry).toHaveBeenCalledTimes(1));
    expect((mockRetry.mock.calls[0]?.[1] as FormData).get("messageId")).toBe("m1");
    await waitFor(() =>
      expect(screen.getByText("This fan-out job is not available.")).toBeInTheDocument(),
    );
  });

  it("renders the queued retry message", async () => {
    mockRetry.mockResolvedValueOnce({
      success: true,
      message: "Retry queued; job state is pending.",
    });
    render(<FanoutRetryButton messageId="m1" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry fan-out" }));
    await waitFor(() =>
      expect(screen.getByText("Retry queued; job state is pending.")).toBeInTheDocument(),
    );
  });
});
