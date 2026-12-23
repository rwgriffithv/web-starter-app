import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/message-crypto-browser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-browser")>();
  return {
    ...actual,
    assertE2eeSupport: vi.fn(),
    createGroupKeyAndWraps: vi.fn(),
    loadLocalIdentity: vi.fn(),
    unwrapGroupKey: vi.fn(),
  };
});
vi.mock("@/app/messages/conversations/actions", () => ({
  loadGroupWrapSetupContextAction: vi.fn(),
  submitInitialGroupWrapsAction: vi.fn(),
  submitWrapRepairsAction: vi.fn(),
}));

import {
  assertE2eeSupport,
  createGroupKeyAndWraps,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import {
  loadGroupWrapSetupContextAction,
  submitInitialGroupWrapsAction,
  submitWrapRepairsAction,
} from "@/app/messages/conversations/actions";
import {
  MESSAGE_E2EE_SUITE,
  encodeBase64Url,
  type MessageWrapFields,
} from "@/lib/message-crypto-protocol";
import { E2eeGroupSetup } from "./e2ee-group-setup";

const mockSupport = vi.mocked(assertE2eeSupport);
const mockCreate = vi.mocked(createGroupKeyAndWraps);
const mockLoad = vi.mocked(loadLocalIdentity);
const mockUnwrap = vi.mocked(unwrapGroupKey);
const mockContext = vi.mocked(loadGroupWrapSetupContextAction);
const mockSubmitInitial = vi.mocked(submitInitialGroupWrapsAction);
const mockSubmitRepairs = vi.mocked(submitWrapRepairsAction);

const GROUP_ID = "group-1";
const VIEWER = "sub-viewer";
const PEER = "sub-peer";
const FINGERPRINT = "a".repeat(64);
const GROUP_KEY = new Uint8Array(32).fill(7);
const OWN_WRAP: MessageWrapFields = {
  groupId: GROUP_ID,
  recipientAuthSub: VIEWER,
  suite: MESSAGE_E2EE_SUITE,
  recipientFingerprint: FINGERPRINT,
  ephemeralPublicKey: encodeBase64Url(new Uint8Array(32).fill(1)),
  nonce: encodeBase64Url(new Uint8Array(12).fill(2)),
  wrappedKey: encodeBase64Url(new Uint8Array(48).fill(3)),
  createdByAuthSub: VIEWER,
};

type WrapSetupContext = Awaited<ReturnType<typeof loadGroupWrapSetupContextAction>>;
type WrapSetupSuccess = Extract<WrapSetupContext, { ok: true }>;

function context(overrides: Partial<WrapSetupSuccess> = {}): WrapSetupSuccess {
  return {
    ok: true,
    groupId: GROUP_ID,
    groupCreatedAt: 1000,
    members: [
      {
        participantSubject: VIEWER,
        publicIdentityJson: '{"viewer":true}',
        fingerprint: FINGERPRINT,
        hasWrap: true,
      },
      {
        participantSubject: PEER,
        publicIdentityJson: '{"peer":true}',
        fingerprint: "b".repeat(64),
        hasWrap: false,
      },
    ],
    missingSubjects: [PEER],
    existingWrapCount: 1,
    ...overrides,
  };
}

function props(overrides: Partial<React.ComponentProps<typeof E2eeGroupSetup>> = {}) {
  return {
    groupId: GROUP_ID,
    viewerAuthSub: VIEWER,
    isOwner: true,
    coverageComplete: false,
    ownWrap: OWN_WRAP,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSupport.mockResolvedValue(undefined);
  mockLoad.mockResolvedValue({
    fingerprint: FINGERPRINT,
    publicIdentityJson: '{"viewer":true}',
    privateIdentity: { suite: MESSAGE_E2EE_SUITE },
  } as never);
  mockUnwrap.mockResolvedValue(GROUP_KEY);
  mockCreate.mockResolvedValue({ groupKey: GROUP_KEY, wraps: [OWN_WRAP] });
  mockContext.mockResolvedValue(context());
  mockSubmitInitial.mockResolvedValue({ ok: true, inserted: 2, unchanged: 0 });
  mockSubmitRepairs.mockResolvedValue({ ok: true, created: 1, unchanged: 0 });
});

describe("E2eeGroupSetup", () => {
  it("shows ready copy without a button when coverage is complete", () => {
    render(<E2eeGroupSetup {...props({ coverageComplete: true, ownWrap: null })} />);
    expect(
      screen.getByText("End-to-end encryption keys are ready for all members."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("creates an initial group key and commits wraps for an owner when none exist", async () => {
    mockContext.mockResolvedValueOnce(
      context({
        members: [
          { participantSubject: VIEWER, publicIdentityJson: '{"viewer":true}', fingerprint: FINGERPRINT, hasWrap: false },
          { participantSubject: PEER, publicIdentityJson: '{"peer":true}', fingerprint: "b".repeat(64), hasWrap: false },
        ],
        missingSubjects: [VIEWER, PEER],
        existingWrapCount: 0,
      }),
    );
    render(<E2eeGroupSetup {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Create or repair conversation keys" }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockSupport).toHaveBeenCalled();
    expect(mockLoad).toHaveBeenCalledWith(VIEWER);
    expect(mockCreate).toHaveBeenCalledWith({
      groupId: GROUP_ID,
      creatorAuthSub: VIEWER,
      recipients: [
        { recipientAuthSub: VIEWER, publicIdentity: '{"viewer":true}' },
        { recipientAuthSub: PEER, publicIdentity: '{"peer":true}' },
      ],
    });
    expect(mockSubmitInitial).toHaveBeenCalledWith({
      groupId: GROUP_ID,
      wraps: [OWN_WRAP],
    });
    await waitFor(() =>
      expect(screen.getByText("Encryption keys created for this conversation.")).toBeInTheDocument(),
    );
    expect(router.refresh).toHaveBeenCalled();
  });

  it("blocks initial setup for non-owners and missing local identities", async () => {
    mockContext.mockResolvedValueOnce(
      context({
        members: [
          { participantSubject: VIEWER, publicIdentityJson: '{"viewer":true}', fingerprint: FINGERPRINT, hasWrap: false },
        ],
        missingSubjects: [VIEWER],
        existingWrapCount: 0,
      }),
    );
    const { unmount } = render(<E2eeGroupSetup {...props({ isOwner: false })} />);
    fireEvent.click(screen.getByRole("button"));
    expect(
      await screen.findByText("Ask a conversation owner to finish encryption setup."),
    ).toBeInTheDocument();
    expect(mockCreate).not.toHaveBeenCalled();
    unmount();

    mockLoad.mockResolvedValueOnce(null);
    render(<E2eeGroupSetup {...props()} />);
    fireEvent.click(screen.getByRole("button"));
    expect(
      await screen.findByText(
        "Set up or restore your encryption identity in Message settings first.",
      ),
    ).toBeInTheDocument();
    expect(mockContext).toHaveBeenCalledTimes(1);
  });

  it("repairs only missing wraps by unwrapping the existing group key", async () => {
    render(<E2eeGroupSetup {...props()} />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(mockSubmitRepairs).toHaveBeenCalledTimes(1));
    expect(mockUnwrap).toHaveBeenCalledWith(OWN_WRAP, { suite: MESSAGE_E2EE_SUITE });
    expect(mockCreate).toHaveBeenCalledWith({
      groupId: GROUP_ID,
      creatorAuthSub: VIEWER,
      recipients: [{ recipientAuthSub: PEER, publicIdentity: '{"peer":true}' }],
      groupKey: GROUP_KEY,
    });
    expect(mockSubmitRepairs).toHaveBeenCalledWith({
      groupId: GROUP_ID,
      wraps: [OWN_WRAP],
    });
    await waitFor(() =>
      expect(screen.getByText("Missing conversation keys repaired.")).toBeInTheDocument(),
    );
    expect(router.refresh).toHaveBeenCalled();
  });

  it("fails closed when own wrap is missing, context reports stale keys, or an action fails", async () => {
    const { unmount } = render(<E2eeGroupSetup {...props({ ownWrap: null })} />);
    fireEvent.click(screen.getByRole("button"));
    expect(
      await screen.findByText(
        "Your key for this conversation is missing on this account. Restore your identity or ask a member to repair your key.",
      ),
    ).toBeInTheDocument();
    unmount();

    mockContext.mockResolvedValueOnce(
      context({
        members: [
          { participantSubject: VIEWER, publicIdentityJson: '{"viewer":true}', fingerprint: FINGERPRINT, hasWrap: true },
          { participantSubject: PEER, publicIdentityJson: '{"peer":true}', fingerprint: "b".repeat(64), hasWrap: true },
        ],
        missingSubjects: [],
      }),
    );
    const stale = render(<E2eeGroupSetup {...props({ coverageComplete: false })} />);
    fireEvent.click(screen.getByRole("button"));
    expect(
      await screen.findByText(/Conversation encryption keys are stale for one or more members/),
    ).toBeInTheDocument();
    expect(mockCreate).not.toHaveBeenCalled();
    stale.unmount();

    mockContext.mockResolvedValueOnce({ ok: false, error: "Not ready." });
    const notReady = render(<E2eeGroupSetup {...props()} />);
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("Not ready.")).toBeInTheDocument();
    notReady.unmount();

    mockSubmitRepairs.mockResolvedValueOnce({ ok: false, error: "Wrap save failed." });
    render(<E2eeGroupSetup {...props()} />);
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("Wrap save failed.")).toBeInTheDocument();
  });

  it("auto-starts owner setup once and suppresses unexpected crypto failures", async () => {
    mockUnwrap.mockRejectedValueOnce(new Error("bad wrap"));
    const { rerender } = render(<E2eeGroupSetup {...props({ autoStart: true })} />);
    await act(async () => {
      await waitFor(() => expect(mockContext).toHaveBeenCalledTimes(1));
    });
    expect(mockCreate).not.toHaveBeenCalled();
    rerender(<E2eeGroupSetup {...props({ autoStart: true })} />);
    await waitFor(() =>
      expect(
        screen.getByText("Encryption setup could not finish on this device. Reload and try again."),
      ).toBeInTheDocument(),
    );
    expect(mockContext).toHaveBeenCalledTimes(1);

    mockContext.mockResolvedValueOnce({ ok: false, error: "Not ready." });
    mockLoad.mockResolvedValueOnce(null);
    const { unmount } = render(
      <E2eeGroupSetup {...props({ autoStart: true, viewerAuthSub: "sub-other" })} />,
    );
    await waitFor(() =>
      expect(
        screen.getByText(
          "Set up or restore your encryption identity in Message settings first.",
        ),
      ).toBeInTheDocument(),
    );
    unmount();
  });
});
