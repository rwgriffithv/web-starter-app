import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/message-crypto-browser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-browser")>();
  return {
    ...actual,
    createBrowserIdentity: vi.fn(),
    createEncryptedBackup: vi.fn(),
    generateRecoveryCode: vi.fn(),
    loadLocalIdentity: vi.fn(),
    restoreIdentityFromBackup: vi.fn(),
    saveLocalIdentity: vi.fn(),
    verifyPublicIdentityJson: vi.fn(),
  };
});
vi.mock("./actions", () => ({
  registerCryptoIdentityAction: vi.fn(),
  resetCryptoIdentityAction: vi.fn(),
  updateCryptoBackupAction: vi.fn(),
}));

import {
  createBrowserIdentity,
  createEncryptedBackup,
  generateRecoveryCode,
  loadLocalIdentity,
  restoreIdentityFromBackup,
  saveLocalIdentity,
  verifyPublicIdentityJson,
} from "@/lib/message-crypto-browser";
import {
  registerCryptoIdentityAction,
  resetCryptoIdentityAction,
  updateCryptoBackupAction,
} from "./actions";
import { CryptoSettings, type CryptoIdentityView } from "./crypto-settings";

const mockCreateIdentity = vi.mocked(createBrowserIdentity);
const mockCreateBackup = vi.mocked(createEncryptedBackup);
const mockCode = vi.mocked(generateRecoveryCode);
const mockLoad = vi.mocked(loadLocalIdentity);
const mockRestore = vi.mocked(restoreIdentityFromBackup);
const mockSave = vi.mocked(saveLocalIdentity);
const mockVerify = vi.mocked(verifyPublicIdentityJson);
const mockRegister = vi.mocked(registerCryptoIdentityAction);
const mockReset = vi.mocked(resetCryptoIdentityAction);
const mockUpdate = vi.mocked(updateCryptoBackupAction);

const VIEWER = "sub-viewer";
const SUITE = "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256" as const;
const FINGERPRINT = "a".repeat(64);
const NEW_FINGERPRINT = "b".repeat(64);
const RECOVERY_CODE = "ABCD-EFGH-IJKL-MNOP";

function generated(fingerprint = FINGERPRINT) {
  return {
    fingerprint,
    publicIdentityJson: `{"fingerprint":"${fingerprint}"}`,
    publicDocument: {} as never,
    privateIdentity: {
      v: 1 as const,
      suite: SUITE,
      agreementPrivateKey: "agree-private",
      agreementPublicKey: "agree-public",
      signingPrivateKey: "sign-private",
      signingPublicKey: "sign-public",
    },
  };
}

const LOCAL_IDENTITY = generated();

const METADATA = {
  authSub: VIEWER,
  identityFingerprint: FINGERPRINT,
  suite: SUITE,
  kdf: "PBKDF2-SHA-256",
  kdfIterations: 600000,
  salt: "backup-salt",
  nonce: "backup-nonce",
  ciphertext: "backup-ciphertext",
};

const BACKUP = {
  identityFingerprint: FINGERPRINT,
  suite: SUITE,
  kdf: "PBKDF2-SHA-256",
  kdfIterations: 600000,
  salt: "backup-salt",
  nonce: "backup-nonce",
  ciphertext: "backup-ciphertext",
  version: 2,
};

const IDENTITY_WITH_BACKUP: CryptoIdentityView = {
  fingerprint: FINGERPRINT,
  publicIdentityJson: '{"fingerprint":"registered"}',
  backup: BACKUP,
};

const clipboardWrite = vi.fn();
let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;

