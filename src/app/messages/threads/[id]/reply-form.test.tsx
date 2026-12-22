import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../actions", () => ({ sendThreadReplyAction: vi.fn() }));

import { sendThreadReplyAction } from "../actions";
import { ThreadReplyForm } from "./reply-form";

const mockReply = vi.mocked(sendThreadReplyAction);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CANDIDATES = [
  { username: "alice", label: "Alice" },
  { username: "bob", label: "Bob" },
];

function renderForm(
  overrides: Partial<{
    threadScope: "standalone" | "group";
    canForward: boolean;
    defaultForwardToEmail: boolean;
    initialIdempotencyKey: string;
    replyToMessageId: string;
    replyToSubject: string;
  }> = {},
) {
  return render(
    <ThreadReplyForm
      threadId="t1"
      threadScope={overrides.threadScope ?? "standalone"}
      initialIdempotencyKey={overrides.initialIdempotencyKey ?? "key-initial-0001"}
      candidates={CANDIDATES}
      canForward={overrides.canForward ?? false}
      defaultForwardToEmail={overrides.defaultForwardToEmail ?? false}
      {...(overrides.replyToMessageId === undefined
        ? {}
        : { replyToMessageId: overrides.replyToMessageId })}
      {...(overrides.replyToSubject === undefined
        ? {}
        : { replyToSubject: overrides.replyToSubject })}
    />,
  );
}

function submitForm() {
  fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
}

function submittedForm(callIndex: number): FormData {
  return mockReply.mock.calls[callIndex]?.[1] as FormData;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockReply.mockImplementation(async () => ({ success: false, error: "failed" }));
});

describe("ThreadReplyForm", () => {
  it("omits recipients for all-members replies and rotates keys when scope/selection changes", async () => {
    renderForm({ replyToMessageId: "m-selected", replyToSubject: "Earlier message" });
    expect(screen.getByText("Replying to: Earlier message")).toBeInTheDocument();

    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("idempotencyKey")).toBe("key-initial-0001");
    expect(submittedForm(0).get("threadId")).toBe("t1");
    expect(submittedForm(0).get("threadScope")).toBe("standalone");
    expect(submittedForm(0).get("replyToMessageId")).toBe("m-selected");
    expect(submittedForm(0).get("scope")).toBe("all");
    expect(submittedForm(0).getAll("recipients")).toEqual([]);
    expect(screen.getByRole("option", { name: "Reply to thread participants" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Add participants" })).toBeInTheDocument();
    expect(submittedForm(0).get("subject")).toBe("");
    expect(submittedForm(0).get("body")).toBe("");
    await waitFor(() => expect(screen.getByText("failed")).toBeInTheDocument());

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send reply" })).not.toBeDisabled(),
    );
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Reply" } });
    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "body" } });
    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(2));
    const bodyKey = submittedForm(1).get("idempotencyKey");
    expect(bodyKey).not.toBe("key-initial-0001");
    expect(bodyKey).toMatch(UUID_PATTERN);
    expect(submittedForm(1).get("subject")).toBe("Reply");
    expect(submittedForm(1).get("body")).toBe("body");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send reply" })).not.toBeDisabled(),
    );
    fireEvent.change(screen.getByLabelText("Recipients"), { target: { value: "specific" } });
    fireEvent.click(screen.getByLabelText("Alice"));
    fireEvent.click(screen.getByLabelText("Bob"));
    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(3));
    const specificKey = submittedForm(2).get("idempotencyKey");
    expect(specificKey).not.toBe(bodyKey);
    expect(submittedForm(2).getAll("recipients")).toEqual(["alice", "bob"]);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send reply" })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByLabelText("Bob"));
    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(4));
    const thirdKey = submittedForm(3).get("idempotencyKey");
    expect(thirdKey).not.toBe(specificKey);
    expect(submittedForm(3).getAll("recipients")).toEqual(["alice"]);
  });

  it("includes forwarding in the bound payload and clears body/selection after success", async () => {
    mockReply
      .mockResolvedValueOnce({
        success: false,
        error: "This reply changed.",
        regenerateKey: true,
      })
      .mockResolvedValueOnce({ success: true, message: "Reply sent." });
    const { container } = renderForm({ canForward: true, defaultForwardToEmail: true });
    const hidden = container.querySelector(
      'input[name="idempotencyKey"]',
    ) as HTMLInputElement;
    expect(screen.getByLabelText("Forward a copy to email")).toBeChecked();
    fireEvent.change(screen.getByLabelText("Recipients"), { target: { value: "specific" } });
    fireEvent.click(screen.getByLabelText("Alice"));
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Reply" } });
    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "body" } });

    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(1));
    const first = submittedForm(0).get("idempotencyKey");
    expect(first).not.toBe("key-initial-0001");
    expect(submittedForm(0).get("forwardToEmail")).toBe("on");
    expect(submittedForm(0).getAll("recipients")).toEqual(["alice"]);
    await waitFor(() => expect(hidden.value).not.toBe(first));
    expect(hidden.value).toMatch(UUID_PATTERN);
    expect(screen.getByText("This reply changed.")).toBeInTheDocument();

    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(2));
    expect(submittedForm(1).get("idempotencyKey")).toBe(hidden.value);
    await waitFor(() => expect(screen.getByText("Reply sent.")).toBeInTheDocument());
    expect(screen.getByLabelText("Reply")).toHaveValue("");
    expect(screen.getByLabelText("Alice")).not.toBeChecked();
    expect(screen.getByText("Reply sent.").closest("[aria-live]")).toHaveAttribute(
      "aria-live",
      "polite",
    );
  });

  it("clears typed extra usernames after success and includes them with selected recipients", async () => {
    mockReply.mockResolvedValueOnce({ success: true, message: "Reply sent." });
    renderForm();
    fireEvent.change(screen.getByLabelText("Recipients"), { target: { value: "specific" } });
    fireEvent.click(screen.getByLabelText("Alice"));
    fireEvent.change(screen.getByLabelText("Usernames not listed (optional)"), {
      target: { value: "carol, Alice  Bob" },
    });
    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("idempotencyKey")).not.toBe("key-initial-0001");
    expect(submittedForm(0).getAll("recipients")).toEqual(["alice", "carol", "Bob"]);
    await waitFor(() =>
      expect(screen.getByLabelText("Usernames not listed (optional)")).toHaveValue(""),
    );
    expect(screen.getByLabelText("Alice")).not.toBeChecked();
  });

  it("hides forwarding and the specific-member option when unavailable", () => {
    render(
      <ThreadReplyForm
        threadId="t1"
        threadScope="standalone"
        initialIdempotencyKey="key-initial-0001"
        candidates={[]}
        canForward={false}
        defaultForwardToEmail={false}
      />,
    );
    expect(screen.queryByLabelText("Forward a copy to email")).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Add participants" })).not.toBeInTheDocument();
  });

  it("distinguishes group-thread replies from standalone participant additions", async () => {
    renderForm({ threadScope: "group" });
    expect(screen.getByRole("option", { name: "Reply to group" })).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Reply to selected members (this message only)" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Add participants" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Recipients"), { target: { value: "specific" } });
    expect(
      screen.getByRole("group", { name: "Reply to selected members (this message only)" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Alice"));
    submitForm();
    await waitFor(() => expect(mockReply).toHaveBeenCalledTimes(1));
    expect(submittedForm(0).get("threadScope")).toBe("group");
    expect(submittedForm(0).get("scope")).toBe("specific");
    expect(submittedForm(0).getAll("recipients")).toEqual(["alice"]);
  });
});
