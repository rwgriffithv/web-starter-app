import {
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isRecord,
  isString,
  type JsonRecord,
} from "./guards";

export const SPEECH_CONTRACT_AUDIENCE = "speech";
export const SPEECH_PURPOSE_STT = "speech_stt";
export const SPEECH_PURPOSE_INTERRUPT = "speech_interrupt";
export const SPEECH_PURPOSE_PHRASES = "speech_phrases";
export const SPEECH_PURPOSE_TTS = "speech_tts";

export type SpeechClaimProperty = JsonRecord & {
  type: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
};

export type SpeechClaimSchema = JsonRecord & {
  required?: string[];
  properties: Record<string, SpeechClaimProperty>;
};

export interface SpeechCapabilityPurpose {
  name: string;
  description?: string;
  audience: string;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  claimSchema: SpeechClaimSchema;
  revocable: boolean;
  requireIntrospection: boolean;
  maxMintsPerMinute: number;
}

export interface SpeechCapabilityContract {
  version: number;
  audience: string;
  purposes: SpeechCapabilityPurpose[];
}

/** The fields the deployment seed may validate against a stored purpose. */
export interface RegisteredCapabilityPurpose {
  audience: string;
  enabled: boolean;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  /** Parsed at the auth-client boundary; raw strings are accepted for tests. */
  claimSchema: string | JsonRecord;
  revocable: boolean;
  requireIntrospection: boolean;
  maxMintsPerMinute: number;
}

export interface ContractDrift {
  field: string;
  expected: string;
  actual: string;
}

/** One phrase profile as returned by the speech management API. */
export interface SpeechPhraseProfile {
  id: string;
  label: string;
  enabled: boolean;
  phrases: string[];
}

/** One service-defined speech setting. `unit` is omitted for unitless values. */
export interface SpeechSettingDefinition {
  key: string;
  label: string;
  type: "int" | "float";
  default: number;
  min: number;
  max: number;
  unit?: string;
}

/** Effective settings plus the service-owned definitions. */
export interface SpeechSettings {
  settings: Record<string, number>;
  definitions: SpeechSettingDefinition[];
}

/** A settings write response; the service returns the updated effective values. */
export interface SpeechSettingsValues {
  settings: Record<string, number>;
}

/** The phrase-profile list envelope. */
export interface SpeechPhraseProfileList {
  profiles: SpeechPhraseProfile[];
}

/** The delete response; anything else is treated as a service error. */
export interface SpeechDeleted {
  deleted: true;
}

/** A profile write body. The ID comes from the path, not the body. */
export interface SpeechPhraseProfileInput {
  label: string;
  enabled: boolean;
  phrases: string[];
}

const SPEECH_CONTRACT_VERSION = 1;
const CLAIM_PROPERTY_KEYS = new Set([
  "type",
  "enum",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "pattern",
  "format",
]);

function isSpeechClaimProperty(value: unknown): value is SpeechClaimProperty {
  if (!isRecord(value) || !isString(value.type)) return false;
  for (const key of Object.keys(value)) {
    if (!CLAIM_PROPERTY_KEYS.has(key)) return false;
  }
  if (value.enum !== undefined && !Array.isArray(value.enum)) return false;
  if (value.minimum !== undefined && !isFiniteNumber(value.minimum)) return false;
  if (value.maximum !== undefined && !isFiniteNumber(value.maximum)) return false;
  if (value.minLength !== undefined && !isFiniteNumber(value.minLength)) return false;
  if (value.maxLength !== undefined && !isFiniteNumber(value.maxLength)) return false;
  if (value.pattern !== undefined && !isString(value.pattern)) return false;
  if (value.format !== undefined && !isString(value.format)) return false;
  return true;
}

function isSpeechClaimSchema(value: unknown): value is SpeechClaimSchema {
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (key !== "required" && key !== "properties") return false;
  }
  if (value.required !== undefined && !isArrayOf(value.required, isString)) return false;
  return (
    isRecord(value.properties) &&
    Object.keys(value.properties).length > 0 &&
    Object.values(value.properties).every(isSpeechClaimProperty)
  );
}

