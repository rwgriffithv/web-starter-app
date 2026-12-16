import { getSiteConfig, insertSiteConfigIfAbsent, setSiteConfig } from "./site-config";
import { isSpeechProfileId } from "./speech-contract";

/**
 * App-owned active interrupt profile. The speech service owns profile
 * definitions and grammar; this key stores only the app's selection.
 *
 * Stored values:
 * - absent: no explicit selection;
 * - empty string: explicit None;
 * - non-empty: the selected profile ID.
 */
export const SPEECH_ACTIVE_PROFILE_KEY = "speech_interrupt_profile";

export interface ActiveInterruptProfile {
  /** Trimmed stored value, retained so callers can distinguish no selection from invalid. */
  raw: string | null;
  /** The stored value only when it matches the speech profile-ID grammar. */
  id: string | null;
}

export interface SeedActiveInterruptOptions {
  /** Raw seed value from `.env.seed`; null/empty means no seed. */
  envValue: string | null;
  /** Verify the profile exists and is enabled through the speech management API. */
  verify: (id: string) => Promise<unknown>;
}

export type SeedActiveInterruptStatus = "seeded" | "existing" | "skipped";

export interface SeedActiveInterruptResult {
  status: SeedActiveInterruptStatus;
  /** The stored profile ID, or null when no selection exists. */
  profile: string | null;
}

function storedProfile(raw: string | undefined): ActiveInterruptProfile {
  const value = raw === undefined ? null : raw.trim() || null;
  return {
    raw: value,
    id: value !== null && isSpeechProfileId(value) ? value : null,
  };
}

/** Read the app-owned selection. This never reads the environment. */
export function getActiveInterruptProfile(): ActiveInterruptProfile {
  return storedProfile(getSiteConfig(SPEECH_ACTIVE_PROFILE_KEY));
}

function normalizeProfileId(id: string | null): string {
  const normalized = id?.trim() ?? "";
  if (normalized === "") return "";
  if (!isSpeechProfileId(normalized)) {
    throw new Error("invalid speech interrupt profile ID");
  }
  return normalized;
}

/** Store an explicit selection. Null/empty means explicit None. */
export function setActiveInterruptProfile(id: string | null): void {
  setSiteConfig(SPEECH_ACTIVE_PROFILE_KEY, normalizeProfileId(id));
}

/**
 * Seed the selection only when it is absent and the environment names a
 * profile. An existing selection, including the admin's explicit None, is
 * never rewritten and the environment is not read or verified.
 */
export async function seedActiveInterruptProfile(
  options: SeedActiveInterruptOptions,
): Promise<SeedActiveInterruptResult> {
  const stored = getSiteConfig(SPEECH_ACTIVE_PROFILE_KEY);
  if (stored !== undefined) {
    return { status: "existing", profile: storedProfile(stored).id };
  }

  const envValue = options.envValue?.trim() || null;
  if (envValue === null) return { status: "skipped", profile: null };
  if (!isSpeechProfileId(envValue)) {
    throw new Error("invalid SPEECH_INTERRUPT_PROFILE value");
  }

  await options.verify(envValue);
  if (insertSiteConfigIfAbsent(SPEECH_ACTIVE_PROFILE_KEY, envValue)) {
    return { status: "seeded", profile: envValue };
  }

  return { status: "existing", profile: storedProfile(getSiteConfig(SPEECH_ACTIVE_PROFILE_KEY)).id };
}
