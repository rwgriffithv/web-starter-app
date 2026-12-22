import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ startThreadAction: vi.fn() }));

import { startThreadAction } from "./actions";
import { StartThreadForm } from "./start-thread-form";

const mockStart = vi.mocked(startThreadAction);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const THREAD_LABELS = [{ label: "topic", displayName: "Topic Thread" }];

function renderForm(
  initialIdempotencyKey = "key-initial-0001",
  threadScope: "standalone" | "group" = "standalone",
) {
  return render(
    <StartThreadForm
      rootMessageId="m-root"
      threadScope={threadScope}
      initialIdempotencyKey={initialIdempotencyKey}
      initialSubject="Re: Hello"
      threadLabels={THREAD_LABELS}
    />,
  );
}

function submitForm() {
  fireEvent.click(screen.getByRole("button", { name: "Start thread" }));
}

function submittedForm(callIndex: number): FormData {
  return mockStart.mock.calls[callIndex]?.[1] as FormData;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStart.mockImplementation(async () => ({ success: false, error: "failed" }));
});

describe("StartThreadForm", () => {
  it("starts with the initial subject/key and rotates only when the payload changes", async () => {
    renderForm();
    expect(screen.getByLabelText("Subject")).toHaveValue("Re: Hello");
    expect(screen.getByRole("option", { name: "Topic Thread" })).toBeInTheDocument();

    submitForm();
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("idempotencyKey")).toBe("key-initial-0001");
    expect(submittedForm(0).get("rootMessageId")).toBe("m-root");
    expect(submittedForm(0).get("threadScope")).toBe("standalone");
    expect(submittedForm(0).get("threadLabel")).toBe("");
    expect(
      screen.getByText("Starts a standalone thread with the existing participants."),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("failed")).toBeInTheDocument());

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start thread" })).not.toBeDisabled(),
    );
    fireEvent.change(screen.getByLabelText("First reply"), { target: { value: "body" } });
    submitForm();
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(2));
    const rotated = submittedForm(1).get("idempotencyKey");
    expect(rotated).not.toBe("key-initial-0001");
    expect(rotated).toMatch(UUID_PATTERN);
    expect(submittedForm(1).get("body")).toBe("body");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start thread" })).not.toBeDisabled(),
    );
    submitForm();
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(3));
    expect(submittedForm(2).get("idempotencyKey")).toBe(rotated);
  });

  it("rotates the key on label changes and after a regenerateKey response", async () => {
    mockStart
      .mockResolvedValueOnce({
        success: false,
        error: "This thread request changed.",
        regenerateKey: true,
      })
      .mockResolvedValueOnce({ success: false, error: "failed" });
    const { container } = renderForm();
    const hidden = container.querySelector(
      'input[name="idempotencyKey"]',
    ) as HTMLInputElement;

    fireEvent.change(screen.getByLabelText("Thread label"), { target: { value: "topic" } });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Topic" } });
    submitForm();
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    const first = submittedForm(0).get("idempotencyKey");
    expect(first).not.toBe("key-initial-0001");
    expect(submittedForm(0).get("threadLabel")).toBe("topic");
    await waitFor(() => expect(hidden.value).not.toBe(first));
    expect(hidden.value).toMatch(UUID_PATTERN);
    const rotated = hidden.value;
    expect(screen.getByText("This thread request changed.")).toBeInTheDocument();
    expect(
      screen.getByText("This thread request changed.").closest("[aria-live]"),
    ).toHaveAttribute("aria-live", "polite");

    submitForm();
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(2));
    expect(submittedForm(1).get("idempotencyKey")).toBe(rotated);
  });

  it("carries the group scope and group-snapshot copy", async () => {
    renderForm("key-initial-0001", "group");
    expect(
      screen.getByText("Starts a group thread; the first message is sent to the current group snapshot."),
    ).toBeInTheDocument();
    submitForm();
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("threadScope")).toBe("group");
  });
});
