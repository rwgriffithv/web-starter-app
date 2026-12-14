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
export const SPEECH_PURPOSE_KWS = "speech_kws";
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
const PROFILE_PURPOSES = new Set(["interrupt", "command", "wake"]);
const PROFILE_MATCHES = new Set(["standalone", "contains"]);
const PROFILE_CONFIRMS = new Set(["asr", "none"]);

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

/** One keyword profile as returned by the speech management API. */
export interface SpeechKeywordProfile {
  id: string;
  label: string;
  purpose: string;
  match: string;
  confirm: string;
  enabled: boolean;
  keywords: string[];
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

/** Runtime guard for a speech keyword-profile response. */
export function isSpeechKeywordProfile(value: unknown): value is SpeechKeywordProfile {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    value.id.length > 0 &&
    isString(value.label) &&
    isString(value.purpose) &&
    PROFILE_PURPOSES.has(value.purpose) &&
    isString(value.match) &&
    PROFILE_MATCHES.has(value.match) &&
    isString(value.confirm) &&
    PROFILE_CONFIRMS.has(value.confirm) &&
    isBoolean(value.enabled) &&
    isArrayOf(value.keywords, isString)
  );
}

async function speechGet(path: string, label: string, timeoutMs: number): Promise<unknown> {
  const token = speechToken();
  const url = requireSpeechServiceUrl();
  let response: Response;
  try {
    response = await fetch(`${url}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new SpeechContractError(0, "speech service unavailable", true);
  }
  if (!response.ok) {
    let body = "response body unreadable";
    try {
      body = await response.text();
    } catch {
      // Keep the status message; the body is diagnostic only.
    }
    throw new SpeechContractError(
      response.status,
      `${label} request failed (${response.status}): ${body}`,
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
  const payload = await speechGet(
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
  /** App-selected default keyword profile to verify when configured. */
  keywordProfile?: string | null;
  retry?: RetryOptions;
  logger?: Pick<Console, "log" | "warn">;
}

export interface SpeechContractRegistrationResult {
  /** True when SPEECH_SERVICE_URL is unset and there was nothing to register. */
  skipped: boolean;
  created: string[];
  existing: string[];
  /** The verified keyword profile, or null when none was configured. */
  keywordProfile: string | null;
}

function skippedResult(): SpeechContractRegistrationResult {
  return { skipped: true, created: [], existing: [], keywordProfile: null };
}

/**
 * Read one keyword profile from the speech management API. A 404 becomes a
 * clear "does not exist" error; other transport failures stay retryable.
 */
export async function getSpeechKeywordProfile(
  id: string,
  timeoutMs: number = CONTRACT_TIMEOUT_MS,
): Promise<SpeechKeywordProfile> {
  const profileId = id.trim();
  if (!profileId) {
    throw new SpeechContractError(0, "the speech keyword profile id is required");
  }
  let payload: unknown;
  try {
    payload = await speechGet(
      `/speech/api/v1/keyword-profiles/${encodeURIComponent(profileId)}`,
      "speech keyword profile",
      timeoutMs,
    );
  } catch (error) {
    if (error instanceof SpeechContractError && error.status === 404) {
      throw new SpeechContractError(404, `speech keyword profile "${profileId}" does not exist`);
    }
    throw error;
  }
  if (!isSpeechKeywordProfile(payload)) {
    throw new SpeechContractError(0, "invalid speech keyword profile response");
  }
  if (payload.id !== profileId) {
    throw new SpeechContractError(
      0,
      `speech keyword profile response id "${payload.id}" does not match "${profileId}"`,
    );
  }
  return payload;
}

/** Verify the configured default profile exists and is enabled. */
export async function verifySpeechKeywordProfile(
  id: string,
  timeoutMs: number = CONTRACT_TIMEOUT_MS,
): Promise<SpeechKeywordProfile> {
  const profile = await getSpeechKeywordProfile(id, timeoutMs);
  if (!profile.enabled) {
    throw new SpeechContractError(0, `speech keyword profile "${profile.id}" is disabled`);
  }
  return profile;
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

  const keywordProfile = options.keywordProfile?.trim() || null;
  if (keywordProfile) {
    await verifySpeechKeywordProfile(keywordProfile);
    logger.log(`[speech-contract] Keyword profile "${keywordProfile}" exists and is enabled.`);
  }
  return { skipped: false, created, existing, keywordProfile };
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
