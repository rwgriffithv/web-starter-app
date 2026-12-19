import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ sendMessageAction: vi.fn() }));

import { sendMessageAction } from "./actions";
import { SendForm } from "./send-form";

const mockSend = vi.mocked(sendMessageAction);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function renderForm(
  overrides: Partial<{
    initialRecipient: string;
    initialSubject: string;
    canForward: boolean;
    initialIdempotencyKey: string;
  }> = {},
) {
  return render(
    <SendForm
      initialRecipient={overrides.initialRecipient ?? "peer.user"}
      initialSubject={overrides.initialSubject ?? "Subject"}
      canForward={overrides.canForward ?? false}
      initialIdempotencyKey={overrides.initialIdempotencyKey ?? "key-initial-0001"}
    />,
  );
}

function submitForm() {
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

function submittedForm(callIndex: number): FormData {
  return mockSend.mock.calls[callIndex]?.[1] as FormData;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockImplementation(async () => ({ success: false, error: "failed" }));
});

describe("SendForm idempotency keys", () => {
  it("reuses the initial key for the same payload and after edit-then-revert", async () => {
    renderForm();
    const body = screen.getByLabelText("Message");
    fireEvent.change(body, { target: { value: "draft" } });
    fireEvent.change(body, { target: { value: "" } });
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("idempotencyKey")).toBe("key-initial-0001");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send message" })).not.toBeDisabled(),
    );
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect(submittedForm(1).get("idempotencyKey")).toBe("key-initial-0001");
    expect(await screen.findByText("failed")).toBeInTheDocument();
  });

  it("rotates the key on changed payload and keeps it for an unchanged retry", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "body" } });
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    const rotated = submittedForm(0).get("idempotencyKey");
    expect(rotated).not.toBe("key-initial-0001");
    expect(rotated).toMatch(UUID_PATTERN);
    expect(submittedForm(0).get("recipient")).toBe("peer.user");
    expect(submittedForm(0).get("subject")).toBe("Subject");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send message" })).not.toBeDisabled(),
    );
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect(submittedForm(1).get("idempotencyKey")).toBe(rotated);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send message" })).not.toBeDisabled(),
    );
    fireEvent.change(screen.getByLabelText("To (username)"), {
      target: { value: "other.user" },
    });
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(3));
    const third = submittedForm(2).get("idempotencyKey");
    expect(third).not.toBe(rotated);
    expect(third).toMatch(UUID_PATTERN);
  });

  it("includes the forwarding choice in the bound payload when available", async () => {
    expect(screen.queryByLabelText("Forward a copy to my email")).not.toBeInTheDocument();
    const { unmount } = renderForm();
    expect(screen.queryByLabelText("Forward a copy to my email")).not.toBeInTheDocument();
    unmount();

    renderForm({ canForward: true });
    const checkbox = screen.getByLabelText("Forward a copy to my email");
    fireEvent.click(checkbox);
    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("forwardToEmail")).toBe("on");
    expect(submittedForm(0).get("idempotencyKey")).not.toBe("key-initial-0001");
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
    const firstKey = submittedForm(0).get("idempotencyKey");
    expect(firstKey).toBe("key-initial-0001");
    await waitFor(() => expect(hidden.value).not.toBe(firstKey));
    expect(hidden.value).toMatch(UUID_PATTERN);
    const rotated = hidden.value;
    expect(screen.getByText("This message request changed.")).toBeInTheDocument();
    expect(
      screen.getByText("This message request changed.").closest("[aria-live]"),
    ).toHaveAttribute("aria-live", "polite");

    submitForm();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect(submittedForm(1).get("idempotencyKey")).toBe(rotated);
  });
});
