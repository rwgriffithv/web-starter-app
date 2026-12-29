<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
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
import { MESSAGE_E2EE_SUITE } from "@/lib/message-crypto-protocol";
import { registerCryptoIdentity, resetCryptoIdentity, updateCryptoBackup } from "../api";
import {
  CRYPTO_BACKUP_EXISTS_MESSAGE,
  CRYPTO_BAD_INPUT_MESSAGE,
  CRYPTO_CONFLICT_MESSAGE,
  CRYPTO_IDENTITY_EXISTS_MESSAGE,
  errorCode,
  UNRECOGNIZED_MESSAGE,
} from "../errors";
import type { CryptoIdentityView } from "../types";

const props = defineProps<{
  viewerAuthSub: string;
  ready: boolean;
  identity: CryptoIdentityView | null;
}>();

const emit = defineEmits<{ updated: [] }>();

const localState = ref<"checking" | "present" | "absent">("checking");
const recoveryCode = ref<string | null>(null);
const state = ref<ActionState | null>(null);
const successText = ref("");
const pendingText = ref("Working...");
const pending = ref(false);
const copied = ref(false);
const restoreCode = ref("");
const confirmReset = ref("");

let localCheckGeneration = 0;

async function checkLocalIdentity(): Promise<void> {
  const current = ++localCheckGeneration;
  try {
    const local = await loadLocalIdentity(props.viewerAuthSub);
    if (current === localCheckGeneration) {
      localState.value = local === null ? "absent" : "present";
    }
  } catch {
    if (current === localCheckGeneration) localState.value = "absent";
  }
}

onMounted(() => {
  void checkLocalIdentity();
});

watch(
  () => [props.viewerAuthSub, props.identity?.fingerprint],
  () => {
    void checkLocalIdentity();
  },
);

function clearStatus(): void {
  state.value = null;
  successText.value = "";
}

function fail(error: string): void {
  state.value = { success: false, error };
}

function succeed(message: string): void {
  successText.value = message;
  state.value = { success: true };
}

function cryptoErrorText(caught: unknown, fallback: string): string {
  const code = errorCode(caught);
  if (code === "conflict") return CRYPTO_CONFLICT_MESSAGE;
  if (code === "identity_exists") return CRYPTO_IDENTITY_EXISTS_MESSAGE;
  if (code === "backup_exists") return CRYPTO_BACKUP_EXISTS_MESSAGE;
  if (code === "invalid") return CRYPTO_BAD_INPUT_MESSAGE;
  if (code !== undefined && (code.includes(" ") || /^[A-Z]/.test(code) || /[.!?]$/.test(code))) {
    return code;
  }
  if (code !== undefined && code !== UNRECOGNIZED_MESSAGE && code !== "request_failed") {
    return code;
  }
  return fallback;
}

async function handleSetup(): Promise<void> {
  clearStatus();
  pendingText.value = "Setting up encryption...";
  pending.value = true;
  try {
    const generated = await createBrowserIdentity();
    const code = generateRecoveryCode();
    const encrypted = await createEncryptedBackup({
      authSub: props.viewerAuthSub,
      recoveryCode: code,
      identity: generated,
    });
    const result = await registerCryptoIdentity({
      publicIdentityJson: generated.publicIdentityJson,
      fingerprint: generated.fingerprint,
      kdfIterations: encrypted.metadata.kdfIterations,
      salt: encrypted.metadata.salt,
      nonce: encrypted.metadata.nonce,
      ciphertext: encrypted.metadata.ciphertext,
    });
    if (!result.success || result.error) {
      fail(result.error ?? "Encryption setup failed.");
      return;
    }
    await saveLocalIdentity({ authSub: props.viewerAuthSub, identity: generated });
    localState.value = "present";
    recoveryCode.value = code;
    succeed(
      "Encryption identity and encrypted backup saved. Store this recovery code now; it is shown once and never stored on the server.",
    );
    emit("updated");
  } catch (caught) {
    fail(
      cryptoErrorText(
        caught,
        "Encryption setup failed. Use a supported browser with WebCrypto X25519/Ed25519 support; no plaintext fallback is available.",
      ),
    );
  } finally {
    pending.value = false;
  }
}

