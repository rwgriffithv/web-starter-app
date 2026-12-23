import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ createConversationAction: vi.fn() }));

import { createConversationAction } from "./actions";
import { CreateConversationForm } from "./create-conversation-form";
import type { MessageLabelCatalog } from "@/lib/message-labels";

const mockCreate = vi.mocked(createConversationAction);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const groups: MessageLabelCatalog["groups"] = [
  {
    label: "general",
    displayName: "General",
    kind: "room",
    postPolicy: "members",
    memberVisibility: "members",
    createPolicy: "users",
  },
  {
    label: "announcements",
    displayName: "Announcements",
    kind: "list",
    postPolicy: "owners",
    memberVisibility: "owners",
    createPolicy: "admin",
  },
];

function clientKeyOf(container: HTMLElement): string {
  return (container.querySelector('input[name="clientKey"]') as HTMLInputElement).value;
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Create conversation" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCreate.mockResolvedValue({ success: false, error: "failed" });
});

describe("CreateConversationForm", () => {
  it("submits explicit protection, label, name, members, and limit with a rotating clientKey", async () => {
    const { container } = render(
      <CreateConversationForm groups={groups} defaultMemberLimit={20} />,
    );
    expect(screen.getByLabelText("Conversation type")).toHaveValue("general");
    expect(screen.getByLabelText("Content protection")).toHaveValue("plaintext");
    expect(screen.getByLabelText("Member limit")).toHaveValue(20);
    expect(clientKeyOf(container)).toBe("");

    fireEvent.change(screen.getByLabelText("Conversation type"), {
      target: { value: "announcements" },
    });
    const labelKey = clientKeyOf(container);
    expect(labelKey).toMatch(UUID_PATTERN);
    fireEvent.change(screen.getByLabelText("Conversation name"), {
      target: { value: "Launch Room" },
    });
    const nameKey = clientKeyOf(container);
    expect(nameKey).not.toBe(labelKey);
    fireEvent.change(screen.getByLabelText("Content protection"), {
      target: { value: "e2ee" },
    });
    const protectionKey = clientKeyOf(container);
    expect(protectionKey).not.toBe(nameKey);
    fireEvent.change(screen.getByLabelText(/Initial members/), {
      target: { value: "peer.user" },
    });
    const membersKey = clientKeyOf(container);
    expect(membersKey).not.toBe(protectionKey);
    fireEvent.change(screen.getByLabelText("Member limit"), {
      target: { value: "12" },
    });
    const limitKey = clientKeyOf(container);
    expect(limitKey).not.toBe(membersKey);
    expect(limitKey).toMatch(UUID_PATTERN);

    submit();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const data = mockCreate.mock.calls[0]?.[1] as FormData;
    expect(Object.fromEntries(data.entries())).toEqual({
      clientKey: limitKey,
      label: "announcements",
      displayName: "Launch Room",
      contentProtection: "e2ee",
      initialMembers: "peer.user",
      memberLimit: "12",
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create conversation" })).not.toBeDisabled(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("failed");
  });

  it("reuses the clientKey for unchanged resubmits and rotates it on regenerateKey", async () => {
    const { container } = render(
      <CreateConversationForm groups={groups} defaultMemberLimit={20} />,
    );
    fireEvent.change(screen.getByLabelText("Conversation name"), {
      target: { value: "Room" },
    });
    const key = clientKeyOf(container);
    submit();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect((mockCreate.mock.calls[0]?.[1] as FormData).get("clientKey")).toBe(key);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create conversation" })).not.toBeDisabled(),
    );
    submit();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    expect((mockCreate.mock.calls[1]?.[1] as FormData).get("clientKey")).toBe(key);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create conversation" })).not.toBeDisabled(),
    );

    mockCreate.mockResolvedValueOnce({
      success: false,
      error: "conflict",
      regenerateKey: true,
    });
    submit();
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(clientKeyOf(container)).not.toBe(key));
    expect(screen.getByRole("alert")).toHaveTextContent("conflict");
  });

  it("catches unexpected action rejections with friendly copy", async () => {
    mockCreate.mockRejectedValueOnce(new Error("network"));
    render(<CreateConversationForm groups={groups} />);
    fireEvent.change(screen.getByLabelText("Conversation name"), {
      target: { value: "Room" },
    });
    submit();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The conversation could not be created. Try again.",
      ),
    );
    expect(screen.getByLabelText("Member limit")).toHaveValue(20);
  });
});
