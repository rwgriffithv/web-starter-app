import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../actions", () => ({ sendGroupMessageAction: vi.fn() }));

import { sendGroupMessageAction } from "../actions";
import { GroupSendForm } from "./group-send-form";

const mockSend = vi.mocked(sendGroupMessageAction);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const THREAD_OPTIONS = [{ label: "topic", displayName: "Topic Thread" }];

function renderForm(
  overrides: Partial<{
    canForward: boolean;
    defaultForwardToEmail: boolean;
    initialIdempotencyKey: string;
  }> = {},
) {
  return render(
    <GroupSendForm
      groupId="g1"
      threadOptions={THREAD_OPTIONS}
      initialIdempotencyKey={overrides.initialIdempotencyKey ?? "key-initial-0001"}
      canForward={overrides.canForward ?? false}
      defaultForwardToEmail={overrides.defaultForwardToEmail ?? false}
    />,
  );
}

function submitForm() {
  fireEvent.click(screen.getByRole("button", { name: "Send group message" }));
}

function submittedForm(callIndex: number): FormData {
  return mockSend.mock.calls[callIndex]?.[1] as FormData;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockImplementation(async () => ({ success: false, error: "failed" }));
});

describe("GroupSendForm", () => {
  it("submits the group payload with the initial key and reuses it after edit-then-revert", async () => {
    renderForm();
    expect(screen.getByRole("option", { name: "Start thread: Topic Thread" })).toBeInTheDocument();
    const body = screen.getByLabelText("Message");
    fireEvent.change(body, { target: { value: "draft" } });
    fireEvent.change(body, { target: { value: "" } });
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("idempotencyKey")).toBe("key-initial-0001");
    expect(submittedForm(0).get("groupId")).toBe("g1");
    expect(submittedForm(0).get("threadLabel")).toBe("");
    expect(submittedForm(0).get("subject")).toBe("");
    expect(submittedForm(0).get("body")).toBe("");
    expect(submittedForm(0).get("forwardToEmail")).toBeNull();
    await waitFor(() => expect(screen.getByText("failed")).toBeInTheDocument());
    expect(screen.getByText("failed").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send group message" })).not.toBeDisabled(),
    );
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Hello" } });
    fireEvent.change(body, { target: { value: "body" } });
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    const rotated = submittedForm(1).get("idempotencyKey");
    expect(rotated).not.toBe("key-initial-0001");
    expect(rotated).toMatch(UUID_PATTERN);
    expect(submittedForm(1).get("subject")).toBe("Hello");
    expect(submittedForm(1).get("body")).toBe("body");
  });

  it("rotates the key on changed payload, keeps it on unchanged retry, and includes forwarding", async () => {
    renderForm({ canForward: true });
    fireEvent.change(screen.getByLabelText("Thread"), { target: { value: "topic" } });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Hello" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "body" } });
    fireEvent.click(screen.getByLabelText("Forward a copy to email"));
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    const rotated = submittedForm(0).get("idempotencyKey");
    expect(rotated).not.toBe("key-initial-0001");
    expect(rotated).toMatch(UUID_PATTERN);
    expect(submittedForm(0).get("threadLabel")).toBe("topic");
    expect(submittedForm(0).get("forwardToEmail")).toBe("on");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send group message" })).not.toBeDisabled(),
    );
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect(submittedForm(1).get("idempotencyKey")).toBe(rotated);
  });

  it("rotates the key to the current payload after a conflict/expired response", async () => {
    mockSend
      .mockResolvedValueOnce({
        success: false,
        error: "This message request changed.",
        regenerateKey: true,
      })
      .mockResolvedValueOnce({ success: false, error: "failed" });
    const { container } = renderForm();
    const hidden = container.querySelector(
      'input[name="idempotencyKey"]',
    ) as HTMLInputElement;

    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("idempotencyKey")).toBe("key-initial-0001");
    await waitFor(() => expect(hidden.value).not.toBe("key-initial-0001"));
    expect(hidden.value).toMatch(UUID_PATTERN);
    const rotated = hidden.value;
    expect(screen.getByText("This message request changed.")).toBeInTheDocument();

    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect(submittedForm(1).get("idempotencyKey")).toBe(rotated);
  });

  it("honors the label default forwarding only when forwarding is available", () => {
    const { unmount } = renderForm({
      canForward: true,
      defaultForwardToEmail: true,
    });
    expect(screen.getByLabelText("Forward a copy to email")).toBeChecked();
    unmount();

    renderForm({ canForward: false, defaultForwardToEmail: true });
    expect(screen.queryByLabelText("Forward a copy to email")).not.toBeInTheDocument();
  });
});
