import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/message-crypto-browser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-browser")>();
  return {
    ...actual,
    loadLocalIdentity: vi.fn(),
    unwrapGroupKey: vi.fn(),
  };
});

import {
  encryptE2eeEnvelope,
  generateGroupKey,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import {
  MESSAGE_E2EE_SUITE,
  type MessageWrapFields,
} from "@/lib/message-crypto-protocol";
import { E2eeMessageContent } from "./e2ee-message-content";

const mockLoad = vi.mocked(loadLocalIdentity);
const mockUnwrap = vi.mocked(unwrapGroupKey);

const GROUP_ID = "group-1";
const VIEWER = "sub-viewer";
const OWN_WRAP: MessageWrapFields = {
  groupId: GROUP_ID,
  recipientAuthSub: VIEWER,
  suite: MESSAGE_E2EE_SUITE,
  recipientFingerprint: "a".repeat(64),
  ephemeralPublicKey: "ephemeral",
  nonce: "nonce",
  wrappedKey: "wrapped",
  createdByAuthSub: VIEWER,
};
let groupKey: Uint8Array<ArrayBuffer>;

beforeEach(async () => {
  vi.clearAllMocks();
  groupKey = generateGroupKey();
  mockLoad.mockResolvedValue({
    fingerprint: "a".repeat(64),
    publicIdentityJson: "{}",
    privateIdentity: { suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256" },
  } as never);
  mockUnwrap.mockResolvedValue(groupKey);
});

describe("E2eeMessageContent", () => {
  it("decrypts a valid E2EE envelope and renders safe link and JSON data", async () => {
    const envelope = await encryptE2eeEnvelope(
      {
        kind: "demo_note",
        subject: "Secret subject",
        body: "Secret body",
        actionUrl: "https://example.test/open",
        data: { ticket: 42 },
      },
      groupKey,
      { sourceApp: "app", groupId: GROUP_ID },
    );
    mockUnwrap.mockResolvedValueOnce(groupKey);
    render(
      <E2eeMessageContent
        envelope={envelope}
        sourceApp="app"
        groupId={GROUP_ID}
        viewerAuthSub={VIEWER}
        ownWrap={OWN_WRAP}
      />,
    );
    expect(screen.getByText("Decrypting encrypted message...")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Secret subject" })).toBeInTheDocument();
    expect(screen.getByText("Secret body")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open link" })).toHaveAttribute(
      "href",
      "https://example.test/open",
    );
    expect(screen.getByText(/"ticket": 42/)).toBeInTheDocument();
    expect(mockUnwrap).toHaveBeenCalledWith(OWN_WRAP, {
      suite: MESSAGE_E2EE_SUITE,
    });
    expect(mockLoad).toHaveBeenCalledWith(VIEWER);
  });

  it("renders without a link when no actionUrl is present", async () => {
    const envelope = await encryptE2eeEnvelope(
      { kind: "demo_note", subject: "Plain link", body: "Body" },
      groupKey,
      { sourceApp: "app", groupId: GROUP_ID },
    );
    render(
      <E2eeMessageContent
        envelope={envelope}
        sourceApp="app"
        groupId={GROUP_ID}
        viewerAuthSub={VIEWER}
        ownWrap={OWN_WRAP}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Plain link" })).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("Body")).toBeInTheDocument();
  });

  it("fails closed without wrap/group, local identity, or with mismatched AAD/failed unwrap", async () => {
    const { unmount } = render(
      <E2eeMessageContent
        envelope="unused"
        sourceApp="app"
        groupId={GROUP_ID}
        viewerAuthSub={VIEWER}
        ownWrap={null}
      />,
    );
    expect(
      await screen.findByText(
        "Encrypted message — no conversation key is available for your account here.",
      ),
    ).toBeInTheDocument();
    unmount();

    const noGroup = render(
      <E2eeMessageContent
        envelope="unused"
        sourceApp="app"
        viewerAuthSub={VIEWER}
        ownWrap={OWN_WRAP}
      />,
    );
    expect(
      await screen.findByText(
        "Encrypted message — no conversation key is available for your account here.",
      ),
    ).toBeInTheDocument();
    noGroup.unmount();

    mockLoad.mockResolvedValueOnce(null);
    const noLocal = render(
      <E2eeMessageContent
        envelope="unused"
        sourceApp="app"
        groupId={GROUP_ID}
        viewerAuthSub={VIEWER}
        ownWrap={OWN_WRAP}
      />,
    );
    expect(
      await screen.findByText(
        "Encrypted message — restore your encryption identity on this device to view it.",
      ),
    ).toBeInTheDocument();
    expect(mockUnwrap).not.toHaveBeenCalled();
    noLocal.unmount();

    const envelope = await encryptE2eeEnvelope(
      { kind: "demo_note", subject: "Root bound", body: "Body" },
      groupKey,
      { sourceApp: "app", groupId: GROUP_ID, rootMessageId: "root-1" },
    );
    const wrongAad = render(
      <E2eeMessageContent
        envelope={envelope}
        sourceApp="app"
        groupId={GROUP_ID}
        rootMessageId="root-2"
        viewerAuthSub={VIEWER}
        ownWrap={OWN_WRAP}
      />,
    );
    expect(
      await screen.findByText(
        "Encrypted message — unable to decrypt with the available key on this device.",
      ),
    ).toBeInTheDocument();
    wrongAad.unmount();

    mockUnwrap.mockRejectedValueOnce(new Error("unwrap failed"));
    render(
      <E2eeMessageContent
        envelope={envelope}
        sourceApp="app"
        groupId={GROUP_ID}
        rootMessageId="root-1"
        viewerAuthSub={VIEWER}
        ownWrap={OWN_WRAP}
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByText(
          "Encrypted message — unable to decrypt with the available key on this device.",
        ),
      ).toBeInTheDocument(),
    );
  });
});
