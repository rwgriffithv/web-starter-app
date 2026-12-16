const CONTRACT_TIMEOUT_MS = 10_000;
const DEFAULT_RETRY_ATTEMPTS = 10;
const DEFAULT_RETRY_DELAY_MS = 1_000;

import {
  AuthServiceError,
  addCapabilityPurposeMinters,
  getCapabilityPurpose,
  upsertCapabilityPurpose,
  type UpsertCapabilityPurposeInput,
} from "./auth-client";
import { isArrayOf, isBoolean, isFiniteNumber, isRecord, isString, type JsonRecord } from "./guards";

/**
 * Purpose names and audience owned by the speech service. Import these instead
 * of repeating the strings; the speech contract endpoint remains the authority.
 */
export const SPEECH_CONTRACT_AUDIENCE = "speech";
export const SPEECH_PURPOSE_STT = "speech_stt";
export const SPEECH_PURPOSE_INTERRUPT = "speech_interrupt";
export const SPEECH_PURPOSE_PHRASES = "speech_phrases";
export const SPEECH_PURPOSE_TTS = "speech_tts";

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

export class SpeechContractError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, message: string, retryable = false) {
    super(message);
    this.name = "SpeechContractError";
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * The speech service URL is deployment wiring, not an app default: a custom
 * deployment that removes the service unsets it and the seed skips speech.
 */
function speechServiceUrl(): string | null {
  const url = process.env.SPEECH_SERVICE_URL?.trim();
  return url ? url : null;
}

function requireSpeechServiceUrl(): string {
  const url = speechServiceUrl();
  if (!url) {
    throw new SpeechContractError(0, "SPEECH_SERVICE_URL is not configured");
  }
  return url;
}

function speechToken(): string {
  const token = process.env.SPEECH_API_TOKEN;
  if (!token) {
    throw new SpeechContractError(0, "SPEECH_API_TOKEN is not configured");
  }
  return token;
}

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
  return (
    isRecord(value) &&
    value.deleted === true &&
    Object.keys(value).length === 1
  );
}

/** The speech-owned phrase-profile ID grammar. */
export function isSpeechProfileId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
}

interface SpeechRequestOptions {
  method?: "GET" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
}

