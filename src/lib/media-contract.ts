const DEFAULT_MEDIA_SERVICE_URL = "http://media:8081";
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
 * Purpose names owned by the media service. Import these instead of repeating
 * the strings; the media contract endpoint remains the authority.
 */
export const MEDIA_PURPOSE_READ_ASSET = "media_read_asset";
export const MEDIA_PURPOSE_READ_REFERENCE = "media_read_reference";
export const MEDIA_PURPOSE_READ_NAMESPACE = "media_read_namespace";
export const MEDIA_PURPOSE_UPLOAD = "media_upload";

const MEDIA_CONTRACT_VERSION = 1;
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

export type MediaClaimProperty = JsonRecord & {
  type: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
};

export type MediaClaimSchema = JsonRecord & {
  required?: string[];
  properties: Record<string, MediaClaimProperty>;
};

export interface MediaCapabilityPurpose {
  name: string;
  description?: string;
  audience: string;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  claimSchema: MediaClaimSchema;
  revocable: boolean;
  requireIntrospection: boolean;
  maxMintsPerMinute: number;
}

export interface MediaCapabilityContract {
  version: number;
  audience: string;
  purposes: MediaCapabilityPurpose[];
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

export class MediaContractError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, message: string, retryable = false) {
    super(message);
    this.name = "MediaContractError";
    this.status = status;
    this.retryable = retryable;
  }
}

function serviceUrl(): string {
  return process.env.MEDIA_SERVICE_URL || DEFAULT_MEDIA_SERVICE_URL;
}

function mediaToken(): string {
  const token = process.env.MEDIA_API_TOKEN;
  if (!token) {
    throw new MediaContractError(0, "MEDIA_API_TOKEN is not configured");
  }
  return token;
}

function isMediaClaimProperty(value: unknown): value is MediaClaimProperty {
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

function isMediaClaimSchema(value: unknown): value is MediaClaimSchema {
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (key !== "required" && key !== "properties") return false;
  }
  if (value.required !== undefined && !isArrayOf(value.required, isString)) return false;
  return (
    isRecord(value.properties) &&
    Object.keys(value.properties).length > 0 &&
    Object.values(value.properties).every(isMediaClaimProperty)
  );
}

function isMediaCapabilityPurpose(value: unknown): value is MediaCapabilityPurpose {
  if (!isRecord(value)) return false;
  return (
    isString(value.name) &&
    (value.description === undefined || isString(value.description)) &&
    isString(value.audience) &&
    isFiniteNumber(value.defaultTtlSeconds) &&
    value.defaultTtlSeconds >= 1 &&
    isFiniteNumber(value.maxTtlSeconds) &&
    value.maxTtlSeconds >= value.defaultTtlSeconds &&
    isMediaClaimSchema(value.claimSchema) &&
    isBoolean(value.revocable) &&
    isBoolean(value.requireIntrospection) &&
    isFiniteNumber(value.maxMintsPerMinute) &&
    value.maxMintsPerMinute >= 1
  );
}