async function handleFinishBackup(): Promise<void> {
  clearStatus();
  if (localState.value !== "present") {
    fail("No local encryption identity is available on this device to finish backup setup.");
    return;
  }
  pendingText.value = "Saving encrypted backup...";
  pending.value = true;
  try {
    const local = await loadLocalIdentity(props.viewerAuthSub);
    if (!local) {
      fail("No local encryption identity is available on this device to finish backup setup.");
      return;
    }
    const code = generateRecoveryCode();
    const encrypted = await createEncryptedBackup({
      authSub: props.viewerAuthSub,
      recoveryCode: code,
      identity: local,
    });
    const result = await registerCryptoIdentity({
      publicIdentityJson: local.publicIdentityJson,
      fingerprint: local.fingerprint,
      kdfIterations: encrypted.metadata.kdfIterations,
      salt: encrypted.metadata.salt,
      nonce: encrypted.metadata.nonce,
      ciphertext: encrypted.metadata.ciphertext,
    });
    if (!result.success || result.error) {
      fail(result.error ?? "Backup setup failed.");
      return;
    }
    recoveryCode.value = code;
    succeed(
      "Encrypted backup saved. Store this recovery code now; it is shown once and never stored on the server.",
    );
    emit("updated");
  } catch (caught) {
    fail(cryptoErrorText(caught, "Backup setup failed in this browser."));
  } finally {
    pending.value = false;
  }
}

async function handleRestore(): Promise<void> {
  clearStatus();
  if (!props.identity?.backup) {
    fail("No encrypted backup is available to restore.");
    return;
  }
  pendingText.value = "Restoring encryption identity...";
  pending.value = true;
  try {
    const backup = props.identity.backup;
    const restored: RestoredBrowserIdentity = await restoreIdentityFromBackup({
      authSub: props.viewerAuthSub,
      backup: {
        authSub: props.viewerAuthSub,
        identityFingerprint: backup.identityFingerprint,
        suite: MESSAGE_E2EE_SUITE,
        kdf: "PBKDF2-SHA-256",
        kdfIterations: backup.kdfIterations,
        salt: backup.salt,
        nonce: backup.nonce,
        ciphertext: backup.ciphertext,
        version: backup.version,
      },
      recoveryCode: restoreCode.value,
      expectedPublicIdentityJson: props.identity.publicIdentityJson,
      expectedFingerprint: props.identity.fingerprint,
    });
    await verifyPublicIdentityJson(restored.publicIdentityJson, props.identity.fingerprint);
    await saveLocalIdentity({ authSub: props.viewerAuthSub, identity: restored });
    restoreCode.value = "";
    localState.value = "present";
    succeed("Encryption identity restored on this device from backup.");
  } catch {
    fail(
      "Recovery code is incorrect or the backup is stale for this identity. No identity was restored.",
    );
  } finally {
    pending.value = false;
  }
}

async function handleRotateBackup(): Promise<void> {
  clearStatus();
  if (!props.identity?.backup) {
    fail("No encrypted backup exists yet.");
    return;
  }
  pendingText.value = "Updating encrypted backup...";
  pending.value = true;
  try {
    const local = await loadLocalIdentity(props.viewerAuthSub);
    if (!local) {
      fail("Restore your local encryption identity on this device before updating its backup.");
      return;
    }
    const code = generateRecoveryCode();
    const encrypted = await createEncryptedBackup({
      authSub: props.viewerAuthSub,
      recoveryCode: code,
      identity: local as GeneratedBrowserIdentity,
    });
    const result = await updateCryptoBackup({
      expectedBackupVersion: props.identity.backup.version,
      publicIdentityJson: local.publicIdentityJson,
      fingerprint: local.fingerprint,
      kdfIterations: encrypted.metadata.kdfIterations,
      salt: encrypted.metadata.salt,
      nonce: encrypted.metadata.nonce,
      ciphertext: encrypted.metadata.ciphertext,
    });
    if (!result.success || result.error) {
      fail(result.error ?? "Backup update failed.");
      return;
    }
    recoveryCode.value = code;
    succeed(
      "Encrypted backup replaced with a new recovery code. The old recovery code no longer restores this account. Store the new code now.",
    );
    emit("updated");
  } catch (caught) {
    fail(cryptoErrorText(caught, "Backup update failed in this browser."));
  } finally {
    pending.value = false;
  }
}

