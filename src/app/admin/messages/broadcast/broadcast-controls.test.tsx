import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockRefresh, router } = vi.hoisted(() => {
  const mockRefresh = vi.fn();
  return { mockRefresh, router: { refresh: mockRefresh } };
});

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));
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
  BroadcastAutoRunner,
  StartBroadcastForm,
} from "./broadcast-controls";

const mockStart = vi.mocked(startBroadcastAction);
const mockAdvance = vi.mocked(advanceBroadcastAction);
const mockAbandon = vi.mocked(abandonBroadcastAction);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

beforeEach(() => {
  vi.clearAllMocks();
  mockStart.mockResolvedValue({ success: false, error: "Start failed." });
  mockAdvance.mockResolvedValue({ success: false, error: "Scan failed." });
  mockAbandon.mockResolvedValue({ success: true, message: "Broadcast abandoned." });
});

afterEach(() => {
  vi.useRealTimers();
});

function hiddenBroadcastId(container: HTMLElement): string {
  const input = container.querySelector('input[name="broadcastId"]') as HTMLInputElement | null;
  return input?.value ?? "";
}

describe("StartBroadcastForm", () => {
  it("submits controlled content with a payload-keyed id and shows server status", async () => {
    const { container } = render(<StartBroadcastForm />);
    const subject = screen.getByLabelText("Subject");
    const body = screen.getByLabelText("Message");
    expect(subject).toHaveValue("");
    expect(body).toHaveValue("");

    fireEvent.change(subject, { target: { value: "Maintenance" } });
    fireEvent.change(body, { target: { value: "Tonight at 10" } });
    const id = hiddenBroadcastId(container);
    expect(id).toMatch(UUID_PATTERN);

    fireEvent.click(screen.getByRole("button", { name: "Start new broadcast" }));
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    const submitted = mockStart.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("subject")).toBe("Maintenance");
    expect(submitted.get("body")).toBe("Tonight at 10");
    expect(submitted.get("broadcastId")).toBe(id);
    await waitFor(() => expect(screen.getByText("Start failed.")).toBeInTheDocument());
    expect(screen.getByText("Start failed.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    // Draft content and the payload-keyed id are preserved after an action error.
    expect(screen.getByLabelText("Subject")).toHaveValue("Maintenance");
    expect(screen.getByLabelText("Message")).toHaveValue("Tonight at 10");
    expect(hiddenBroadcastId(container)).toBe(id);
  });

  it("rotates the broadcast id only when the payload changes", async () => {
    const { container } = render(<StartBroadcastForm />);
    expect(hiddenBroadcastId(container)).toBe("");

    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "A" } });
    const afterSubject = hiddenBroadcastId(container);
    expect(afterSubject).toMatch(UUID_PATTERN);

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "B" } });
    const afterBody = hiddenBroadcastId(container);
    expect(afterBody).toMatch(UUID_PATTERN);
    expect(afterBody).not.toBe(afterSubject);
  });
});

describe("BroadcastAutoRunner", () => {
  it("renders nothing and does not run for non-owners or non-scanning status", () => {
    const first = render(
      <BroadcastAutoRunner broadcastId="c1-0000-0000-0000-000000000001" status="scanning" ownsCurrent={false} />,
    );
    const second = render(
      <BroadcastAutoRunner broadcastId="c1-0000-0000-0000-000000000002" status="sent" ownsCurrent />,
    );
    expect(mockAdvance).not.toHaveBeenCalled();
    first.unmount();
    second.unmount();
  });

  it("advances until the broadcast leaves scanning and refreshes", async () => {
    vi.useFakeTimers();
    mockAdvance
      .mockResolvedValueOnce({
        success: true,
        status: "scanning",
        continue: true,
        progress: { advanced: true, entryCount: 200, eligibleCount: 200 },
        message: "Scanned 1 auth page(s); staged 200 recipient(s).",
      })
      .mockResolvedValueOnce({
        success: true,
        status: "sent",
        continue: false,
        progress: { advanced: true, entryCount: 200, eligibleCount: 200 },
        message: "Broadcast sent to 200 recipient(s).",
      });
    const { unmount } = render(
      <BroadcastAutoRunner broadcastId="c2-0000-0000-0000-000000000001" status="scanning" ownsCurrent />,
    );
    expect(screen.getByText(/Broadcast runner is scanning/)).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockAdvance).toHaveBeenCalledTimes(1);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockAdvance).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Broadcast sent to 200 recipient(s).")).toBeInTheDocument();
    const call = mockAdvance.mock.calls[0]?.[1] as FormData;
    expect(call.get("broadcastId")).toBe("c2-0000-0000-0000-000000000001");
    unmount();
  });

  it("stops on an action error, refreshes, and shows the message", async () => {
    vi.useFakeTimers();
    mockAdvance.mockResolvedValueOnce({ success: false, error: "Scan failed." });
    const { unmount } = render(
      <BroadcastAutoRunner broadcastId="c3-0000-0000-0000-000000000001" status="scanning" ownsCurrent />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockAdvance).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Scan failed.")).toBeInTheDocument();
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("pauses after two calls with unchanged progress", async () => {
    vi.useFakeTimers();
    const unchanged = {
      success: true,
      status: "scanning" as const,
      continue: true,
      progress: { advanced: false, entryCount: 1, eligibleCount: 1 },
      message: "No change.",
    };
    mockAdvance
      .mockResolvedValueOnce(unchanged)
      .mockResolvedValueOnce(unchanged)
      .mockResolvedValueOnce(unchanged);
    const { unmount } = render(
      <BroadcastAutoRunner broadcastId="c4-0000-0000-0000-000000000001" status="scanning" ownsCurrent />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockAdvance).toHaveBeenCalledTimes(3);
    expect(
      screen.getByText(/paused after two calls with unchanged progress/),
    ).toBeInTheDocument();
    unmount();
  });

  it("reports a network error without crashing", async () => {
    vi.useFakeTimers();
    mockAdvance.mockRejectedValueOnce(new Error("network down"));
    const { unmount } = render(
      <BroadcastAutoRunner broadcastId="c5-0000-0000-0000-000000000001" status="scanning" ownsCurrent />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/stopped after a network error/)).toBeInTheDocument();
    unmount();
  });
});

describe("AdvanceBroadcastForm and AbandonBroadcastForm", () => {
  it("submits the broadcast id for advance and shows status", async () => {
    render(<AdvanceBroadcastForm broadcastId="bc-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Continue scanning manually" }));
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