function props(overrides: Partial<React.ComponentProps<typeof CryptoSettings>> = {}) {
  return {
    viewerAuthSub: VIEWER,
    ready: true,
    identity: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateIdentity.mockResolvedValue(generated() as never);
  mockCreateBackup.mockResolvedValue({ metadata: METADATA } as never);
  mockCode.mockReturnValue(RECOVERY_CODE);
  mockLoad.mockResolvedValue(null);
  mockRestore.mockResolvedValue(LOCAL_IDENTITY as never);
  mockSave.mockResolvedValue(undefined);
  mockVerify.mockResolvedValue({} as never);
  mockRegister.mockResolvedValue({ success: true });
  mockReset.mockResolvedValue({ success: true });
  mockUpdate.mockResolvedValue({ success: true });

  clipboardWrite.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: clipboardWrite },
    configurable: true,
  });
  createObjectURL = vi.fn(() => "blob:recovery");
  revokeObjectURL = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CryptoSettings", () => {
  it("reports identity, backup, readiness, and per-device status states", async () => {
    const view = render(<CryptoSettings {...props({ ready: false })} />);
    expect(
      screen.getByText("No encryption identity is registered for this account."),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Not on this device")).toBeInTheDocument());
    expect(screen.queryByText("E2EE ready")).not.toBeInTheDocument();
    view.unmount();

    const noBackup = render(
      <CryptoSettings
        {...props({
          ready: false,
          identity: { ...IDENTITY_WITH_BACKUP, backup: null },
        })}
      />,
    );
    expect(
      screen.getByText(
        "An encryption identity is registered, but its encrypted backup is incomplete.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create encrypted backup" })).toBeDisabled();
    expect(screen.queryByText("Update encrypted backup")).not.toBeInTheDocument();
    noBackup.unmount();

    const notReady = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP, ready: false })} />,
    );
    expect(
      screen.getByText(
        "Encryption identity and backup exist, but readiness checks did not pass.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("E2EE ready")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Restore encryption identity on this device" }),
    ).toBeInTheDocument();
    notReady.unmount();

    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP, ready: true })} />,
    );
    expect(
      screen.getByText("Encryption identity and encrypted backup are registered."),
    ).toBeInTheDocument();
    expect(screen.getByText("E2EE ready")).toBeInTheDocument();
    expect(await screen.findByText("This device ready")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replace backup with new recovery code" })).toBeEnabled();
    expect(screen.getByText(/aaaaaaaaaaaaaaaa/)).toBeInTheDocument();
  });

  it("sets up an identity, shows the recovery code once, and supports copy/download/dismiss", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<CryptoSettings {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set up end-to-end encryption" }));
    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    expect(mockCreateIdentity).toHaveBeenCalledTimes(1);
    expect(mockCode).toHaveBeenCalledTimes(1);
    expect(mockCreateBackup).toHaveBeenCalledWith({
      authSub: VIEWER,
      recoveryCode: RECOVERY_CODE,
      identity: expect.objectContaining({ fingerprint: FINGERPRINT }),
    });
    const formData = mockRegister.mock.calls[0]?.[1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({
      publicIdentityJson: LOCAL_IDENTITY.publicIdentityJson,
      fingerprint: FINGERPRINT,
      kdfIterations: "600000",
      salt: "backup-salt",
      nonce: "backup-nonce",
      ciphertext: "backup-ciphertext",
    });
    expect(formData.has("recoveryCode")).toBe(false);
    expect(mockSave).toHaveBeenCalledWith({
      authSub: VIEWER,
      identity: expect.objectContaining({ fingerprint: FINGERPRINT }),
    });
    expect(router.refresh).toHaveBeenCalled();
    expect(
      await screen.findByText(
        "Encryption identity and encrypted backup saved. Store this recovery code now; it is shown once and never stored on the server.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(RECOVERY_CODE)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(clipboardWrite).toHaveBeenCalledWith(RECOVERY_CODE));
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Download recovery file" }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob;
    const blobText = await blob.text();
    expect(blobText).toContain(RECOVERY_CODE);
    expect(blobText).toContain("cannot be recovered by the server");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:recovery");
    expect(click).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "I have stored it" }));
    expect(screen.queryByText(RECOVERY_CODE)).not.toBeInTheDocument();
  });

  it("maps setup failures from the action, browser crypto, and clipboard", async () => {
    mockRegister.mockResolvedValueOnce({
      success: false,
      error: "An encryption identity is already registered for this account.",
    });
    const view = render(<CryptoSettings {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set up end-to-end encryption" }));
    expect(
      await screen.findByText("An encryption identity is already registered for this account."),
    ).toBeInTheDocument();
    expect(mockSave).not.toHaveBeenCalled();
    view.unmount();

    mockCreateIdentity.mockRejectedValueOnce(new Error("unsupported"));
    const cryptoFailure = render(<CryptoSettings {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set up end-to-end encryption" }));
    expect(
      await screen.findByText(
        "Encryption setup failed. Use a supported browser with WebCrypto X25519/Ed25519 support; no plaintext fallback is available.",
      ),
    ).toBeInTheDocument();
    cryptoFailure.unmount();

    clipboardWrite.mockRejectedValueOnce(new Error("denied"));
    render(<CryptoSettings {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set up end-to-end encryption" }));
    await screen.findByText(RECOVERY_CODE);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(
      await screen.findByText(
        "Clipboard copy failed; download or write down the recovery code instead.",
      ),
    ).toBeInTheDocument();
  });

  it("finishes backup setup from the local identity and handles failures", async () => {
    const noBackup = { ...IDENTITY_WITH_BACKUP, backup: null };
    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    const view = render(
      <CryptoSettings {...props({ identity: noBackup })} />,
    );
    const button = screen.getByRole("button", { name: "Create encrypted backup" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(
      await screen.findByText(
        "Encrypted backup saved. Store this recovery code now; it is shown once and never stored on the server.",
      ),
    ).toBeInTheDocument();
    expect(mockCreateBackup).toHaveBeenCalledWith({
      authSub: VIEWER,
      recoveryCode: RECOVERY_CODE,
      identity: expect.objectContaining({ fingerprint: FINGERPRINT }),
    });
    expect(mockRegister).toHaveBeenCalledTimes(1);
    expect(router.refresh).toHaveBeenCalled();
    view.unmount();

    mockLoad.mockResolvedValueOnce(LOCAL_IDENTITY as never).mockResolvedValueOnce(null);
    const unavailable = render(
      <CryptoSettings {...props({ identity: noBackup })} />,
    );
    const unavailableButton = screen.getByRole("button", { name: "Create encrypted backup" });
    await waitFor(() => expect(unavailableButton).toBeEnabled());
    fireEvent.click(unavailableButton);
    expect(
      await screen.findByText(
        "No local encryption identity is available on this device to finish backup setup.",
      ),
    ).toBeInTheDocument();
    unavailable.unmount();

    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    mockRegister.mockResolvedValueOnce({ success: false, error: "Backup save conflict." });
    const actionFailure = render(
      <CryptoSettings {...props({ identity: noBackup })} />,
    );
    const actionButton = screen.getByRole("button", { name: "Create encrypted backup" });
    await waitFor(() => expect(actionButton).toBeEnabled());
    fireEvent.click(actionButton);
    expect(await screen.findByText("Backup save conflict.")).toBeInTheDocument();
    actionFailure.unmount();

    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    mockCreateBackup.mockRejectedValueOnce(new Error("crypto failure"));
    render(<CryptoSettings {...props({ identity: noBackup })} />);
    const thrownButton = screen.getByRole("button", { name: "Create encrypted backup" });
    await waitFor(() => expect(thrownButton).toBeEnabled());
    fireEvent.click(thrownButton);
    expect(await screen.findByText("Backup setup failed in this browser.")).toBeInTheDocument();
  });

  it("restores a local identity from backup with the correct inputs and fails closed", async () => {
    const view = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />,
    );
    const input = await screen.findByLabelText("Recovery code");
    fireEvent.change(input, { target: { value: RECOVERY_CODE } });
    fireEvent.click(screen.getByRole("button", { name: "Restore on this device" }));
    expect(
      await screen.findByText("Encryption identity restored on this device from backup."),
    ).toBeInTheDocument();
    expect(mockRestore).toHaveBeenCalledWith({
      authSub: VIEWER,
      backup: {
        authSub: VIEWER,
        identityFingerprint: FINGERPRINT,
        suite: SUITE,
        kdf: "PBKDF2-SHA-256",
        kdfIterations: 600000,
        salt: "backup-salt",
        nonce: "backup-nonce",
        ciphertext: "backup-ciphertext",
        version: 2,
      },
      recoveryCode: RECOVERY_CODE,
      expectedPublicIdentityJson: IDENTITY_WITH_BACKUP.publicIdentityJson,
      expectedFingerprint: FINGERPRINT,
    });
    expect(mockVerify).toHaveBeenCalledWith(LOCAL_IDENTITY.publicIdentityJson, FINGERPRINT);
    expect(mockSave).toHaveBeenCalledWith({
      authSub: VIEWER,
      identity: LOCAL_IDENTITY,
    });
    expect(screen.queryByLabelText("Recovery code")).not.toBeInTheDocument();
    expect(screen.getByText("This device ready")).toBeInTheDocument();
    expect(screen.getByText("Update encrypted backup")).toBeInTheDocument();
    view.unmount();

    mockSave.mockClear();
    mockRestore.mockRejectedValueOnce(new Error("wrong code"));
    const failure = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />,
    );
    fireEvent.change(await screen.findByLabelText("Recovery code"), {
      target: { value: "WRONG" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Restore on this device" }));
    expect(
      await screen.findByText(
        "Recovery code is incorrect or the backup is stale for this identity. No identity was restored.",
      ),
    ).toBeInTheDocument();
    expect(mockSave).not.toHaveBeenCalled();
    failure.unmount();
  });

  it("rotates the encrypted backup with expected version and handles failures", async () => {
    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    const view = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />,
    );
    const button = await screen.findByRole("button", {
      name: "Replace backup with new recovery code",
    });
    fireEvent.click(button);
    expect(
      await screen.findByText(
        "Encrypted backup replaced with a new recovery code. The old recovery code no longer restores this account. Store the new code now.",
      ),
    ).toBeInTheDocument();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    const formData = mockUpdate.mock.calls[0]?.[1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({
      expectedBackupVersion: "2",
      fingerprint: FINGERPRINT,
      kdfIterations: "600000",
      salt: "backup-salt",
      nonce: "backup-nonce",
      ciphertext: "backup-ciphertext",
    });
    expect(router.refresh).toHaveBeenCalled();
    expect(screen.getByText(RECOVERY_CODE)).toBeInTheDocument();
    view.unmount();

    mockLoad.mockResolvedValueOnce(LOCAL_IDENTITY as never).mockResolvedValueOnce(null);
    const missingLocal = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />,
    );
    const missingButton = await screen.findByRole("button", {
      name: "Replace backup with new recovery code",
    });
    fireEvent.click(missingButton);
    expect(
      await screen.findByText(
        "Restore your local encryption identity on this device before updating its backup.",
      ),
    ).toBeInTheDocument();
    missingLocal.unmount();

    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    mockUpdate.mockResolvedValueOnce({
      success: false,
      error:
        "Your encryption identity or backup changed on another device or tab. Reload and verify before retrying.",
    });
    const conflict = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Replace backup with new recovery code" }),
    );
    expect(
      await screen.findByText(
        "Your encryption identity or backup changed on another device or tab. Reload and verify before retrying.",
      ),
    ).toBeInTheDocument();
    conflict.unmount();

    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    mockCreateBackup.mockRejectedValueOnce(new Error("backup encryption failed"));
    render(<CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Replace backup with new recovery code" }),
    );
    expect(await screen.findByText("Backup update failed in this browser.")).toBeInTheDocument();
  });

  it("resets the identity only after confirmation and returns a new recovery code", async () => {
    mockCreateIdentity.mockResolvedValue(generated(NEW_FINGERPRINT) as never);
    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    const view = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />,
    );
    await screen.findByText("This device ready");
    const resetButton = screen.getByRole("button", { name: "Confirm identity reset" });
    expect(resetButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type RESET to confirm"), {
      target: { value: "RESET" },
    });
    expect(resetButton).toBeEnabled();
    fireEvent.click(resetButton);

    await waitFor(() => expect(mockReset).toHaveBeenCalledTimes(1));
    expect(mockCreateIdentity).toHaveBeenCalledTimes(1);
    expect(mockCreateBackup).toHaveBeenCalledWith({
      authSub: VIEWER,
      recoveryCode: RECOVERY_CODE,
      identity: expect.objectContaining({ fingerprint: NEW_FINGERPRINT }),
    });
    const formData = mockReset.mock.calls[0]?.[1] as FormData;
    expect(Object.fromEntries(formData.entries())).toEqual({
      confirmReset: "RESET",
      expectedFingerprint: FINGERPRINT,
      expectedBackupVersion: "2",
      publicIdentityJson: `{"fingerprint":"${NEW_FINGERPRINT}"}`,
      fingerprint: NEW_FINGERPRINT,
      kdfIterations: "600000",
      salt: "backup-salt",
      nonce: "backup-nonce",
      ciphertext: "backup-ciphertext",
    });
    expect(mockSave).toHaveBeenCalledWith({
      authSub: VIEWER,
      identity: expect.objectContaining({ fingerprint: NEW_FINGERPRINT }),
    });
    expect(
      await screen.findByText("Encryption identity reset. Previous encrypted content is unreadable with this identity; start a new encrypted conversation. Store your new recovery code now."),
    ).toBeInTheDocument();
    expect(screen.getByText(RECOVERY_CODE)).toBeInTheDocument();
    expect((screen.getByLabelText("Type RESET to confirm") as HTMLInputElement).value).toBe("");
    expect(router.refresh).toHaveBeenCalled();
    view.unmount();

    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    mockReset.mockResolvedValueOnce({
      success: false,
      error:
        "An encryption identity is already registered for this account. Reload to verify it, restore from backup, or confirm an identity reset.",
    });
    const actionFailure = render(
      <CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Type RESET to confirm")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Type RESET to confirm"), {
      target: { value: "RESET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm identity reset" }));
    expect(
      await screen.findByText(
        "An encryption identity is already registered for this account. Reload to verify it, restore from backup, or confirm an identity reset.",
      ),
    ).toBeInTheDocument();
    actionFailure.unmount();

    mockLoad.mockResolvedValue(LOCAL_IDENTITY as never);
    mockCreateIdentity.mockRejectedValueOnce(new Error("reset crypto failed"));
    render(<CryptoSettings {...props({ identity: IDENTITY_WITH_BACKUP })} />);
    await waitFor(() =>
      expect(screen.getByLabelText("Type RESET to confirm")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Type RESET to confirm"), {
      target: { value: "RESET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm identity reset" }));
    expect(await screen.findByText("Identity reset failed in this browser.")).toBeInTheDocument();
  });
});