function isSpeechCapabilityPurpose(value: unknown): value is SpeechCapabilityPurpose {
  if (!isRecord(value)) return false;
  return (
    isString(value.name) &&
    value.name.length > 0 &&
    (value.description === undefined || isString(value.description)) &&
    value.audience === SPEECH_CONTRACT_AUDIENCE &&
    isFiniteNumber(value.defaultTtlSeconds) &&
    value.defaultTtlSeconds >= 1 &&
    isFiniteNumber(value.maxTtlSeconds) &&
    value.maxTtlSeconds >= value.defaultTtlSeconds &&
    isSpeechClaimSchema(value.claimSchema) &&
    isBoolean(value.revocable) &&
    isBoolean(value.requireIntrospection) &&
    isFiniteNumber(value.maxMintsPerMinute) &&
    value.maxMintsPerMinute >= 1
  );
}

/** Runtime guard for the speech-owned contract endpoint. */
export function isSpeechCapabilityContract(value: unknown): value is SpeechCapabilityContract {
  if (!isRecord(value)) return false;
  if (
    !isFiniteNumber(value.version) ||
    value.version !== SPEECH_CONTRACT_VERSION ||
    value.audience !== SPEECH_CONTRACT_AUDIENCE ||
    !Array.isArray(value.purposes) ||
    value.purposes.length === 0 ||
    !value.purposes.every(isSpeechCapabilityPurpose)
  ) {
    return false;
  }
  const names = new Set<string>();
  for (const purpose of value.purposes) {
    if (names.has(purpose.name)) return false;
    names.add(purpose.name);
  }
  return true;
}

/** Runtime guard for a speech phrase-profile response. */
export function isSpeechPhraseProfile(value: unknown): value is SpeechPhraseProfile {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    value.id.length > 0 &&
    isString(value.label) &&
    isBoolean(value.enabled) &&
    isArrayOf(value.phrases, isString)
  );
}

/** Runtime guard for one service-defined setting. */
export function isSpeechSettingDefinition(value: unknown): value is SpeechSettingDefinition {
  if (!isRecord(value)) return false;
  if (
    !isString(value.key) ||
    value.key.length === 0 ||
    !isString(value.label) ||
    (value.type !== "int" && value.type !== "float") ||
    !isFiniteNumber(value.default) ||
    !isFiniteNumber(value.min) ||
    !isFiniteNumber(value.max) ||
    value.min > value.default ||
    value.default > value.max
  ) {
    return false;
  }
  if (value.unit !== undefined && (!isString(value.unit) || value.unit.length === 0)) {
    return false;
  }
  if (value.type === "int") {
    return (
      Number.isInteger(value.default) && Number.isInteger(value.min) && Number.isInteger(value.max)
    );
  }
  return true;
}

function numericSettings(value: unknown): Record<string, number> | null {
  if (!isRecord(value)) return null;
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!isFiniteNumber(item)) return null;
    result[key] = item;
  }
  return result;
}

/** Runtime guard for the settings read: definitions plus every effective value. */
export function isSpeechSettings(value: unknown): value is SpeechSettings {
  if (!isRecord(value) || !Array.isArray(value.definitions)) return false;
  const definitions = value.definitions;
  if (!definitions.every(isSpeechSettingDefinition)) return false;
  const keys = new Set<string>();
  for (const definition of definitions) {
    if (keys.has(definition.key)) return false;
    keys.add(definition.key);
  }
  const settings = numericSettings(value.settings);
  if (settings === null) return false;
  for (const definition of definitions) {
    const item = settings[definition.key];
    if (item === undefined) return false;
    if (definition.type === "int" && !Number.isInteger(item)) return false;
  }
  return true;
}

/** Runtime guard for a settings write response. */
export function isSpeechSettingsValues(value: unknown): value is SpeechSettingsValues {
  return isRecord(value) && numericSettings(value.settings) !== null;
}

/** Runtime guard for the phrase-profile list. */
export function isSpeechPhraseProfileList(value: unknown): value is SpeechPhraseProfileList {
  if (!isRecord(value) || !Array.isArray(value.profiles)) return false;
  if (!value.profiles.every(isSpeechPhraseProfile)) return false;
  const ids = new Set<string>();
  for (const profile of value.profiles) {
    if (ids.has(profile.id)) return false;
    ids.add(profile.id);
  }
  return true;
}

/** Runtime guard for the exact delete response. */
export function isSpeechDeleted(value: unknown): value is SpeechDeleted {
  return isRecord(value) && value.deleted === true && Object.keys(value).length === 1;
}

/** The speech-owned phrase-profile ID grammar. */
export function isSpeechProfileId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
}
