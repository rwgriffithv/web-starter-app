import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/message-crypto-browser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-browser")>();
  return {
    ...actual,
    assertE2eeSupport: vi.fn(),
    encryptE2eeEnvelope: vi.fn(),
    loadLocalIdentity: vi.fn(),
    unwrapGroupKey: vi.fn(),
  };
});

import {
  assertE2eeSupport,
  encryptE2eeEnvelope,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import {
  MessageProtocolError,
  type MessageWrapFields,
} from "@/lib/message-crypto-protocol";
import { SecureMessageForm } from "./secure-message-form";

const mockSupport = vi.mocked(assertE2eeSupport);
const mockEncrypt = vi.mocked(encryptE2eeEnvelope);
const mockLoad = vi.mocked(loadLocalIdentity);
const mockUnwrap = vi.mocked(unwrapGroupKey);

const GROUP_ID = "group-1";
const ROOT_ID = "root-1";
const WRAP: MessageWrapFields = {
  groupId: GROUP_ID,
  recipientAuthSub: "sub-viewer",
  suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
  recipientFingerprint: "a".repeat(64),
  ephemeralPublicKey: "eph",
  nonce: "nonce",
  wrappedKey: "wrapped",
  createdByAuthSub: "sub-viewer",
};
const GROUP_KEY = new Uint8Array(32).fill(9);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function renderForm(
  overrides: Partial<React.ComponentProps<typeof SecureMessageForm>> = {},
) {
  const action = vi.fn().mockResolvedValue({ success: false, error: "failed" });
  const view = render(
    <SecureMessageForm
      action={action}
      effectiveProtection="plaintext"
      sourceApp="app"
      viewerAuthSub="sub-viewer"
      groupId={GROUP_ID}
      {...overrides}
    />,
  );
  return { action: overrides.action ?? action, ...view };
}

function keyOf(): string {
  const id = screen.getByLabelText("Subject").id;
  return id.replace(/^subject-/, "");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSupport.mockResolvedValue(undefined);
  mockLoad.mockResolvedValue({
    fingerprint: "a".repeat(64),
    publicIdentityJson: "{}",
    privateIdentity: { suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256" },
  } as never);
  mockUnwrap.mockResolvedValue(GROUP_KEY);
  mockEncrypt.mockResolvedValue("ciphertext-envelope");
});

describe("SecureMessageForm", () => {
  it("renders disabled copy instead of a form", () => {
    const { container } = renderForm({ disabledMessage: "Sending is disabled." });
    expect(screen.getByText("Sending is disabled.")).toBeInTheDocument();
    expect(container.querySelector("form")).toBeNull();
  });

  it("submits plaintext fields, hidden fields, optional thread/reply selections, and clears after success", async () => {
    const action = vi.fn().mockResolvedValue({ success: true, message: "Message sent." });
    renderForm({
      action,
      hiddenFields: { groupId: GROUP_ID, surface: "conversation" },
      submitLabel: "Post reply",
      showThreadLabel: true,
      threadLabels: [{ label: "topic", displayName: "Topic Thread" }],
      replyToOptions: [{ value: "msg-0", label: "Earlier message" }],
      rootMessageId: ROOT_ID,
    });
    expect(screen.getByText("Protection: plaintext")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Subject" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Body" } });
    fireEvent.change(screen.getByLabelText("Thread label (optional)"), {
      target: { value: "topic" },
    });
    fireEvent.change(screen.getByLabelText("Reply context (optional)"), {
      target: { value: "msg-0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const data = action.mock.calls[0]?.[1] as FormData;
    const initialKey = data.get("idempotencyKey") as string;
    expect(initialKey).toMatch(UUID_PATTERN);
    expect(Object.fromEntries(data.entries())).toEqual({
      groupId: GROUP_ID,
      surface: "conversation",
      subject: "Subject",
      body: "Body",
      contentProtection: "plaintext",
      idempotencyKey: initialKey,
      label: "topic",
      replyToMessageId: "msg-0",
    });
    await waitFor(() => expect(screen.getByText("Message sent.")).toBeInTheDocument());
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("");
    expect((screen.getByLabelText("Thread label (optional)") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Reply context (optional)") as HTMLSelectElement).value).toBe("");
    expect(keyOf()).not.toBe(initialKey);
    expect(keyOf()).toMatch(UUID_PATTERN);
    expect(router.refresh).toHaveBeenCalled();
  });

  it("reuses idempotency keys on unchanged failed resubmits and rotates on regenerateKey/thread_exists", async () => {
    const action = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: "failed" })
      .mockResolvedValueOnce({ success: false, error: "retry", regenerateKey: true })
      .mockResolvedValueOnce({ success: false, error: "exists", threadId: "thread-9" });
    renderForm({ action, initialSubject: "Initial" });
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("Initial");
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Body" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const initialKey = (action.mock.calls[0]?.[1] as FormData).get("idempotencyKey") as string;
    expect(initialKey).toMatch(UUID_PATTERN);
    expect(screen.getByRole("alert")).toHaveTextContent("failed");
    await waitFor(() => expect(keyOf()).toBe(initialKey));

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(keyOf()).not.toBe(initialKey));
    expect(screen.getByRole("alert")).toHaveTextContent("retry");
    const rotated = keyOf();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/messages/threads/thread-9"),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("exists");
    expect(keyOf()).toBe(rotated);
  });

  it("prevents duplicate submits while pending and maps thrown errors", async () => {
    let resolve!: (value: { success: false; error: string }) => void;
    const action = vi.fn(
      () => new Promise<{ success: false; error: string }>((done) => (resolve = done)),
    );
    renderForm({ action });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "S" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "B" } });
    const button = screen.getByRole("button", { name: "Send" });
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Sending..." })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Sending..." }));
    expect(action).toHaveBeenCalledTimes(1);
    resolve({ success: false, error: "done" });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("done"));

    action.mockRejectedValueOnce(new Error("network"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The encrypted message could not be prepared on this device.",
      ),
    );
  });

  it("requires group/wrap/local identity for E2EE and sends encrypted envelopes with route AAD", async () => {
    const action = vi.fn().mockResolvedValue({ success: true });
    const { container, rerender } = renderForm({
      action,
      effectiveProtection: "e2ee",
      groupId: undefined,
    });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "S" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "B" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "End-to-end encryption requires a conversation.",
      ),
    );
    expect(action).not.toHaveBeenCalled();

    rerender(
      <SecureMessageForm
        action={action}
        effectiveProtection="e2ee"
        sourceApp="app"
        viewerAuthSub="sub-viewer"
        groupId={GROUP_ID}
        ownWrap={null}
      />,
    );
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "S" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "B" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "No conversation encryption key is available on this device. Finish encryption setup or ask a member to repair your key.",
      ),
    );

    rerender(
      <SecureMessageForm
        action={action}
        effectiveProtection="e2ee"
        sourceApp="app"
        viewerAuthSub="sub-viewer"
        groupId={GROUP_ID}
        ownWrap={WRAP}
        rootMessageId={ROOT_ID}
      />,
    );
    mockLoad.mockResolvedValueOnce(null);
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "S" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "B" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "No encryption identity is stored in this browser. Restore it in Message settings first.",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(mockSupport).toHaveBeenCalled();
    expect(mockUnwrap).toHaveBeenCalledWith(WRAP, { suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256" });
    expect(mockEncrypt).toHaveBeenCalledWith(
      { kind: "demo_note", subject: "S", body: "B" },
      GROUP_KEY,
      { sourceApp: "app", groupId: GROUP_ID, rootMessageId: ROOT_ID },
    );
    const data = action.mock.calls[0]?.[1] as FormData;
    expect(data.get("contentEnvelope")).toBe("ciphertext-envelope");
    expect(data.get("contentProtection")).toBe("e2ee");
    expect(container.querySelector("form")).not.toBeNull();
  });

  it("maps friendly crypto errors and rethrows redirect errors", async () => {
    const action = vi.fn().mockResolvedValue({ success: true });
    renderForm({
      action,
      effectiveProtection: "e2ee",
      groupId: GROUP_ID,
      ownWrap: WRAP,
    });
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "S" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "B" } });
    mockEncrypt.mockRejectedValueOnce(new MessageProtocolError("payload_too_large", "max"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Message content exceeds the payload limits.",
      ),
    );

    mockEncrypt.mockRejectedValueOnce(new MessageProtocolError("invalid_wrap", "bad"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Your encryption key could not be opened on this device. Restore your identity in Message settings.",
      ),
    );

    mockEncrypt.mockRejectedValueOnce(new MessageProtocolError("invalid_payload", "bad"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Check the subject and message content and try again.",
      ),
    );
    expect(action).not.toHaveBeenCalled();
  });

  it("restores a parked E2EE draft and clears it from storage", async () => {
    window.sessionStorage.setItem(
      `message.e2eeDraft:${GROUP_ID}`,
      JSON.stringify({ subject: "Parked subject", body: "Parked body", savedAt: Date.now() }),
    );
    renderForm({ effectiveProtection: "e2ee", ownWrap: WRAP });
    expect(
      await screen.findByText(
        "You composed a message that was not sent yet: starting this encrypted conversation had to finish encryption setup first.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Restore unsent message" }));
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe(
      "Parked subject",
    );
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(
      "Parked body",
    );
    expect(window.sessionStorage.getItem(`message.e2eeDraft:${GROUP_ID}`)).toBeNull();
  });

  it("discards a parked E2EE draft without touching the form", async () => {
    window.sessionStorage.setItem(
      `message.e2eeDraft:${GROUP_ID}`,
      JSON.stringify({ subject: "Parked", body: "Body", savedAt: Date.now() }),
    );
    renderForm({ effectiveProtection: "e2ee", ownWrap: WRAP });
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("");
    expect(window.sessionStorage.getItem(`message.e2eeDraft:${GROUP_ID}`)).toBeNull();
  });

  it("preselects an initial reply target only when it is an available option", async () => {
    const action = vi.fn().mockResolvedValue({ success: false, error: "failed" });
    const first = renderForm({
      action,
      replyToOptions: [
        { value: "msg-0", label: "Earlier message" },
        { value: "msg-1", label: "Other message" },
      ],
      initialReplyToMessageId: "msg-1",
    });
    expect((screen.getByLabelText("Reply context (optional)") as HTMLSelectElement).value).toBe(
      "msg-1",
    );
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "S" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "B" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect((action.mock.calls[0]?.[1] as FormData).get("replyToMessageId")).toBe("msg-1");
    first.unmount();

    renderForm({
      replyToOptions: [{ value: "msg-0", label: "Earlier message" }],
      initialReplyToMessageId: "msg-missing",
    });
    expect((screen.getByLabelText("Reply context (optional)") as HTMLSelectElement).value).toBe("");
  });
});
