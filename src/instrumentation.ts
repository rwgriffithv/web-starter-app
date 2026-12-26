/**
 * Development-only startup fallback. Production uses the one-shot seed job
 * (`dist/scripts/seed.js`) so the long-running app never receives the admin
 * password and a seed failure stops the deploy. Local `npm run dev` keeps the
 * best-effort path so the dev server works without running a separate job.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV === "production") return;
  const { ensureFirstPartyClient, ensureInitialAdminWithRetry } = await import("./lib/initial-admin");
  await ensureInitialAdminWithRetry();

  // Account seeding stays independent: a media outage or contract drift logs a
  // warning instead of blocking the dev server. Private capability reads fail
  // closed until the shared deployment seed registers the contract and minter.
  try {
    const { configuredClientId } = await import("./lib/auth-client");
    const { registerMediaCapabilityContract } = await import("./lib/media-contract");
    await ensureFirstPartyClient();
    await registerMediaCapabilityContract({
      appClientId: configuredClientId(),
      appClientKind: "first_party",
      additionalSessionMinters: (process.env.MEDIA_CAPABILITY_SESSION_MINTERS ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
      additionalServiceMinters: (process.env.MEDIA_CAPABILITY_SERVICE_MINTERS ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
      verifierClientSecret: process.env.AUTH_VERIFIER_CLIENT_SECRET ?? null,
      retry: { attempts: 10, delayMs: 1000 },
    });
  } catch (error) {
    console.warn(
      "[instrumentation] media capability registration failed; private media reads " +
        `will fail closed until the seed succeeds: ${
          error instanceof Error ? error.message : String(error)
        }`,
    );
  }

  // Message registration stays independent of media: either contract can fail
  // alone without skipping the other or blocking the dev server.
  try {
    const { configuredClientId } = await import("./lib/auth-client");
    const {
      MESSAGE_PURPOSE_BOX,
      MESSAGE_PURPOSE_GROUP_MANAGE,
      MESSAGE_PURPOSE_MODERATION,
      MESSAGE_PURPOSE_NOTIFICATIONS,
      MESSAGE_PURPOSE_SEND,
      registerMessageCapabilityContract,
    } = await import("./lib/message-contract");
    await ensureFirstPartyClient();
    await registerMessageCapabilityContract({
      appClientId: configuredClientId(),
      appClientKind: "first_party",
      requiredPurposes: [
        MESSAGE_PURPOSE_BOX,
        MESSAGE_PURPOSE_SEND,
        MESSAGE_PURPOSE_NOTIFICATIONS,
        MESSAGE_PURPOSE_GROUP_MANAGE,
        MESSAGE_PURPOSE_MODERATION,
      ],
      retry: { attempts: 10, delayMs: 1000 },
    });
  } catch (error) {
    console.warn(
      "[instrumentation] message capability registration failed; message pages " +
        `will fail closed until the seed succeeds: ${
          error instanceof Error ? error.message : String(error)
        }`,
    );
  }
}