async function handleReset(): Promise<void> {
  clearStatus();
  if (!props.identity?.backup) {
    fail("Identity reset requires an existing encrypted backup to confirm the current state.");
    return;
  }
  if (confirmReset.value !== "RESET") {
    fail("Type RESET to confirm replacing your encryption identity.");
    return;
  }
  pendingText.value = "Resetting encryption identity...";
  pending.value = true;
  try {
    const generated = await createBrowserIdentity();
    const code = generateRecoveryCode();
    const encrypted = await createEncryptedBackup({
      authSub: props.viewerAuthSub,
      recoveryCode: code,
      identity: generated,
    });
    const result = await resetCryptoIdentity({
      confirmReset: "RESET",
      expectedFingerprint: props.identity.fingerprint,
      expectedBackupVersion: props.identity.backup.version,
      publicIdentityJson: generated.publicIdentityJson,
      fingerprint: generated.fingerprint,
      kdfIterations: encrypted.metadata.kdfIterations,
      salt: encrypted.metadata.salt,
      nonce: encrypted.metadata.nonce,
      ciphertext: encrypted.metadata.ciphertext,
    });
    if (!result.success || result.error) {
      fail(result.error ?? "Identity reset failed.");
      return;
    }
    await saveLocalIdentity({ authSub: props.viewerAuthSub, identity: generated });
    localState.value = "present";
    confirmReset.value = "";
    recoveryCode.value = code;
    succeed(
      "Encryption identity reset. Previous encrypted content is unreadable with this identity; start a new encrypted conversation. Store your new recovery code now.",
    );
    emit("updated");
  } catch (caught) {
    fail(cryptoErrorText(caught, "Identity reset failed in this browser."));
  } finally {
    pending.value = false;
  }
}

