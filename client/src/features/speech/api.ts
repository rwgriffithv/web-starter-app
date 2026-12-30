import { ApiError, apiDelete, apiGet, apiPatch, apiPut } from "@/api/client";
import {
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isNullableString,
  isNumberRecord,
  isRecord,
  isString,
} from "@/lib/guards";
import type {
  ActiveInterruptProfile,
  AdminSpeechData,
  SpeechPhraseProfile,
  SpeechPhraseProfileInput,
  SpeechPhraseProfileOption,
  SpeechSettingDefinition,
  SpeechSettings,
  SpeechSiteData,
} from "./types";

const PROFILE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

export function isSpeechProfileId(value: unknown): value is string {
  return typeof value === "string" && PROFILE_ID_PATTERN.test(value);
}

function invalidResponse(): never {
  throw new ApiError(200, "invalid_response");
}

function parseSettingDefinition(value: unknown): SpeechSettingDefinition | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.key) ||
    value.key.length === 0 ||
    !isString(value.label) ||
    (value.type !== "int" && value.type !== "float") ||
    !isFiniteNumber(value.default) ||
    !isFiniteNumber(value.min) ||
    !isFiniteNumber(value.max) ||
    value.min > value.default ||
    value.default > value.max ||
    (value.unit !== undefined && (!isString(value.unit) || value.unit.length === 0))
  ) {
    return null;
  }
  if (value.type === "int") {
    if (
      !Number.isInteger(value.default) ||
      !Number.isInteger(value.min) ||
      !Number.isInteger(value.max)
    ) {
      return null;
    }
  }
  return {
    key: value.key,
    label: value.label,
    type: value.type,
    default: value.default,
    min: value.min,
    max: value.max,
    ...(value.unit === undefined ? {} : { unit: value.unit }),
  };
}

export function isSpeechSettings(value: unknown): value is SpeechSettings {
  if (!isRecord(value) || !Array.isArray(value.definitions)) return false;
  if (!isNumberRecord(value.settings)) return false;
  const definitions: SpeechSettingDefinition[] = [];
  const keys = new Set<string>();
  for (const item of value.definitions) {
    const definition = parseSettingDefinition(item);
    if (!definition || keys.has(definition.key)) return false;
    keys.add(definition.key);
    definitions.push(definition);
  }
  for (const definition of definitions) {
    const current = value.settings[definition.key];
    if (current === undefined) return false;
    if (definition.type === "int" && !Number.isInteger(current)) return false;
  }
  return true;
}

function parsePhraseProfile(value: unknown): SpeechPhraseProfile | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.id) ||
    value.id.length === 0 ||
    !isString(value.label) ||
    !isBoolean(value.enabled) ||
    !isArrayOf(value.phrases, isString)
  ) {
    return null;
  }
  return {
    id: value.id,
    label: value.label,
    enabled: value.enabled,
    phrases: [...value.phrases],
  };
}

function parsePhraseProfileList(value: unknown): SpeechPhraseProfile[] | null {
  const raw = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.profiles)
      ? value.profiles
      : null;
  if (!raw) return null;
  const items: SpeechPhraseProfile[] = [];
  const ids = new Set<string>();
  for (const entry of raw) {
    const profile = parsePhraseProfile(entry);
    if (!profile || ids.has(profile.id)) return null;
    ids.add(profile.id);
    items.push(profile);
  }
  return items;
}

function parseActiveProfile(value: unknown): ActiveInterruptProfile {
  if (value === undefined || value === null) return { raw: null, id: null };
  if (!isRecord(value)) invalidResponse();
  if (!isNullableString(value.raw) || !isNullableString(value.id)) invalidResponse();
  return { raw: value.raw, id: value.id };
}

function parseOption(value: unknown): SpeechPhraseProfileOption | null {
  if (!isRecord(value) || !isString(value.id) || !isString(value.label)) return null;
  return { id: value.id, label: value.label };
}

function parseSpeechSiteData(value: unknown): SpeechSiteData {
  if (
    !isRecord(value) ||
    !isBoolean(value.configured) ||
    !isBoolean(value.managementConfigured) ||
    !isRecord(value.activeProfile) ||
    !Array.isArray(value.phraseProfiles)
  ) {
    invalidResponse();
  }
  const activeProfile = parseActiveProfile(value.activeProfile);
  const phraseProfiles: SpeechPhraseProfileOption[] = [];
  for (const entry of value.phraseProfiles) {
    const option = parseOption(entry);
    if (!option) invalidResponse();
    phraseProfiles.push(option);
  }
  return {
    configured: value.configured,
    managementConfigured: value.managementConfigured,
    activeProfile,
    phraseProfiles,
  };
}

