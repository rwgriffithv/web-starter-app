import {
  checkHealth,
  configuredClientId,
} from "../src/lib/auth-client";
import { ensureFirstPartyClient, ensureInitialAdminWithRetry } from "../src/lib/initial-admin";
import {
  MEDIA_PURPOSE_READ_ASSET,
  MEDIA_PURPOSE_READ_NAMESPACE,
  MEDIA_PURPOSE_READ_REFERENCE,
  MEDIA_PURPOSE_UPLOAD,
  registerMediaCapabilityContract,
} from "../src/lib/media-contract";
import {
  MESSAGE_PURPOSE_BOX,
  MESSAGE_PURPOSE_GROUP_MANAGE,
  MESSAGE_PURPOSE_MODERATION,
  MESSAGE_PURPOSE_NOTIFICATIONS,
  MESSAGE_PURPOSE_SEND,
  registerMessageCapabilityContract,
} from "../src/lib/message-contract";
import {
  registerSpeechCapabilityContract,
  verifySpeechPhraseProfile,
} from "../src/lib/speech-contract";
import { seedActiveInterruptProfile } from "../src/lib/speech-active-profile";

const HEALTH_ATTEMPTS = 30;
const HEALTH_DELAY_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function envList(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/**
 * Compose already gates the seed on auth health. Re-check anyway so a manual
 * `npm run seed` or a stale health state fails with a clear timeout instead of
 * retrying account calls against a service that is still starting.
 */
async function waitForAuth(): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1) {
    try {
      await checkHealth();
      return;
    } catch (error) {
      lastError = error;
      if (attempt < HEALTH_ATTEMPTS) {
        await sleep(HEALTH_DELAY_MS);
      }
    }
  }
  throw new Error(
    `auth health check failed after ${HEALTH_ATTEMPTS} attempts: ` +
      `${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

/**
 * One-shot account and capability-contract initialization. Runs from the app
 * image after the backend services are healthy and before the new app release
 * starts (see web-deploy-env/scripts/deploy.sh).
 *
 * Client registration, account reconciliation, and contract registration are
 * separate steps. A deployment without ADMIN_PASSWORD still registers the
 * client and the media/speech/message contracts; only first-admin creation is
 * skipped.
 */
async function main(): Promise<void> {
  await waitForAuth();
  await ensureFirstPartyClient();
  const result = await ensureInitialAdminWithRetry();
  console.log(`[seed] ${result.status}: ${result.username}`);

  const registration = await registerMediaCapabilityContract({
    appClientId: configuredClientId(),
    appClientKind: "first_party",
    additionalSessionMinters: envList("MEDIA_CAPABILITY_SESSION_MINTERS"),
    additionalServiceMinters: envList("MEDIA_CAPABILITY_SERVICE_MINTERS"),
    verifierClientSecret: process.env.AUTH_VERIFIER_CLIENT_SECRET ?? null,
    expectedAudience: "media",
    requiredPurposes: [
      MEDIA_PURPOSE_READ_ASSET,
      MEDIA_PURPOSE_READ_REFERENCE,
      MEDIA_PURPOSE_READ_NAMESPACE,
      MEDIA_PURPOSE_UPLOAD,
    ],
  });
  console.log(
    `[seed] media capability contract: ${registration.created.length} created, ` +
      `${registration.existing.length} already compatible`,
  );

  const speech = await registerSpeechCapabilityContract({
    appClientId: configuredClientId(),
    appClientKind: "first_party",
  });
  if (speech.skipped) {
    console.log("[seed] speech capability contract: skipped (SPEECH_SERVICE_URL is not set)");
    console.log("[seed] active interrupt profile: skipped (speech is not configured)");
  } else {
    console.log(
      `[seed] speech capability contract: ${speech.created.length} created, ` +
        `${speech.existing.length} already compatible`,
    );
    const active = await seedActiveInterruptProfile({
      envValue: process.env.SPEECH_INTERRUPT_PROFILE ?? null,
      verify: verifySpeechPhraseProfile,
    });
    console.log(
      `[seed] active interrupt profile: ${active.status}` +
        (active.profile ? ` "${active.profile}"` : ""),
    );
  }

  const message = await registerMessageCapabilityContract({
    appClientId: configuredClientId(),
    appClientKind: "first_party",
    requiredPurposes: [
      MESSAGE_PURPOSE_BOX,
      MESSAGE_PURPOSE_SEND,
      MESSAGE_PURPOSE_NOTIFICATIONS,
      MESSAGE_PURPOSE_GROUP_MANAGE,
      MESSAGE_PURPOSE_MODERATION,
    ],
  });
  if (message.skipped) {
    console.log("[seed] message capability contract: skipped (MESSAGE_SERVICE_URL is not set)");
  } else {
    console.log(
      `[seed] message capability contract: ${message.created.length} created, ` +
        `${message.existing.length} already compatible`,
    );
  }

  if (result.status === "unavailable") {
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(
    `[seed] failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
