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
 * Purpose names and audience owned by the message service. Import these
 * instead of repeating the strings; the message contract endpoint remains the
 * authority.
 */
export const MESSAGE_CONTRACT_AUDIENCE = "message";
export const MESSAGE_CONTRACT_VERSION = 3;
export const MESSAGE_PURPOSE_BOX = "message_box";
export const MESSAGE_PURPOSE_SEND = "message_send";
export const MESSAGE_PURPOSE_NOTIFICATIONS = "message_notifications";
export const MESSAGE_PURPOSE_GROUP_MANAGE = "message_group_manage";
export const MESSAGE_PURPOSE_MODERATION = "message_moderation";

/** Absolute bounds shared with the message contract claim schemas. */
export const MESSAGE_MAX_RECIPIENTS = 1_000_000;
export const MESSAGE_MAX_GROUP_MEMBERS = 1_000_000;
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

export type MessageClaimProperty = JsonRecord & {
  type: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
};

export type MessageClaimSchema = JsonRecord & {
  required?: string[];
  properties: Record<string, MessageClaimProperty>;
};

export interface MessageCapabilityPurpose {
  name: string;
  description?: string;
  audience: string;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  claimSchema: MessageClaimSchema;
  revocable: boolean;
  requireIntrospection: boolean;
  maxMintsPerMinute: number;
}

