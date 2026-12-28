"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createBrowserIdentity,
  createEncryptedBackup,
  generateRecoveryCode,
  loadLocalIdentity,
  restoreIdentityFromBackup,
  saveLocalIdentity,
  verifyPublicIdentityJson,
  type GeneratedBrowserIdentity,
  type RestoredBrowserIdentity,
} from "@/lib/message-crypto-browser";
import {
  registerCryptoIdentityAction,
  resetCryptoIdentityAction,
  updateCryptoBackupAction,
  type CryptoActionState,
} from "./actions";

export interface CryptoBackupView {
  identityFingerprint: string;
  suite: string;
  kdf: string;
  kdfIterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
  version: number;
}

export interface CryptoIdentityView {
  fingerprint: string;
  publicIdentityJson: string;
  backup: CryptoBackupView | null;
}

export interface CryptoSettingsProps {
  viewerAuthSub: string;
  ready: boolean;
  identity: CryptoIdentityView | null;
}

interface CryptoBackupMetadata {
  kdfIterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
}

function appendMetadata(formData: FormData, metadata: CryptoBackupMetadata) {
  formData.set("kdfIterations", String(metadata.kdfIterations));
  formData.set("salt", metadata.salt);
  formData.set("nonce", metadata.nonce);
  formData.set("ciphertext", metadata.ciphertext);
}

function recoveryFilename(): string {
  return "message-encryption-recovery-code.txt";
}