/** Runtime guard for the media-owned contract endpoint. */
export function isMediaCapabilityContract(value: unknown): value is MediaCapabilityContract {
  if (!isRecord(value)) return false;
  if (
    !isFiniteNumber(value.version) ||
    !isString(value.audience) ||
    value.audience.length === 0 ||
    !Array.isArray(value.purposes) ||
    value.purposes.length === 0 ||
    !value.purposes.every(isMediaCapabilityPurpose)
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

/**
 * Fetch the media-owned capability contract through the management API. A
 * missing token fails before any network call; transient network/5xx failures
 * are marked retryable.
 */
export async function getMediaCapabilityContract(
  timeoutMs: number = CONTRACT_TIMEOUT_MS,
): Promise<MediaCapabilityContract> {
  const token = mediaToken();
  let response: Response;
  try {
    response = await fetch(`${serviceUrl()}/media/api/v1/capability-contract`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new MediaContractError(0, "media service unavailable", true);
  }
  if (!response.ok) {
    let body = "response body unreadable";
    try {
      body = await response.text();
    } catch {
      // Keep the status message; the body is diagnostic only.
    }
    throw new MediaContractError(
      response.status,
      `media capability contract request failed (${response.status}): ${body}`,
      response.status === 429 || response.status >= 500,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new MediaContractError(0, "invalid media capability contract response");
  }
  if (isRecord(payload) && isFiniteNumber(payload.version) && payload.version !== MEDIA_CONTRACT_VERSION) {
    throw new MediaContractError(
      0,
      `unsupported media capability contract version ${payload.version}; this app supports version ${MEDIA_CONTRACT_VERSION}`,
    );
  }
  if (!isMediaCapabilityContract(payload)) {
    throw new MediaContractError(0, "invalid media capability contract response");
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
export function claimSchemasEqual(left: unknown, right: unknown): boolean {
  return deepEqualJson(left, right);
}

function display(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Compare the media-owned fields of a stored purpose with the contract. Extra
 * minters and operator-owned fields such as the description are ignored.
 */
export function mediaPurposeDrift(
  expected: MediaCapabilityPurpose,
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
  if (storedSchema === undefined || !claimSchemasEqual(expected.claimSchema, storedSchema)) {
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
  return `media purpose "${purpose}" drifts from the media contract: ${details}`;
}

function purposeInput(
  purpose: MediaCapabilityPurpose,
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
  if (error instanceof MediaContractError) return error.retryable;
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

export interface RegisterMediaCapabilityContractOptions {
  /** This app's auth client id, added as a minter. */
  appClientId: string;
  /** First-party apps use session minters; service clients use service minters. */
  appClientKind: "first_party" | "service";
  additionalSessionMinters?: string[];
  additionalServiceMinters?: string[];
  /** Present only in deployments where a purpose requires introspection. */
  verifierClientSecret?: string | null;
  /** Deployment-specific assertion; fails the seed before registration. */
  expectedAudience?: string;
  /** Purposes this consumer requires; fails the seed if media omits one. */
  requiredPurposes?: readonly string[];
  retry?: RetryOptions;
  logger?: Pick<Console, "log" | "warn">;
}

export interface MediaContractRegistrationResult {
  created: string[];
  existing: string[];
}

async function registerMediaContractOnce(
  options: RegisterMediaCapabilityContractOptions,
  logger: Pick<Console, "log" | "warn">,
): Promise<MediaContractRegistrationResult> {
  const appClientId = options.appClientId.trim();
  if (!appClientId) {
    throw new MediaContractError(0, "the app client id is required for media contract registration");
  }

  const contract = await getMediaCapabilityContract();
  const expectedAudience = options.expectedAudience?.trim();
  if (expectedAudience && contract.audience !== expectedAudience) {
    throw new MediaContractError(
      0,
      `media contract audience "${contract.audience}" does not match expected "${expectedAudience}"`,
    );
  }
  const missingPurposes = (options.requiredPurposes ?? []).filter(
    (name) => !contract.purposes.some((purpose) => purpose.name === name),
  );
  if (missingPurposes.length > 0) {
    throw new MediaContractError(
      0,
      `media contract is missing required purpose(s): ${missingPurposes.join(", ")}`,
    );
  }
  if (
    contract.purposes.some((purpose) => purpose.requireIntrospection) &&
    !(options.verifierClientSecret ?? "").trim()
  ) {
    throw new MediaContractError(
      0,
      "the media contract requires introspection but AUTH_VERIFIER_CLIENT_SECRET is not configured for the verifier and seed",
    );
  }

  const sessionAdditions = uniqueStrings([
    ...(options.additionalSessionMinters ?? []),
    ...(options.appClientKind === "first_party" ? [appClientId] : []),
  ]);
  const serviceAdditions = uniqueStrings([
    ...(options.additionalServiceMinters ?? []),
    ...(options.appClientKind === "service" ? [appClientId] : []),
  ]);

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
      logger.log(`[media-contract] Registered purpose "${purpose.name}".`);
      continue;
    }
    const drift = mediaPurposeDrift(purpose, registered);
    if (drift.length > 0) {
      throw new MediaContractError(0, driftMessage(purpose.name, drift));
    }
    await addCapabilityPurposeMinters(purpose.name, {
      sessionMinters: sessionAdditions,
      serviceMinters: serviceAdditions,
    });
    existing.push(purpose.name);
  }
  logger.log(
    `[media-contract] Contract v${contract.version} is registered ` +
      `(created: ${created.length > 0 ? created.join(", ") : "none"}; ` +
      `compatible: ${existing.length > 0 ? existing.join(", ") : "none"}).`,
  );
  return { created, existing };
}

/**
 * Register media's contract in auth. Media owns the schema; this seed only
 * copies it, fails closed on media-owned drift, and unions in this app's
 * minter so multiple apps can share the deployment.
 */
export async function registerMediaCapabilityContract(
  options: RegisterMediaCapabilityContractOptions,
): Promise<MediaContractRegistrationResult> {
  const logger = options.logger ?? console;
  const attempts = Math.max(1, options.retry?.attempts ?? DEFAULT_RETRY_ATTEMPTS);
  const delayMs = Math.max(0, options.retry?.delayMs ?? DEFAULT_RETRY_DELAY_MS);
  const sleepFn = options.retry?.sleep ?? sleep;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await registerMediaContractOnce(options, logger);
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) break;
      logger.warn(
        `[media-contract] Registration attempt ${attempt}/${attempts} failed; retrying: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      await sleepFn(delayMs);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new MediaContractError(0, `media contract registration failed: ${String(lastError)}`);
}