function downloadRecoveryCode(): void {
  if (!recoveryCode.value) return;
  const blob = new Blob(
    [
      "Message encryption recovery code\n",
      "Keep this code private. It decrypts your encryption identity backup and cannot be recovered by the server.\n\n",
      recoveryCode.value,
      "\n",
    ],
    { type: "text/plain" },
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "message-encryption-recovery-code.txt";
  anchor.click();
  URL.revokeObjectURL(url);
}

async function copyRecoveryCode(): Promise<void> {
  if (!recoveryCode.value) return;
  try {
    await navigator.clipboard.writeText(recoveryCode.value);
    copied.value = true;
  } catch {
    fail("Clipboard copy failed; download or write down the recovery code instead.");
  }
}

const stateText = computed(() => {
  if (!props.identity) return "No encryption identity is registered for this account.";
  if (!props.identity.backup) {
    return "An encryption identity is registered, but its encrypted backup is incomplete.";
  }
  if (!props.ready) {
    return "Encryption identity and backup exist, but readiness checks did not pass.";
  }
  return "Encryption identity and encrypted backup are registered.";
});
</script>

<template>
  <section class="message-section" aria-labelledby="e2ee-identity-heading">
    <h2 id="e2ee-identity-heading">End-to-end encryption identity</h2>
    <p class="message-help">
      End-to-end encrypted conversations use a long-lived identity stored only in this browser plus
      an encrypted backup protected by a recovery code. The server stores public keys and opaque
      ciphertext only; it never receives your private keys, recovery code, or group keys.
    </p>
    <p class="message-meta">
      <strong>Status:</strong> {{ stateText }}
      <span v-if="ready && identity?.backup" class="badge badge-verified">E2EE ready</span>
      <span v-if="localState === 'present'" class="badge badge-verified">This device ready</span>
      <span v-else-if="localState === 'absent'" class="badge badge-guest">Not on this device</span>
    </p>
    <p v-if="identity" class="message-meta-line">
      Identity fingerprint: <code>{{ identity.fingerprint.slice(0, 16) }}…</code>
    </p>
    <ActionMessage
      :state="state"
      :pending="pending"
      :pending-text="pendingText"
      :success-text="successText"
    />

    <div v-if="recoveryCode" class="message-detail-card" role="status">
      <h3>Recovery code — shown once</h3>
      <p class="message-error">
        Write this down or download it now. Anyone with this code and access to your account can
        restore your encryption identity. It is never stored on the server and cannot be shown
        again.
      </p>
      <pre class="message-data">{{ recoveryCode }}</pre>
      <div class="message-action-buttons">
        <button type="button" class="btn btn-outline" @click="copyRecoveryCode">
          {{ copied ? "Copied" : "Copy code" }}
        </button>
        <button type="button" class="btn btn-outline" @click="downloadRecoveryCode">
          Download recovery file
        </button>
        <button
          type="button"
          class="btn btn-outline"
          @click="
            () => {
              recoveryCode = null;
              copied = false;
            }
          "
        >
          I have stored it
        </button>
      </div>
    </div>

    <div v-if="!identity" class="message-detail-card">
      <h3>Set up encryption</h3>
      <p class="message-help">
        Generates a new browser-held identity, encrypts its backup with a recovery code, and
        registers only the public identity and opaque backup.
      </p>
      <button type="button" class="btn btn-primary" :disabled="pending" @click="handleSetup">
        {{ pending ? "Setting up..." : "Set up end-to-end encryption" }}
      </button>
    </div>

    <div v-if="identity && !identity.backup" class="message-detail-card">
      <h3>Finish backup setup</h3>
      <p class="message-help">
        Your registered identity is not overwritten. Finish creating its encrypted backup from the
        local identity on this device, or reset explicitly if it is unavailable.
      </p>
      <button
        type="button"
        class="btn btn-primary"
        :disabled="pending || localState !== 'present'"
        @click="handleFinishBackup"
      >
        {{ pending ? "Saving backup..." : "Create encrypted backup" }}
      </button>
    </div>

    <div v-if="identity?.backup && localState === 'absent'" class="message-detail-card">
      <h3>Restore encryption identity on this device</h3>
      <p class="message-help">
        Enter your recovery code to decrypt the backup locally. The code is used only in this
        browser and is never sent to the server.
      </p>
      <form class="message-form" @submit.prevent="handleRestore">
        <div class="form-field">
          <label for="recovery-code">Recovery code</label>
          <input
            id="recovery-code"
            v-model="restoreCode"
            name="recoveryCode"
            type="text"
            autocomplete="off"
            spellcheck="false"
            required
          />
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary" :disabled="pending">
            {{ pending ? "Verifying..." : "Restore on this device" }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="identity?.backup && localState === 'present'" class="message-detail-card">
      <h3>Update encrypted backup</h3>
      <p class="message-help">
        Re-encrypt the same identity with a fresh recovery code and replace the stored encrypted
        backup. The old recovery code stops working.
      </p>
      <button type="button" class="btn btn-outline" :disabled="pending" @click="handleRotateBackup">
        {{ pending ? "Updating..." : "Replace backup with new recovery code" }}
      </button>
    </div>

    <div v-if="identity?.backup" class="message-detail-card">
      <h3>Reset encryption identity</h3>
      <p class="message-error">
        Explicit reset replaces your identity and backup, deletes your key wraps for old
        conversations, and makes old end-to-end encrypted content unreadable by this identity. Other
        members keep access; start a new encrypted conversation after resetting.
      </p>
      <div class="form-field">
        <label for="confirm-reset">Type RESET to confirm</label>
        <input
          id="confirm-reset"
          v-model="confirmReset"
          name="confirmReset"
          type="text"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div class="form-actions">
        <button
          type="button"
          class="btn btn-outline"
          :disabled="pending || confirmReset !== 'RESET'"
          @click="handleReset"
        >
          {{ pending ? "Resetting..." : "Confirm identity reset" }}
        </button>
      </div>
    </div>
  </section>
</template>