async function speechRequest(
  path: string,
  label: string,
  timeoutMs: number,
  options: SpeechRequestOptions = {},
): Promise<unknown> {
  const token = speechToken();
  const url = requireSpeechServiceUrl();
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`${url}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new SpeechContractError(0, `${label} service unavailable`, true);
  }
  if (!response.ok) {
    // Keep only the status. The service body may contain validation detail or
    // identifiers that must not reach logs or Server Action messages.
    throw new SpeechContractError(
      response.status,
      `${label} request failed (${response.status})`,
      response.status === 429 || response.status >= 500,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new SpeechContractError(0, `invalid ${label} response`);
  }
}

/**
 * Fetch the speech-owned capability contract through the management API. A
 * missing token fails before any network call; transient network/5xx failures
 * are marked retryable.
 */
export async function getSpeechCapabilityContract(
  timeoutMs: number = CONTRACT_TIMEOUT_MS,
): Promise<SpeechCapabilityContract> {
  const payload = await speechRequest(
    "/speech/api/v1/capability-contract",
    "speech capability contract",
    timeoutMs,
  );
  if (isRecord(payload) && isFiniteNumber(payload.version) && payload.version !== SPEECH_CONTRACT_VERSION) {
    throw new SpeechContractError(
      0,
      `unsupported speech capability contract version ${payload.version}; this app supports version ${SPEECH_CONTRACT_VERSION}`,
    );
  }
  if (isRecord(payload) && isString(payload.audience) && payload.audience !== SPEECH_CONTRACT_AUDIENCE) {
    throw new SpeechContractError(
      0,
      `speech capability contract audience "${payload.audience}" is not "${SPEECH_CONTRACT_AUDIENCE}"`,
    );
  }
  if (!isSpeechCapabilityContract(payload)) {
    throw new SpeechContractError(0, "invalid speech capability contract response");
  }
  return payload;
}

function deepEqualJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((item, index) => deepEqualJson(item, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) => Object.hasOwn(right, key) && deepEqualJson(left[key], right[key]),
    );
  }
  return false;
}

/** Structural, object-key-order-insensitive equality for claim schemas. */
export function speechClaimSchemasEqual(left: unknown, right: unknown): boolean {
  return deepEqualJson(left, right);
}

function display(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Compare the speech-owned fields of a stored purpose with the contract. Extra
 * minters and operator-owned fields such as the description are ignored.
 */
export function speechPurposeDrift(
  expected: SpeechCapabilityPurpose,
  registered: RegisteredCapabilityPurpose,
): ContractDrift[] {
  const drift: ContractDrift[] = [];
  const check = (field: string, want: unknown, actual: unknown): void => {
    if (want !== actual) {
      drift.push({ field, expected: display(want), actual: display(actual) });
    }
  };
  check("audience", expected.audience, registered.audience);
  check("enabled", true, registered.enabled);
  check("defaultTtlSeconds", expected.defaultTtlSeconds, registered.defaultTtlSeconds);
  check("maxTtlSeconds", expected.maxTtlSeconds, registered.maxTtlSeconds);
  check("revocable", expected.revocable, registered.revocable);
  check("requireIntrospection", expected.requireIntrospection, registered.requireIntrospection);
  check("maxMintsPerMinute", expected.maxMintsPerMinute, registered.maxMintsPerMinute);

  let storedSchema: unknown;
  if (typeof registered.claimSchema === "string") {
    try {
      storedSchema = JSON.parse(registered.claimSchema);
    } catch {
      storedSchema = undefined;
    }
  } else {
    storedSchema = registered.claimSchema;
  }
  if (storedSchema === undefined || !speechClaimSchemasEqual(expected.claimSchema, storedSchema)) {
    drift.push({
      field: "claimSchema",
      expected: display(expected.claimSchema),
      actual: storedSchema === undefined ? String(registered.claimSchema) : display(storedSchema),
    });
  }
  return drift;
}

function driftMessage(purpose: string, drift: ContractDrift[]): string {
  const details = drift
    .map((item) => `${item.field} expected ${item.expected}, got ${item.actual}`)
    .join("; ");
  return `speech purpose "${purpose}" drifts from the speech contract: ${details}`;
}

function purposeInput(
  purpose: SpeechCapabilityPurpose,
  sessionMinters: string[],
  serviceMinters: string[],
): UpsertCapabilityPurposeInput {
  return {
    audience: purpose.audience,
    ...(purpose.description === undefined ? {} : { description: purpose.description }),
    defaultTtlSeconds: purpose.defaultTtlSeconds,
    maxTtlSeconds: purpose.maxTtlSeconds,
    claimSchema: purpose.claimSchema,
    revocable: purpose.revocable,
    requireIntrospection: purpose.requireIntrospection,
    maxMintsPerMinute: purpose.maxMintsPerMinute,
    enabled: true,
    serviceMinters,
    sessionMinters,
  };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryable(error: unknown): boolean {
  if (error instanceof SpeechContractError) return error.retryable;
  if (error instanceof AuthServiceError) {
    return error.status === 0 || error.status === 429 || error.status >= 500;
  }
  return false;
}

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RegisterSpeechCapabilityContractOptions {
  /** This app's auth client id, added as a minter. */
  appClientId: string;
  /** First-party apps use session minters; service clients use service minters. */
  appClientKind: "first_party" | "service";
  retry?: RetryOptions;
  logger?: Pick<Console, "log" | "warn">;
}

export interface SpeechContractRegistrationResult {
  /** True when SPEECH_SERVICE_URL is unset and there was nothing to register. */
  skipped: boolean;
  created: string[];
  existing: string[];
}

function skippedResult(): SpeechContractRegistrationResult {
  return { skipped: true, created: [], existing: [] };
}

/**
 * Read one phrase profile from the speech management API. A 404 becomes a
 * clear "does not exist" error; other transport failures stay retryable.
 */
export async function getSpeechPhraseProfile(
  id: string,
  timeoutMs: number = CONTRACT_TIMEOUT_MS,
): Promise<SpeechPhraseProfile> {
  const profileId = id.trim();
  if (!profileId) {
    throw new SpeechContractError(0, "the speech phrase profile id is required");
  }
  let payload: unknown;
  try {
    payload = await speechRequest(
      `/speech/api/v1/phrase-profiles/${encodeURIComponent(profileId)}`,
      "speech phrase profile",
      timeoutMs,
    );
  } catch (error) {
    if (error instanceof SpeechContractError && error.status === 404) {
      throw new SpeechContractError(404, `speech phrase profile "${profileId}" does not exist`);
    }
    throw error;
  }
  if (!isSpeechPhraseProfile(payload)) {
    throw new SpeechContractError(0, "invalid speech phrase profile response");
  }
  if (payload.id !== profileId) {
    throw new SpeechContractError(
      0,
      `speech phrase profile response id "${payload.id}" does not match "${profileId}"`,
    );
  }
  return payload;
}

/** Verify a requested phrase profile exists and is enabled. */
export async function verifySpeechPhraseProfile(
  id: string,
  timeoutMs: number = CONTRACT_TIMEOUT_MS,
): Promise<SpeechPhraseProfile> {
  const profile = await getSpeechPhraseProfile(id, timeoutMs);
  if (!profile.enabled) {
    throw new SpeechContractError(0, `speech phrase profile "${profile.id}" is disabled`);
  }
  return profile;
}

const MANAGEMENT_TIMEOUT_MS = 5_000;

/** Read the service-defined settings and their effective values. */
export async function getSpeechSettings(
  timeoutMs: number = MANAGEMENT_TIMEOUT_MS,
): Promise<SpeechSettings> {
  const payload = await speechRequest(
    "/speech/api/v1/settings",
    "speech settings",
    timeoutMs,
  );
  if (!isSpeechSettings(payload)) {
    throw new SpeechContractError(0, "invalid speech settings response");
  }
  return payload;
}

/** Apply a flat settings patch. The service validates the whole patch. */
export async function updateSpeechSettings(
  patch: Record<string, number>,
  timeoutMs: number = MANAGEMENT_TIMEOUT_MS,
): Promise<SpeechSettingsValues> {
  const payload = await speechRequest(
    "/speech/api/v1/settings",
    "speech settings",
    timeoutMs,
    { method: "PATCH", body: patch },
  );
  if (!isSpeechSettingsValues(payload)) {
    throw new SpeechContractError(0, "invalid speech settings response");
  }
  return payload;
}

/** List phrase profiles ordered by the service. */
export async function listSpeechPhraseProfiles(
  timeoutMs: number = MANAGEMENT_TIMEOUT_MS,
): Promise<SpeechPhraseProfile[]> {
  const payload = await speechRequest(
    "/speech/api/v1/phrase-profiles",
    "speech phrase profiles",
    timeoutMs,
  );
  if (!isSpeechPhraseProfileList(payload)) {
    throw new SpeechContractError(0, "invalid speech phrase profile list response");
  }
  return payload.profiles;
}

/** Create or replace one phrase profile. */
export async function putSpeechPhraseProfile(
  id: string,
  input: SpeechPhraseProfileInput,
  timeoutMs: number = MANAGEMENT_TIMEOUT_MS,
): Promise<SpeechPhraseProfile> {
  const profileId = id.trim();
  if (!isSpeechProfileId(profileId)) {
    throw new SpeechContractError(0, `invalid speech phrase profile id "${profileId}"`);
  }
  const payload = await speechRequest(
    `/speech/api/v1/phrase-profiles/${encodeURIComponent(profileId)}`,
    "speech phrase profile",
    timeoutMs,
    { method: "PUT", body: input },
  );
  if (!isSpeechPhraseProfile(payload)) {
    throw new SpeechContractError(0, "invalid speech phrase profile response");
  }
  if (payload.id !== profileId) {
    throw new SpeechContractError(
      0,
      `speech phrase profile response id "${payload.id}" does not match "${profileId}"`,
    );
  }
  return payload;
}

/** Delete one phrase profile. A 404 is surfaced to the caller for idempotency. */
export async function deleteSpeechPhraseProfile(
  id: string,
  timeoutMs: number = MANAGEMENT_TIMEOUT_MS,
): Promise<void> {
  const profileId = id.trim();
  if (!profileId) {
    throw new SpeechContractError(0, "the speech phrase profile id is required");
  }
  const payload = await speechRequest(
    `/speech/api/v1/phrase-profiles/${encodeURIComponent(profileId)}`,
    "speech phrase profile",
    timeoutMs,
    { method: "DELETE" },
  );
  if (!isSpeechDeleted(payload)) {
    throw new SpeechContractError(0, "invalid speech phrase profile delete response");
  }
}

/** True when the demo can request capabilities (service URL configured). */
export function isSpeechConfigured(): boolean {
  return speechServiceUrl() !== null;
}

/** True when the admin management calls have both a URL and a token. */
export function isSpeechManagementConfigured(): boolean {
  return speechServiceUrl() !== null && Boolean(process.env.SPEECH_API_TOKEN);
}

async function registerSpeechContractOnce(
  options: RegisterSpeechCapabilityContractOptions,
  logger: Pick<Console, "log" | "warn">,
): Promise<SpeechContractRegistrationResult> {
  const appClientId = options.appClientId.trim();
  if (!appClientId) {
    throw new SpeechContractError(0, "the app client id is required for speech contract registration");
  }

  const contract = await getSpeechCapabilityContract();
  const sessionAdditions = uniqueStrings(
    options.appClientKind === "first_party" ? [appClientId] : [],
  );
  const serviceAdditions = uniqueStrings(
    options.appClientKind === "service" ? [appClientId] : [],
  );

  const created: string[] = [];
  const existing: string[] = [];
  for (const purpose of contract.purposes) {
    const registered = await getCapabilityPurpose(purpose.name);
    if (registered === null) {
      await upsertCapabilityPurpose(
        purpose.name,
        purposeInput(purpose, sessionAdditions, serviceAdditions),
      );
      created.push(purpose.name);
      logger.log(`[speech-contract] Registered purpose "${purpose.name}".`);
      continue;
    }
    const drift = speechPurposeDrift(purpose, registered);
    if (drift.length > 0) {
      throw new SpeechContractError(0, driftMessage(purpose.name, drift));
    }
    await addCapabilityPurposeMinters(purpose.name, {
      sessionMinters: sessionAdditions,
      serviceMinters: serviceAdditions,
    });
    existing.push(purpose.name);
  }
  logger.log(
    `[speech-contract] Contract v${contract.version} is registered ` +
      `(created: ${created.length > 0 ? created.join(", ") : "none"}; ` +
      `compatible: ${existing.length > 0 ? existing.join(", ") : "none"}).`,
  );

  return { skipped: false, created, existing };
}

/**
 * Register speech's contract in auth. Speech owns the schema; this seed only
 * copies it, fails closed on speech-owned drift, and unions in this app's
 * minter so multiple apps can share the deployment.
 *
 * An unset SPEECH_SERVICE_URL means the deployment does not run speech; the
 * seed skips cleanly instead of failing.
 */
export async function registerSpeechCapabilityContract(
  options: RegisterSpeechCapabilityContractOptions,
): Promise<SpeechContractRegistrationResult> {
  const logger = options.logger ?? console;
  if (speechServiceUrl() === null) {
    return skippedResult();
  }
  const attempts = Math.max(1, options.retry?.attempts ?? DEFAULT_RETRY_ATTEMPTS);
  const delayMs = Math.max(0, options.retry?.delayMs ?? DEFAULT_RETRY_DELAY_MS);
  const sleepFn = options.retry?.sleep ?? sleep;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await registerSpeechContractOnce(options, logger);
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) break;
      logger.warn(
        `[speech-contract] Registration attempt ${attempt}/${attempts} failed; retrying: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      await sleepFn(delayMs);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new SpeechContractError(0, `speech contract registration failed: ${String(lastError)}`);
}
