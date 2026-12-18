"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import type { ActionState } from "@/components/admin/form";
import {
  deleteSpeechPhraseProfile,
  getSpeechPhraseProfile,
  isSpeechProfileId,
  putSpeechPhraseProfile,
  SpeechContractError,
  updateSpeechSettings,
} from "@/lib/speech-contract";
import { setActiveInterruptProfile } from "@/lib/speech-active-profile";

const PROFILE_LABEL_MAX = 64;
const PROFILE_DELETE_ID_MAX = 128;

function errorStatus(error: unknown): number {
  return error instanceof SpeechContractError ? error.status : 0;
}

function logActionFailure(operation: string, error: unknown): void {
  // Never log form values, phrase text, or the raw service body.
  console.warn(`[server] ${operation} failed: status=${errorStatus(error)}`);
}

function writeErrorMessage(error: unknown): string {
  if (error instanceof SpeechContractError) {
    if (error.status === 400) return "The service rejected these values. Check the ranges.";
    if (error.status === 429 || error.status >= 500) {
      return "The speech service is unavailable. Try again.";
    }
    if (error.status === 0) return "The change may have been applied; refresh or retry.";
  }
  return "The change could not be saved.";
}

function profileErrorMessage(error: unknown): string {
  if (error instanceof SpeechContractError) {
    if (error.status === 400) {
      return "The profile was rejected. Check the label, ID, and phrases.";
    }
    if (error.status === 429 || error.status >= 500) {
      return "The speech service is unavailable. Try again.";
    }
    if (error.status === 0) return "The change may have been applied; refresh or retry.";
  }
  return "The profile change could not be saved.";
}

function activeProfileErrorMessage(error: unknown): string {
  if (error instanceof SpeechContractError) {
    if (error.status === 404) {
      return "The selected profile no longer exists. Reload and choose another.";
    }
    if (error.status === 400) {
      return "The selected profile was rejected. Reload and choose another.";
    }
    if (error.status === 401 || error.status === 403) {
      return "Speech management is unavailable. Check the server configuration.";
    }
    if (error.status === 429 || error.status >= 500) {
      return "The speech service is unavailable. Try again.";
    }
    if (error.status === 0) return "The profile could not be verified. Try again.";
  }
  return "The active profile could not be saved.";
}

export async function saveSpeechSettings(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const patch: Record<string, number> = {};
  for (const [name, raw] of formData.entries()) {
    if (!name.startsWith("setting_") || typeof raw !== "string") continue;
    const key = name.slice("setting_".length);
    const value = Number(raw.trim());
    if (!key || raw.trim() === "" || !Number.isFinite(value)) {
      return { success: false, error: "Every setting needs a finite number." };
    }
    patch[key] = value;
  }
  if (Object.keys(patch).length === 0) {
    return { success: false, error: "No settings were submitted." };
  }
  try {
    await updateSpeechSettings(patch);
  } catch (error) {
    logActionFailure("speech settings save", error);
    return { success: false, error: writeErrorMessage(error) };
  }
  revalidatePath("/admin/speech");
  return { success: true };
}

export async function setActiveSpeechProfile(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const raw = formData.get("profile_id");
  if (raw === null || typeof raw !== "string") {
    return { success: false, error: "Choose a profile or None." };
  }
  const id = raw.trim();

  if (id === "") {
    try {
      setActiveInterruptProfile(null);
    } catch {
      console.warn("[server] speech active profile save failed");
      return { success: false, error: "The active profile could not be saved." };
    }
    revalidatePath("/admin/speech");
    revalidatePath("/features/speech");
    return { success: true };
  }

  if (!isSpeechProfileId(id)) {
    return { success: false, error: "The selected profile ID is invalid." };
  }

  let profile: Awaited<ReturnType<typeof getSpeechPhraseProfile>>;
  try {
    profile = await getSpeechPhraseProfile(id);
  } catch (error) {
    logActionFailure("speech active profile verification", error);
    return { success: false, error: activeProfileErrorMessage(error) };
  }
  if (!profile.enabled) {
    return {
      success: false,
      error: "The selected profile is disabled. Enable it before selecting it.",
    };
  }

  try {
    setActiveInterruptProfile(id);
  } catch {
    console.warn("[server] speech active profile save failed");
    return { success: false, error: "The active profile could not be saved." };
  }
  revalidatePath("/admin/speech");
  revalidatePath("/features/speech");
  return { success: true };
}

export async function saveOrDeleteSpeechProfile(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const intent = String(formData.get("intent") ?? "");
  const id = String(formData.get("id") ?? "").trim();

  if (intent === "delete") {
    if (!id) return { success: false, error: "Profile ID is required." };
    if (id.length > PROFILE_DELETE_ID_MAX) {
      return { success: false, error: "Profile ID is too long." };
    }
    try {
      await deleteSpeechPhraseProfile(id);
    } catch (error) {
      if (error instanceof SpeechContractError && error.status === 404) {
        // Already deleted is success for an idempotent admin action.
      } else {
        logActionFailure("speech profile delete", error);
        return { success: false, error: profileErrorMessage(error) };
      }
    }
    revalidatePath("/admin/speech");
    return { success: true };
  }

  if (intent !== "save") return { success: false, error: "Unknown profile action." };
  if (!isSpeechProfileId(id)) {
    return {
      success: false,
      error:
        "Profile ID must start with a lowercase letter and contain only lowercase letters, digits, hyphens, or underscores (32 max).",
    };
  }
  const label = String(formData.get("label") ?? "").trim();
  if (label.length === 0 || label.length > PROFILE_LABEL_MAX) {
    return { success: false, error: `Label must be 1-${PROFILE_LABEL_MAX} characters.` };
  }
  const phrases = formData
    .getAll("phrases")
    .filter((value): value is string => typeof value === "string")
    .map((phrase) => phrase.trim())
    .filter((phrase) => phrase.length > 0);
  const enabled = formData.get("enabled") === "on";
  if (enabled && phrases.length === 0) {
    return { success: false, error: "Enabled profiles need at least one phrase." };
  }
  try {
    await putSpeechPhraseProfile(id, { label, enabled, phrases });
  } catch (error) {
    logActionFailure("speech profile save", error);
    return { success: false, error: profileErrorMessage(error) };
  }
  revalidatePath("/admin/speech");
  return { success: true };
}
