import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const router = { push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./actions", () => ({ sendDirectMessageAction: vi.fn() }));

import { sendDirectMessageAction } from "./actions";
import { SendMessageForm } from "./send-form";

const mockSend = vi.mocked(sendDirectMessageAction);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Start direct message" }));
}

function hidden(container: HTMLElement, name: string): string {
  return (container.querySelector(`input[name="${name}"]`) as HTMLInputElement).value;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  mockSend.mockResolvedValue({ success: false, error: "failed" });
});

describe("SendMessageForm", () => {
  it("submits explicit protection, recipients, title, and rotates keys on change and conflict", async () => {
    const { container, unmount } = render(<SendMessageForm viewerReady={false} />);
    expect(screen.getByText(/Enter one or more usernames/)).toBeInTheDocument();
    expect(screen.getByText(/Finish E2EE setup in Message settings/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Forward a copy to my email")).not.toBeInTheDocument();
    expect(hidden(container, "idempotencyKey")).toBe("");
    expect(hidden(container, "clientKey")).toBe("");

    fireEvent.change(screen.getByLabelText("Recipients (usernames)"), {
      target: { value: "peer.user, other.user" },
    });
    const initialKey = hidden(container, "idempotencyKey");
    const initialClientKey = hidden(container, "clientKey");
    expect(initialKey).toMatch(UUID_PATTERN);
    expect(initialClientKey).toMatch(UUID_PATTERN);
    fireEvent.change(screen.getByLabelText("Conversation title (optional)"), {
      target: { value: "Planning" },
    });
    fireEvent.change(screen.getByLabelText("Content protection"), {
      target: { value: "managed" },
    });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Subject" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Body" } });

    const rotatedKey = hidden(container, "idempotencyKey");
    const rotatedClientKey = hidden(container, "clientKey");
    expect(rotatedKey).not.toBe(initialKey);
    expect(rotatedClientKey).not.toBe(initialClientKey);
    expect(rotatedKey).toMatch(UUID_PATTERN);

    submit();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    const data = mockSend.mock.calls[0]?.[1] as FormData;
    expect(data.get("recipients")).toBe("peer.user, other.user");
    expect(data.get("displayName")).toBe("Planning");
    expect(data.get("contentProtection")).toBe("managed");
    expect(data.get("subject")).toBe("Subject");
    expect(data.get("body")).toBe("Body");
    expect(data.get("idempotencyKey")).toBe(rotatedKey);
    expect(data.get("clientKey")).toBe(rotatedClientKey);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("failed"));

    mockSend.mockResolvedValueOnce({ success: false, error: "changed", regenerateKey: true });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start direct message" })).not.toBeDisabled(),
    );
    submit();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(hidden(container, "idempotencyKey")).not.toBe(rotatedKey));
    expect(hidden(container, "clientKey")).not.toBe(rotatedClientKey);
    expect(screen.getByRole("alert")).toHaveTextContent("changed");
    unmount();
  });

  it("shows viewer readiness notice only when not ready", () => {
    render(<SendMessageForm viewerReady />);
    expect(screen.queryByText(/Finish E2EE setup in Message settings/)).not.toBeInTheDocument();
  });

  it("reuses keys for unchanged resubmits", async () => {
    const { container } = render(<SendMessageForm viewerReady />);
    fireEvent.change(screen.getByLabelText("Recipients (usernames)"), {
      target: { value: "peer.user" },
    });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Subject" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Body" } });
    const initial = hidden(container, "idempotencyKey");
    submit();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect((mockSend.mock.calls[0]?.[1] as FormData).get("idempotencyKey")).toBe(initial);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start direct message" })).not.toBeDisabled(),
    );
    expect(hidden(container, "idempotencyKey")).toBe(initial);
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("Subject");
    submit();
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    expect((mockSend.mock.calls[1]?.[1] as FormData).get("idempotencyKey")).toBe(initial);
  });

  it("parks the composed message when E2EE creation hands off to setup", async () => {
    mockSend.mockResolvedValueOnce({
      success: true,
      groupId: "group-1",
      redirectTo: "/messages/group-1?setup=1",
    });
    render(<SendMessageForm viewerReady />);
    fireEvent.change(screen.getByLabelText("Recipients (usernames)"), {
      target: { value: "peer.user" },
    });
    fireEvent.change(screen.getByLabelText("Content protection"), {
      target: { value: "e2ee" },
    });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Unsent subject" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Unsent body" } });
    submit();
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/messages/group-1?setup=1"),
    );
    expect(window.sessionStorage.getItem("message.e2eeDraft:group-1")).toContain(
      "Unsent subject",
    );
  });
});
