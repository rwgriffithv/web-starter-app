import {
  mintCapability,
  type CapabilityResult,
  type MintCapabilityOptions,
} from "./auth-client";
import {
  MEDIA_PURPOSE_READ_ASSET,
  MEDIA_PURPOSE_READ_NAMESPACE,
  MEDIA_PURPOSE_READ_REFERENCE,
  MEDIA_PURPOSE_UPLOAD,
} from "./media-contract";
import type { MediaKind, MediaVisibility } from "./media-client";
import { MEDIA_ID_PATTERN } from "./media-manifest";
import type { JsonRecord } from "./guards";

const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PREFIX_PATTERN = /^[A-Za-z0-9._:-]{0,127}$/;
const FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MEDIA_VISIBILITIES: readonly MediaVisibility[] = ["public", "private"];
const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "audio", "document"];

export class MediaCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaCapabilityError";
  }
}

export type MediaReadScope =
  | { kind: "asset"; assetId: string; file?: string }
  | { kind: "reference"; namespace: string; key: string; file?: string }
  | { kind: "namespace"; namespace: string; prefix?: string; file?: string };

export interface MediaUploadScope {
  maxBytes: number;
  visibility: MediaVisibility;
  kind?: MediaKind;
}

export interface MediaCapabilityOptions {
  ttlSeconds?: number;
  timeoutMs?: number;
}

function capabilityOptions(options: MediaCapabilityOptions): MintCapabilityOptions {
  return options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs };
}

function validateAssetId(value: string): string {
  if (!MEDIA_ID_PATTERN.test(value)) {
    throw new MediaCapabilityError("invalid media asset id");
  }
  return value;
}

function validateNamespace(value: string): string {
  if (!NAMESPACE_PATTERN.test(value)) {
    throw new MediaCapabilityError("invalid media reference namespace");
  }
  return value;
}

function validateKey(value: string): string {
  if (!KEY_PATTERN.test(value)) {
    throw new MediaCapabilityError("invalid media reference key");
  }
  return value;
}

function validatePrefix(value: string): string {
  if (!PREFIX_PATTERN.test(value)) {
    throw new MediaCapabilityError("invalid media reference prefix");
  }
  return value;
}

function validateFile(value: string): string {
  if (!FILE_PATTERN.test(value)) {
    throw new MediaCapabilityError("invalid media file name");
  }
  return value;
}

/**
 * Request one scoped read capability. The app authorizes the viewer and picks
 * the scope; auth signs the capability and media enforces it.
 */
export async function mintMediaReadCapability(
  sessionToken: string,
  scope: MediaReadScope,
  options: MediaCapabilityOptions = {},
): Promise<CapabilityResult> {
  const claims: JsonRecord = {};
  let purpose: string;
  switch (scope.kind) {
    case "asset":
      purpose = MEDIA_PURPOSE_READ_ASSET;
      claims.asset_id = validateAssetId(scope.assetId);
      break;
    case "reference":
      purpose = MEDIA_PURPOSE_READ_REFERENCE;
      claims.namespace = validateNamespace(scope.namespace);
      claims.key = validateKey(scope.key);
      break;
    case "namespace":
      purpose = MEDIA_PURPOSE_READ_NAMESPACE;
      claims.namespace = validateNamespace(scope.namespace);
      if (scope.prefix !== undefined) claims.prefix = validatePrefix(scope.prefix);
      break;
  }
  if (scope.file !== undefined) claims.file = validateFile(scope.file);
  return mintCapability(
    sessionToken,
    purpose,
    claims,
    options.ttlSeconds,
    capabilityOptions(options),
  );
}

/**
 * Request one bounded upload capability. Visibility is mandatory so media can
 * compare the claim with the tus metadata; kind is optional.
 */
export async function mintMediaUploadCapability(
  sessionToken: string,
  scope: MediaUploadScope,
  options: MediaCapabilityOptions = {},
): Promise<CapabilityResult> {
  if (!Number.isInteger(scope.maxBytes) || scope.maxBytes < 1) {
    throw new MediaCapabilityError("maxBytes must be a positive integer");
  }
  if (!MEDIA_VISIBILITIES.includes(scope.visibility)) {
    throw new MediaCapabilityError("invalid media visibility");
  }
  const claims: JsonRecord = {
    max_bytes: scope.maxBytes,
    visibility: scope.visibility,
  };
  if (scope.kind !== undefined) {
    if (!MEDIA_KINDS.includes(scope.kind)) {
      throw new MediaCapabilityError("invalid media kind");
    }
    claims.kind = scope.kind;
  }
  return mintCapability(
    sessionToken,
    MEDIA_PURPOSE_UPLOAD,
    claims,
    options.ttlSeconds,
    capabilityOptions(options),
  );
}

/** Build a private read URL whose capability stays in this operation only. */
export function privateMediaUrl(mediaId: string, file: string, capability: string): string {
  validateAssetId(mediaId);
  validateFile(file);
  if (capability.length === 0) {
    throw new MediaCapabilityError("missing media capability");
  }
  return `/media/private/${mediaId}/${file}?cap=${encodeURIComponent(capability)}`;
}
