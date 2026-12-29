import { ApiError, apiGet, apiPatch } from "@/api/client";
import { isBoolean, isRecord, isString } from "@/lib/guards";
import { isMediaManifest, MEDIA_ID_PATTERN, type MediaManifest } from "@/lib/media-manifest";

export interface SiteSpeechConfig {
  configured: boolean;
  managementConfigured: boolean;
}

export interface SiteConfig {
  siteName: string;
  description: string;
  speech: SiteSpeechConfig;
}

export interface SiteBackground {
  mediaId: string;
  manifest: MediaManifest;
  capability?: string;
}

export interface SiteSpeechData {
  configured: boolean;
  managementConfigured: boolean;
  activeProfile: { raw: string | null; id: string | null };
  phraseProfiles: Array<{ id: string; label: string }>;
}

function invalidResponse(): never {
  throw new ApiError(200, "invalid_response");
}

function isNullableString(value: unknown): value is string | null {
  return value === null || isString(value);
}

function parseSiteConfig(value: unknown): SiteConfig {
  if (!isRecord(value) || !isString(value.siteName) || !isString(value.description)) {
    invalidResponse();
  }
  const speech = value.speech;
  if (
    !isRecord(speech) ||
    !isBoolean(speech.configured) ||
    !isBoolean(speech.managementConfigured)
  ) {
    invalidResponse();
  }
  return {
    siteName: value.siteName,
    description: value.description,
    speech: {
      configured: speech.configured,
      managementConfigured: speech.managementConfigured,
    },
  };
}

function parseSiteBackground(value: unknown): SiteBackground | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !isString(value.mediaId) ||
    !MEDIA_ID_PATTERN.test(value.mediaId) ||
    !isMediaManifest(value.manifest) ||
    (value.capability !== undefined && !isString(value.capability))
  ) {
    invalidResponse();
  }
  return {
    mediaId: value.mediaId,
    manifest: value.manifest,
    ...(value.capability === undefined ? {} : { capability: value.capability }),
  };
}

function parsePhraseProfileOption(value: unknown): { id: string; label: string } | null {
  if (!isRecord(value) || !isString(value.id) || !isString(value.label)) return null;
  return { id: value.id, label: value.label };
}

function parseSiteSpeech(value: unknown): SiteSpeechData {
  if (
    !isRecord(value) ||
    !isBoolean(value.configured) ||
    !isBoolean(value.managementConfigured) ||
    !isRecord(value.activeProfile) ||
    !isNullableString(value.activeProfile.raw) ||
    !isNullableString(value.activeProfile.id) ||
    !Array.isArray(value.phraseProfiles)
  ) {
    invalidResponse();
  }
  const profiles = value.phraseProfiles.map(parsePhraseProfileOption);
  if (profiles.some((profile) => profile === null)) invalidResponse();
  return {
    configured: value.configured,
    managementConfigured: value.managementConfigured,
    activeProfile: { raw: value.activeProfile.raw, id: value.activeProfile.id },
    phraseProfiles: profiles.filter(
      (profile): profile is { id: string; label: string } => profile !== null,
    ),
  };
}

export async function fetchSiteConfig(signal?: AbortSignal): Promise<SiteConfig> {
  return parseSiteConfig(await apiGet<unknown>("/api/site/config", signal));
}

export async function fetchSiteBackgrounds(
  signal?: AbortSignal,
): Promise<{ home: SiteBackground | null }> {
  const payload = await apiGet<unknown>("/api/site/backgrounds", signal);
  if (!isRecord(payload) || !("home" in payload)) invalidResponse();
  return { home: parseSiteBackground(payload.home) };
}

export async function fetchSiteSpeech(signal?: AbortSignal): Promise<SiteSpeechData> {
  return parseSiteSpeech(await apiGet<unknown>("/api/site/speech", signal));
}

export async function updateSiteName(siteName: string): Promise<void> {
  await apiPatch<Record<string, never>>("/api/admin/settings", { siteName });
}