export async function fetchSpeechSiteData(signal?: AbortSignal): Promise<SpeechSiteData> {
  return parseSpeechSiteData(await apiGet<unknown>("/api/site/speech", signal));
}

function parseNullableSettings(value: unknown): SpeechSettings | null {
  if (value === null || value === undefined) return null;
  if (!isSpeechSettings(value)) invalidResponse();
  return {
    settings: { ...value.settings },
    definitions: value.definitions.map((definition) => ({ ...definition })),
  };
}

function parseAdminSpeech(value: unknown): AdminSpeechData {
  if (!isRecord(value)) invalidResponse();
  const managementConfigured =
    typeof value.managementConfigured === "boolean"
      ? value.managementConfigured
      : typeof value.configured === "boolean"
        ? value.configured
        : true;
  if (!managementConfigured) {
    return {
      managementConfigured: false,
      active: { raw: null, id: null },
      activeAvailable: true,
      settings: null,
      profiles: null,
    };
  }
  const activeRaw = value.active ?? value.activeProfile;
  const active = parseActiveProfile(activeRaw);
  const profilesRaw = value.profiles ?? value.phraseProfiles;
  const settings = parseNullableSettings(value.settings);
  let profiles: SpeechPhraseProfile[] | null = null;
  if (profilesRaw !== null && profilesRaw !== undefined) {
    profiles = parsePhraseProfileList(profilesRaw);
    if (profiles === null) invalidResponse();
  }
  return {
    managementConfigured: true,
    active,
    activeAvailable: value.activeAvailable !== false,
    settings,
    profiles,
  };
}

export async function fetchAdminSpeech(signal?: AbortSignal): Promise<AdminSpeechData> {
  return parseAdminSpeech(await apiGet<unknown>("/api/admin/speech", signal));
}

function apiStatus(error: unknown): number | null {
  return error instanceof ApiError ? error.status : null;
}

export type SpeechErrorAction = "settings" | "profile" | "delete" | "active";

export function mapSpeechError(error: unknown, action: SpeechErrorAction): string {
  const status = apiStatus(error);
  const isNetwork = error instanceof ApiError && (status === 0 || error.code === "network_error");
  if (action === "settings") {
    if (status === 400) return "The service rejected these values. Check the ranges.";
    if (status === 429 || (status !== null && status >= 500)) {
      return "The speech service is unavailable. Try again.";
    }
    if (status === 0 || isNetwork) return "The change may have been applied; refresh or retry.";
    return "The change could not be saved.";
  }
  if (action === "active") {
    if (status === 404) return "The selected profile no longer exists. Reload and choose another.";
    if (status === 400) return "The selected profile was rejected. Reload and choose another.";
    if (status === 401 || status === 403) {
      return "Speech management is unavailable. Check the server configuration.";
    }
    if (status === 429 || (status !== null && status >= 500)) {
      return "The speech service is unavailable. Try again.";
    }
    if (status === 0 || isNetwork) return "The profile could not be verified. Try again.";
    return "The active profile could not be saved.";
  }
  if (status === 400) return "The profile was rejected. Check the label, ID, and phrases.";
  if (status === 429 || (status !== null && status >= 500)) {
    return "The speech service is unavailable. Try again.";
  }
  if (status === 0 || isNetwork) return "The change may have been applied; refresh or retry.";
  return "The profile change could not be saved.";
}

export async function saveSpeechSettings(patch: Record<string, number>): Promise<void> {
  await apiPatch<unknown>("/api/admin/speech/settings", patch);
}

export async function setActiveSpeechProfile(profileId: string | null): Promise<void> {
  await apiPut<unknown>("/api/admin/speech/active-profile", {
    profile_id: profileId ?? "",
  });
}

export async function saveSpeechProfile(
  id: string,
  input: SpeechPhraseProfileInput,
): Promise<void> {
  await apiPut<unknown>(`/api/admin/speech/profiles/${encodeURIComponent(id)}`, input);
}

export async function deleteSpeechProfile(id: string): Promise<void> {
  try {
    await apiDelete<unknown>(`/api/admin/speech/profiles/${encodeURIComponent(id)}`);
  } catch (error) {
    // Already deleted is success for an idempotent admin action.
    if (error instanceof ApiError && error.status === 404) return;
    throw error;
  }
}