export function CryptoSettings({ viewerAuthSub, ready, identity }: CryptoSettingsProps) {
  const router = useRouter();
  const [localState, setLocalState] = useState<"checking" | "present" | "absent">("checking");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [restoreCode, setRestoreCode] = useState("");
  const [confirmReset, setConfirmReset] = useState("");

  useEffect(() => {
    let cancelled = false;
    loadLocalIdentity(viewerAuthSub)
      .then((local) => {
        if (!cancelled) setLocalState(local === null ? "absent" : "present");
      })
      .catch(() => {
        if (!cancelled) setLocalState("absent");
      });
    return () => {
      cancelled = true;
    };
  }, [viewerAuthSub, identity?.fingerprint]);

  function clearStatus() {
    setError(null);
    setMessage(null);
  }

  async function handleSetup() {
    clearStatus();
    setPending(true);
    try {
      const generated = await createBrowserIdentity();
      const code = generateRecoveryCode();
      const encrypted = await createEncryptedBackup({
        authSub: viewerAuthSub,
        recoveryCode: code,
        identity: generated,
      });
      const formData = new FormData();
      formData.set("publicIdentityJson", generated.publicIdentityJson);
      formData.set("fingerprint", generated.fingerprint);
      appendMetadata(formData, encrypted.metadata);
      const result: CryptoActionState = await registerCryptoIdentityAction(null, formData);
      if (!result.success) {
        setError(result.error ?? "Encryption setup failed.");
        return;
      }
      await saveLocalIdentity({ authSub: viewerAuthSub, identity: generated });
      setLocalState("present");
      setRecoveryCode(code);
      setMessage(
        "Encryption identity and encrypted backup saved. Store this recovery code now; it is shown once and never stored on the server.",
      );
      router.refresh();
    } catch {
      setError(
        "Encryption setup failed. Use a supported browser with WebCrypto X25519/Ed25519 support; no plaintext fallback is available.",
      );
    } finally {
      setPending(false);
    }
  }

  async function handleFinishBackup() {
    clearStatus();
    if (localState !== "present") {
      setError("No local encryption identity is available on this device to finish backup setup.");
      return;
    }
    setPending(true);
    try {
      const local = await loadLocalIdentity(viewerAuthSub);
      if (!local) {
        setError("No local encryption identity is available on this device to finish backup setup.");
        return;
      }
      const code = generateRecoveryCode();
      const encrypted = await createEncryptedBackup({
        authSub: viewerAuthSub,
        recoveryCode: code,
        identity: local,
      });
      const formData = new FormData();
      formData.set("publicIdentityJson", local.publicIdentityJson);
      formData.set("fingerprint", local.fingerprint);
      appendMetadata(formData, encrypted.metadata);
      const result = await registerCryptoIdentityAction(null, formData);
      if (!result.success) {
        setError(result.error ?? "Backup setup failed.");
        return;
      }
      setRecoveryCode(code);
      setMessage(
        "Encrypted backup saved. Store this recovery code now; it is shown once and never stored on the server.",
      );
      router.refresh();
    } catch {
      setError("Backup setup failed in this browser.");
    } finally {
      setPending(false);
    }
  }

  async function handleRestore(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearStatus();
    if (!identity?.backup) {
      setError("No encrypted backup is available to restore.");
      return;
    }
    setPending(true);
    try {
      const restored: RestoredBrowserIdentity = await restoreIdentityFromBackup({
        authSub: viewerAuthSub,
        backup: {
          authSub: viewerAuthSub,
          identityFingerprint: identity.backup.identityFingerprint,
          suite: identity.backup.suite as "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
          kdf: "PBKDF2-SHA-256",
          kdfIterations: identity.backup.kdfIterations,
          salt: identity.backup.salt,
          nonce: identity.backup.nonce,
          ciphertext: identity.backup.ciphertext,
          version: identity.backup.version,
        },
        recoveryCode: restoreCode,
        expectedPublicIdentityJson: identity.publicIdentityJson,
        expectedFingerprint: identity.fingerprint,
      });
      await verifyPublicIdentityJson(restored.publicIdentityJson, identity.fingerprint);
      await saveLocalIdentity({ authSub: viewerAuthSub, identity: restored });
      setRestoreCode("");
      setLocalState("present");
      setMessage("Encryption identity restored on this device from backup.");
    } catch {
      setError(
        "Recovery code is incorrect or the backup is stale for this identity. No identity was restored.",
      );
    } finally {
      setPending(false);
    }
  }

  async function handleRotateBackup() {
    clearStatus();
    if (!identity?.backup) {
      setError("No encrypted backup exists yet.");
      return;
    }
    setPending(true);
    try {
      const local = await loadLocalIdentity(viewerAuthSub);
      if (!local) {
        setError("Restore your local encryption identity on this device before updating its backup.");
        return;
      }
      const code = generateRecoveryCode();
      const encrypted = await createEncryptedBackup({
        authSub: viewerAuthSub,
        recoveryCode: code,
        identity: local as GeneratedBrowserIdentity,
      });
      const formData = new FormData();
      formData.set("expectedBackupVersion", String(identity.backup.version));
      formData.set("fingerprint", local.fingerprint);
      appendMetadata(formData, encrypted.metadata);
      const result = await updateCryptoBackupAction(null, formData);
      if (!result.success) {
        setError(result.error ?? "Backup update failed.");
        return;
      }
      setRecoveryCode(code);
      setMessage(
        "Encrypted backup replaced with a new recovery code. The old recovery code no longer restores this account. Store the new code now.",
      );
      router.refresh();
    } catch {
      setError("Backup update failed in this browser.");
    } finally {
      setPending(false);
    }
  }

  async function handleReset() {
    clearStatus();
    if (!identity?.backup) {
      setError("Identity reset requires an existing encrypted backup to confirm the current state.");
      return;
    }
    if (confirmReset !== "RESET") {
      setError("Type RESET to confirm replacing your encryption identity.");
      return;
    }
    setPending(true);
    try {
      const generated = await createBrowserIdentity();
      const code = generateRecoveryCode();
      const encrypted = await createEncryptedBackup({
        authSub: viewerAuthSub,
        recoveryCode: code,
        identity: generated,
      });
      const formData = new FormData();
      formData.set("confirmReset", "RESET");
      formData.set("expectedFingerprint", identity.fingerprint);
      formData.set("expectedBackupVersion", String(identity.backup.version));
      formData.set("publicIdentityJson", generated.publicIdentityJson);
      formData.set("fingerprint", generated.fingerprint);
      appendMetadata(formData, encrypted.metadata);
      const result = await resetCryptoIdentityAction(null, formData);
      if (!result.success) {
        setError(result.error ?? "Identity reset failed.");
        return;
      }
      await saveLocalIdentity({ authSub: viewerAuthSub, identity: generated });
      setLocalState("present");
      setConfirmReset("");
      setRecoveryCode(code);
      setMessage(
        "Encryption identity reset. Previous encrypted content is unreadable with this identity; start a new encrypted conversation. Store your new recovery code now.",
      );
      router.refresh();
    } catch {
      setError("Identity reset failed in this browser.");
    } finally {
      setPending(false);
    }
  }

  function downloadRecoveryCode() {
    if (!recoveryCode) return;
    const blob = new Blob(
      [
        "Message encryption recovery code\n",
        "Keep this code private. It decrypts your encryption identity backup and cannot be recovered by the server.\n\n",
        recoveryCode,
        "\n",
      ],
      { type: "text/plain" },
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = recoveryFilename();
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function copyRecoveryCode() {
    if (!recoveryCode) return;
    try {
      await navigator.clipboard.writeText(recoveryCode);
      setCopied(true);
    } catch {
      setError("Clipboard copy failed; download or write down the recovery code instead.");
    }
  }

  let stateText: string;
  if (!identity) {
    stateText = "No encryption identity is registered for this account.";
  } else if (!identity.backup) {
    stateText = "An encryption identity is registered, but its encrypted backup is incomplete.";
  } else if (!ready) {
    stateText = "Encryption identity and backup exist, but readiness checks did not pass.";
  } else {
    stateText = "Encryption identity and encrypted backup are registered.";
  }

  return (
    <>
      <section className="message-section" aria-labelledby="e2ee-identity-heading">
        <h2 id="e2ee-identity-heading">End-to-end encryption identity</h2>
        <p className="message-help">
          End-to-end encrypted conversations use a long-lived identity stored only in this browser
          plus an encrypted backup protected by a recovery code. The server stores public keys and
          opaque ciphertext only; it never receives your private keys, recovery code, or group keys.
        </p>
        <p className="message-meta">
          <strong>Status:</strong> {stateText}{" "}
          {ready && identity?.backup ? (
            <span className="badge badge-verified">E2EE ready</span>
          ) : null}{" "}
          {localState === "present" ? (
            <span className="badge badge-verified">This device ready</span>
          ) : localState === "absent" ? (
            <span className="badge badge-guest">Not on this device</span>
          ) : null}
        </p>
        {identity ? (
          <p className="message-meta-line">
            Identity fingerprint: <code>{identity.fingerprint.slice(0, 16)}…</code>
          </p>
        ) : null}
        {error ? (
          <p className="message-error" role="alert">
            {error}
          </p>
        ) : null}
        {message ? (
          <p className="message-notice" role="status">
            {message}
          </p>
        ) : null}

        {recoveryCode ? (
          <div className="message-detail-card" role="status">
            <h3>Recovery code — shown once</h3>
            <p className="message-error">
              Write this down or download it now. Anyone with this code and access to your account
              can restore your encryption identity. It is never stored on the server and cannot be
              shown again.
            </p>
            <pre className="message-data">{recoveryCode}</pre>
            <div className="message-action-buttons">
              <button type="button" className="btn btn-outline" onClick={copyRecoveryCode}>
                {copied ? "Copied" : "Copy code"}
              </button>
              <button type="button" className="btn btn-outline" onClick={downloadRecoveryCode}>
                Download recovery file
              </button>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => {
                  setRecoveryCode(null);
                  setCopied(false);
                }}
              >
                I have stored it
              </button>
            </div>
          </div>
        ) : null}

        {!identity ? (
          <div className="message-detail-card">
            <h3>Set up encryption</h3>
            <p className="message-help">
              Generates a new browser-held identity, encrypts its backup with a recovery code, and
              registers only the public identity and opaque backup.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={pending}
              onClick={handleSetup}
            >
              {pending ? "Setting up..." : "Set up end-to-end encryption"}
            </button>
          </div>
        ) : null}

        {identity && !identity.backup ? (
          <div className="message-detail-card">
            <h3>Finish backup setup</h3>
            <p className="message-help">
              Your registered identity is not overwritten. Finish creating its encrypted backup
              from the local identity on this device, or reset explicitly if it is unavailable.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={pending || localState !== "present"}
              onClick={handleFinishBackup}
            >
              {pending ? "Saving backup..." : "Create encrypted backup"}
            </button>
          </div>
        ) : null}

        {identity?.backup && localState === "absent" ? (
          <div className="message-detail-card">
            <h3>Restore encryption identity on this device</h3>
            <p className="message-help">
              Enter your recovery code to decrypt the backup locally. The code is used only in this
              browser and is never sent to the server.
            </p>
            <form onSubmit={handleRestore} className="message-form">
              <div className="form-group">
                <label htmlFor="recovery-code">Recovery code</label>
                <input
                  id="recovery-code"
                  name="recoveryCode"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={restoreCode}
                  onChange={(event) => setRestoreCode(event.target.value)}
                  required
                />
              </div>
              <button type="submit" className="btn btn-primary" disabled={pending}>
                {pending ? "Verifying..." : "Restore on this device"}
              </button>
            </form>
          </div>
        ) : null}

        {identity?.backup && localState === "present" ? (
          <div className="message-detail-card">
            <h3>Update encrypted backup</h3>
            <p className="message-help">
              Re-encrypt the same identity with a fresh recovery code and replace the stored
              encrypted backup. The old recovery code stops working.
            </p>
            <button
              type="button"
              className="btn btn-outline"
              disabled={pending}
              onClick={handleRotateBackup}
            >
              {pending ? "Updating..." : "Replace backup with new recovery code"}
            </button>
          </div>
        ) : null}

        {identity?.backup ? (
          <div className="message-detail-card">
            <h3>Reset encryption identity</h3>
            <p className="message-error">
              Explicit reset replaces your identity and backup, deletes your key wraps for old
              conversations, and makes old end-to-end encrypted content unreadable by this identity.
              Other members keep access; start a new encrypted conversation after resetting.
            </p>
            <div className="form-group">
              <label htmlFor="confirm-reset">Type RESET to confirm</label>
              <input
                id="confirm-reset"
                name="confirmReset"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={confirmReset}
                onChange={(event) => setConfirmReset(event.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-outline"
              disabled={pending || confirmReset !== "RESET"}
              onClick={handleReset}
            >
              {pending ? "Resetting..." : "Confirm identity reset"}
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