export interface MessageCapabilityContract {
  version: number;
  audience: string;
  purposes: MessageCapabilityPurpose[];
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

export class MessageContractError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, message: string, retryable = false) {
    super(message);
    this.name = "MessageContractError";
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * The message service URL is deployment wiring, not an app default: Compose
 * sets it in production, and a local run without the service unsets it so the
 * seed skips message contract registration.
 */
function messageServiceUrl(): string | null {
  const url = process.env.MESSAGE_SERVICE_URL?.trim();
  return url ? url : null;
}

function requireMessageServiceUrl(): string {
  const url = messageServiceUrl();
  if (!url) {
    throw new MessageContractError(0, "MESSAGE_SERVICE_URL is not configured");
  }
  return url;
}

function messageToken(): string {
  const token = process.env.MESSAGE_API_TOKEN;
  if (!token) {
    throw new MessageContractError(0, "MESSAGE_API_TOKEN is not configured");
  }
  return token;
}

function isMessageClaimProperty(value: unknown): value is MessageClaimProperty {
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

function isMessageClaimSchema(value: unknown): value is MessageClaimSchema {
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (key !== "required" && key !== "properties") return false;
  }
  if (value.required !== undefined && !isArrayOf(value.required, isString)) return false;
  return (
    isRecord(value.properties) &&
    Object.keys(value.properties).length > 0 &&
    Object.values(value.properties).every(isMessageClaimProperty)
  );
}

function isMessageCapabilityPurpose(value: unknown): value is MessageCapabilityPurpose {
  if (!isRecord(value)) return false;
  return (
    isString(value.name) &&
    value.name.length > 0 &&
    (value.description === undefined || isString(value.description)) &&
    value.audience === MESSAGE_CONTRACT_AUDIENCE &&
    isFiniteNumber(value.defaultTtlSeconds) &&
    value.defaultTtlSeconds >= 1 &&
    isFiniteNumber(value.maxTtlSeconds) &&
    value.maxTtlSeconds >= value.defaultTtlSeconds &&
    isMessageClaimSchema(value.claimSchema) &&
    isBoolean(value.revocable) &&
    isBoolean(value.requireIntrospection) &&
    isFiniteNumber(value.maxMintsPerMinute) &&
    value.maxMintsPerMinute >= 1
  );
}

/** Runtime guard for the message-owned contract endpoint. */
export function isMessageCapabilityContract(value: unknown): value is MessageCapabilityContract {
  if (!isRecord(value)) return false;
  if (
    !isFiniteNumber(value.version) ||
    value.version !== MESSAGE_CONTRACT_VERSION ||
    value.audience !== MESSAGE_CONTRACT_AUDIENCE ||
    !Array.isArray(value.purposes) ||
    value.purposes.length === 0 ||
    !value.purposes.every(isMessageCapabilityPurpose)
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
 * Fetch the message-owned capability contract through the management API. A
 * missing token fails before any network call; transient network/5xx failures
 * are marked retryable.
 */
export async function getMessageCapabilityContract(
  timeoutMs: number = CONTRACT_TIMEOUT_MS,
): Promise<MessageCapabilityContract> {
  const token = messageToken();
  const url = requireMessageServiceUrl();
  let response: Response;
  try {
    response = await fetch(`${url}/message/api/v1/capability-contract`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new MessageContractError(0, "message service unavailable", true);
  }
  if (!response.ok) {
    throw new MessageContractError(
      response.status,
      `message capability contract request failed (${response.status})`,
      response.status === 429 || response.status >= 500,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new MessageContractError(0, "invalid message capability contract response");
  }
  if (isRecord(payload) && isFiniteNumber(payload.version) && payload.version !== MESSAGE_CONTRACT_VERSION) {
    throw new MessageContractError(
      0,
      `unsupported message capability contract version ${payload.version}; this app supports version ${MESSAGE_CONTRACT_VERSION}`,
    );
  }
  if (isRecord(payload) && isString(payload.audience) && payload.audience !== MESSAGE_CONTRACT_AUDIENCE) {
    throw new MessageContractError(
      0,
      `message capability contract audience "${payload.audience}" is not "${MESSAGE_CONTRACT_AUDIENCE}"`,
    );
  }
  if (!isMessageCapabilityContract(payload)) {
    throw new MessageContractError(0, "invalid message capability contract response");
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
export function messageClaimSchemasEqual(left: unknown, right: unknown): boolean {
  return deepEqualJson(left, right);
}

function display(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Compare the message-owned fields of a stored purpose with the contract. Extra
 * minters and operator-owned fields such as the description are ignored.
 */
export function messagePurposeDrift(
  expected: MessageCapabilityPurpose,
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
  if (storedSchema === undefined || !messageClaimSchemasEqual(expected.claimSchema, storedSchema)) {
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
  return `message purpose "${purpose}" drifts from the message contract: ${details}`;
}

function purposeInput(
  purpose: MessageCapabilityPurpose,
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
  if (error instanceof MessageContractError) return error.retryable;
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

export interface RegisterMessageCapabilityContractOptions {
  /** This app's auth client id, added as a minter. */
  appClientId: string;
  /** First-party apps use session minters; service clients use service minters. */
  appClientKind: "first_party" | "service";
  /** Purposes the seed requires before it writes anything. */
  requiredPurposes?: readonly string[];
  retry?: RetryOptions;
  logger?: Pick<Console, "log" | "warn">;
}

export interface MessageContractRegistrationResult {
  /** True when MESSAGE_SERVICE_URL is unset and there was nothing to register. */
  skipped: boolean;
  created: string[];
  existing: string[];
}

function skippedResult(): MessageContractRegistrationResult {
  return { skipped: true, created: [], existing: [] };
}

async function registerMessageContractOnce(
  options: RegisterMessageCapabilityContractOptions,
  logger: Pick<Console, "log" | "warn">,
): Promise<MessageContractRegistrationResult> {
  const appClientId = options.appClientId.trim();
  if (!appClientId) {
    throw new MessageContractError(0, "the app client id is required for message contract registration");
  }

  const contract = await getMessageCapabilityContract();
  const missingPurposes = (options.requiredPurposes ?? []).filter(
    (name) => !contract.purposes.some((purpose) => purpose.name === name),
  );
  if (missingPurposes.length > 0) {
    throw new MessageContractError(
      0,
      `message contract is missing required purpose(s): ${missingPurposes.join(", ")}`,
    );
  }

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
      logger.log(`[message-contract] Registered purpose "${purpose.name}".`);
      continue;
    }
    const drift = messagePurposeDrift(purpose, registered);
    if (drift.length > 0) {
      throw new MessageContractError(0, driftMessage(purpose.name, drift));
    }
    await addCapabilityPurposeMinters(purpose.name, {
      sessionMinters: sessionAdditions,
      serviceMinters: serviceAdditions,
    });
    existing.push(purpose.name);
  }
  logger.log(
    `[message-contract] Contract v${contract.version} is registered ` +
      `(created: ${created.length > 0 ? created.join(", ") : "none"}; ` +
      `compatible: ${existing.length > 0 ? existing.join(", ") : "none"}).`,
  );

  return { skipped: false, created, existing };
}

/**
 * Register message's contract in auth. Message owns the schema; this seed only
 * copies it, fails closed on message-owned drift, and unions in this app's
 * minter so multiple apps can share the deployment.
 *
 * An unset MESSAGE_SERVICE_URL means the deployment does not run message in
 * this context; the seed skips cleanly instead of failing. Compose sets it for
 * production app and seed containers.
 */
export async function registerMessageCapabilityContract(
  options: RegisterMessageCapabilityContractOptions,
): Promise<MessageContractRegistrationResult> {
  const logger = options.logger ?? console;
  if (messageServiceUrl() === null) {
    return skippedResult();
  }
  const attempts = Math.max(1, options.retry?.attempts ?? DEFAULT_RETRY_ATTEMPTS);
  const delayMs = Math.max(0, options.retry?.delayMs ?? DEFAULT_RETRY_DELAY_MS);
  const sleepFn = options.retry?.sleep ?? sleep;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await registerMessageContractOnce(options, logger);
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) break;
      logger.warn(
        `[message-contract] Registration attempt ${attempt}/${attempts} failed; retrying: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      await sleepFn(delayMs);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new MessageContractError(0, `message contract registration failed: ${String(lastError)}`);
}
