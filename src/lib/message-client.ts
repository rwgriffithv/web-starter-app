import { AuthServiceError } from "./auth-client";
import {
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isNullableString,
  isRecord,
  isString,
} from "./guards";
import {
  MessageCapabilityError,
  mintMessageAddressCapability,
  mintMessageReadCapability,
  mintMessageSendCapability,
} from "./message-capabilities";

/** Interactive reads (lists, details, address, admin stats/settings). */
export const MESSAGE_READ_TIMEOUT_MS = 3_000;

/** Ordinary mutations (send, inbox transitions, address/preferences). */
export const MESSAGE_MUTATION_TIMEOUT_MS = 10_000;

/** Below the message server's 15 s WriteTimeout; a timed-out GC may be partial. */
export const MESSAGE_GC_TIMEOUT_MS = 12_000;

export type MessageErrorSource = "auth" | "message" | "config";

export interface MessageServiceErrorInit {
  source: MessageErrorSource;
  status?: number;
  code: string;
  retryAfterSeconds?: number;
  timedOut?: boolean;
}

const SAFE_CODE = /^[a-z0-9_]+$/;

/**
 * The single normalized error exposed to message pages and actions. It never
 * carries a response body, token, address, subject, or message content.
 */
export class MessageServiceError extends Error {
  readonly source: MessageErrorSource;
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  readonly timedOut: boolean;

  constructor(init: MessageServiceErrorInit) {
    super(`message request failed (${init.source}:${init.status ?? 0}:${init.code})`);
    this.name = "MessageServiceError";
    this.source = init.source;
    this.status = init.status ?? 0;
    this.code = init.code;
    this.timedOut = init.timedOut ?? false;
    if (init.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = init.retryAfterSeconds;
    }
  }
}

export type MessageSenderKind = "user" | "service";
export type DeliveryState = "unread" | "read" | "archived";
export type EmailJobState = "pending" | "sending" | "sent" | "failed" | "skipped";

export interface Message {
  id: string;
  sourceApp: string;
  senderPrincipal: string;
  senderAuthSub?: string;
  senderKind: MessageSenderKind;
  kind: string;
  subject: string;
  body: string;
  data?: unknown;
  actionUrl?: string;
  sourceRef?: string;
  idempotencyKey: string;
  createdAt: number;
}

export interface Delivery {
  id: string;
  messageId: string;
  recipientAuthSub: string;
  state: DeliveryState;
  readAt?: number;
  archivedAt?: number;
  deletedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface EmailJob {
  id: string;
  purpose: string;
  authSub: string;
  deliveryId?: string;
  state: EmailJobState;
  skipReason?: string;
  attempts: number;
  nextAttemptAt?: number;
  leasedUntil?: number;
  sentAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SendResult {
  message: Message;
  deliveries: Delivery[];
  idempotentReplay: boolean;
}

export interface InboxItemResponse {
  delivery: Delivery;
  message: Message;
}

export interface InboxList {
  items: InboxItemResponse[];
  nextCursor?: string;
}

export interface OutboxList {
  items: Message[];
  nextCursor?: string;
}

export interface InboxDetail {
  delivery: Delivery;
  message: Message;
}

export interface OutboxDetail {
  message: Message;
  deliveries: Delivery[];
  emailJobs: EmailJob[];
}

export interface DeliveryUpdate {
  delivery: Delivery;
}

export interface AddressState {
  address: string | null;
  verified: boolean;
  forwardToEmail: boolean;
}

export interface PreferencesResult {
  success: boolean;
  forwardToEmail: boolean;
}

export interface SuccessResult {
  success: boolean;
}

export interface MessageSettingDefinition {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  unit?: string;
}

export interface MessageSettings {
  settings: Record<string, number>;
  definitions: MessageSettingDefinition[];
}

export interface MessageSettingsUpdate {
  settings: Record<string, number>;
}

export interface MessageStats {
  uptimeSeconds: number;
  counters: {
    requests: number;
    rateLimited: number;
  };
  storage: {
    messages: number;
    deliveries: number;
    unread: number;
    read: number;
    archived: number;
    softDeleted: number;
    addresses: number;
    tombstones: number;
    preferences: number;
  };
  emailJobs: {
    pending: number;
    sending: number;
    sent: number;
    failed: number;
    skipped: number;
  };
}

export interface GcResult {
  deliveriesPurged: number;
  messagesPurged: number;
  emailJobsPurged: number;
  tombstonesCreated: number;
  tombstonesPurged: number;
  verificationHashesCleared: number;
}

export interface GcResponse {
  result: GcResult;
}

function isInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value);
}

function isIntegerRecord(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every(isInteger);
}

function optionalString(value: unknown): boolean {
  return value === undefined || isString(value);
}

function optionalInteger(value: unknown): boolean {
  return value === undefined || isInteger(value);
}

export function isMessage(value: unknown): value is Message {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) ||
    !isString(value.sourceApp) ||
    !isString(value.senderPrincipal) ||
    !optionalString(value.senderAuthSub) ||
    (value.senderKind !== "user" && value.senderKind !== "service") ||
    !isString(value.kind) ||
    !isString(value.subject) ||
    !isString(value.body) ||
    !optionalString(value.actionUrl) ||
    !optionalString(value.sourceRef) ||
    !isString(value.idempotencyKey) ||
    !isFiniteNumber(value.createdAt)
  ) {
    return false;
  }
  return true;
}

export function isDelivery(value: unknown): value is Delivery {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.messageId) &&
    isString(value.recipientAuthSub) &&
    (value.state === "unread" || value.state === "read" || value.state === "archived") &&
    optionalInteger(value.readAt) &&
    optionalInteger(value.archivedAt) &&
    optionalInteger(value.deletedAt) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

const EMAIL_JOB_STATES: readonly EmailJobState[] = [
  "pending",
  "sending",
  "sent",
  "failed",
  "skipped",
];

export function isEmailJob(value: unknown): value is EmailJob {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.purpose) &&
    isString(value.authSub) &&
    optionalString(value.deliveryId) &&
    isString(value.state) &&
    EMAIL_JOB_STATES.includes(value.state as EmailJobState) &&
    optionalString(value.skipReason) &&
    isInteger(value.attempts) &&
    optionalInteger(value.nextAttemptAt) &&
    optionalInteger(value.leasedUntil) &&
    optionalInteger(value.sentAt) &&
    optionalString(value.lastError) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt)
  );
}

export function isSendResult(value: unknown): value is SendResult {
  return (
    isRecord(value) &&
    isMessage(value.message) &&
    isArrayOf(value.deliveries, isDelivery) &&
    isBoolean(value.idempotentReplay)
  );
}

function isInboxItem(value: unknown): value is InboxItemResponse {
  return isRecord(value) && isDelivery(value.delivery) && isMessage(value.message);
}

export function isInboxList(value: unknown): value is InboxList {
  return (
    isRecord(value) &&
    isArrayOf(value.items, isInboxItem) &&
    (value.nextCursor === undefined || isString(value.nextCursor))
  );
}

export function isOutboxList(value: unknown): value is OutboxList {
  return (
    isRecord(value) &&
    isArrayOf(value.items, isMessage) &&
    (value.nextCursor === undefined || isString(value.nextCursor))
  );
}

export function isInboxDetail(value: unknown): value is InboxDetail {
  return isRecord(value) && isDelivery(value.delivery) && isMessage(value.message);
}

export function isOutboxDetail(value: unknown): value is OutboxDetail {
  return (
    isRecord(value) &&
    isMessage(value.message) &&
    isArrayOf(value.deliveries, isDelivery) &&
    isArrayOf(value.emailJobs, isEmailJob)
  );
}

function isDeliveryUpdate(value: unknown): value is DeliveryUpdate {
  return isRecord(value) && isDelivery(value.delivery);
}

export function isAddressState(value: unknown): value is AddressState {
  return (
    isRecord(value) &&
    isNullableString(value.address) &&
    isBoolean(value.verified) &&
    isBoolean(value.forwardToEmail)
  );
}

function isPreferencesResult(value: unknown): value is PreferencesResult {
  return (
    isRecord(value) &&
    isBoolean(value.success) &&
    isBoolean(value.forwardToEmail)
  );
}

function isSuccessResult(value: unknown): value is SuccessResult {
  return isRecord(value) && isBoolean(value.success);
}

function isMessageSettingDefinition(value: unknown): value is MessageSettingDefinition {
  if (!isRecord(value)) return false;
  return (
    isString(value.key) &&
    isString(value.label) &&
    isInteger(value.default) &&
    isInteger(value.min) &&
    isInteger(value.max) &&
    (value.unit === undefined || isString(value.unit))
  );
}

export function isMessageSettings(value: unknown): value is MessageSettings {
  return (
    isRecord(value) &&
    isIntegerRecord(value.settings) &&
    isArrayOf(value.definitions, isMessageSettingDefinition)
  );
}

function isMessageSettingsUpdate(value: unknown): value is MessageSettingsUpdate {
  return isRecord(value) && isIntegerRecord(value.settings);
}

export function isMessageStats(value: unknown): value is MessageStats {
  if (!isRecord(value)) return false;
  const counters = value.counters;
  const storage = value.storage;
  const emailJobs = value.emailJobs;
  if (!isRecord(counters) || !isRecord(storage) || !isRecord(emailJobs)) return false;
  return (
    isFiniteNumber(value.uptimeSeconds) &&
    isFiniteNumber(counters.requests) &&
    isFiniteNumber(counters.rateLimited) &&
    isFiniteNumber(storage.messages) &&
    isFiniteNumber(storage.deliveries) &&
    isFiniteNumber(storage.unread) &&
    isFiniteNumber(storage.read) &&
    isFiniteNumber(storage.archived) &&
    isFiniteNumber(storage.softDeleted) &&
    isFiniteNumber(storage.addresses) &&
    isFiniteNumber(storage.tombstones) &&
    isFiniteNumber(storage.preferences) &&
    isFiniteNumber(emailJobs.pending) &&
    isFiniteNumber(emailJobs.sending) &&
    isFiniteNumber(emailJobs.sent) &&
    isFiniteNumber(emailJobs.failed) &&
    isFiniteNumber(emailJobs.skipped)
  );
}

function isGcResult(value: unknown): value is GcResult {
  if (!isRecord(value)) return false;
  return (
    isInteger(value.deliveriesPurged) &&
    isInteger(value.messagesPurged) &&
    isInteger(value.emailJobsPurged) &&
    isInteger(value.tombstonesCreated) &&
    isInteger(value.tombstonesPurged) &&
    isInteger(value.verificationHashesCleared)
  );
}

export function isGcResponse(value: unknown): value is GcResponse {
  return isRecord(value) && isGcResult(value.result);
}

function configuredServiceUrl(): string | null {
  const value = process.env.MESSAGE_SERVICE_URL?.trim();
  return value ? value : null;
}

function configuredServiceToken(): string | null {
  const value = process.env.MESSAGE_API_TOKEN?.trim();
  return value ? value : null;
}

/** User routes need only the service URL; admin routes also need the token. */
export function isMessageConfigured(): boolean {
  return configuredServiceUrl() !== null;
}

export function isMessageAdminConfigured(): boolean {
  return configuredServiceUrl() !== null && configuredServiceToken() !== null;
}

function configError(): MessageServiceError {
  return new MessageServiceError({ source: "config", status: 0, code: "not_configured" });
}

function requireServiceUrl(): string {
  const url = configuredServiceUrl();
  if (url === null) throw configError();
  return url;
}

function requireAdminConfig(): { url: string; token: string } {
  const url = configuredServiceUrl();
  const token = configuredServiceToken();
  if (url === null || token === null) throw configError();
  return { url, token };
}

function isTimeoutError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

function transportError(error: unknown): MessageServiceError {
  const timedOut = isTimeoutError(error);
  return new MessageServiceError({
    source: "message",
    status: 0,
    code: timedOut ? "timeout" : "unavailable",
    timedOut,
  });
}

function parseRetryAfter(headers: Headers | undefined): number | undefined {
  if (!headers || typeof headers.get !== "function") return undefined;
  const raw = headers.get("retry-after");
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : undefined;
}

function errorCodeFromBody(body: string, status: number): string {
  if (status === 429) return "rate_limited";
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return `http_${status}`;
  }
  if (isRecord(parsed) && isString(parsed.error) && SAFE_CODE.test(parsed.error)) {
    return parsed.error;
  }
  return `http_${status}`;
}

interface MessageFetchInit {
  method?: string;
  body?: unknown;
  auth: { kind: "capability" | "service"; token: string };
  timeoutMs: number;
}

type Guard<T> = (value: unknown) => value is T;

async function messageFetch<T>(
  url: string,
  path: string,
  init: MessageFetchInit,
  guard: Guard<T>,
): Promise<T> {
  const headers: Record<string, string> = {
    accept: "application/json",
    authorization:
      init.auth.kind === "capability"
        ? `Capability ${init.auth.token}`
        : `Bearer ${init.auth.token}`,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    const requestInit: RequestInit = {
      method: init.method ?? "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs),
    };
    if (init.body !== undefined) requestInit.body = JSON.stringify(init.body);
    response = await fetch(`${url}${path}`, requestInit);
  } catch (error) {
    throw transportError(error);
  }
  if (!response.ok) {
    let text = "";
    try {
      text = await response.text();
    } catch {
      // Keep the status-derived code when the error body cannot be read.
    }
    const retryAfter = parseRetryAfter(response.headers);
    throw new MessageServiceError({
      source: "message",
      status: response.status,
      code: errorCodeFromBody(text, response.status),
      ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }),
    });
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    // A mid-body transport failure is a transport error (relevant to GC).
    throw transportError(error);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_response" });
  }
  if (!guard(payload)) {
    throw new MessageServiceError({ source: "message", status: 0, code: "invalid_response" });
  }
  return payload;
}

export type AuthErrorOperation = "mint" | "lookup" | "profile";

function authErrorCode(error: AuthServiceError): string | null {
  return SAFE_CODE.test(error.message) ? error.message : null;
}

function authMessageError(
  status: number,
  code: string,
): MessageServiceError {
  return new MessageServiceError({ source: "auth", status, code });
}

/**
 * Normalize AuthServiceError by credential/operation so a contract drift or a
 * management lookup failure is never reported as an expired user session.
 */
export function normalizeAuthError(
  error: unknown,
  operation: AuthErrorOperation,
): MessageServiceError {
  if (error instanceof MessageServiceError) return error;
  if (!(error instanceof AuthServiceError)) {
    return authMessageError(0, "auth_unavailable");
  }
  const { status } = error;
  if (operation === "mint") {
    if (status === 401) return authMessageError(status, "session_invalid");
    if (status === 400 || status === 403) return authMessageError(status, "auth_contract_error");
    if (status === 429) return authMessageError(status, "rate_limited");
    return authMessageError(status, "auth_unavailable");
  }
  if (operation === "lookup") {
    if (status === 404) return authMessageError(status, "not_found");
    if (status === 401 || status === 403) return authMessageError(status, "auth_contract_error");
    if (status === 429) return authMessageError(status, "rate_limited");
    return authMessageError(status, "auth_unavailable");
  }
  if (status === 401 || status === 403) return authMessageError(status, "session_invalid");
  if (status === 400) {
    const code = authErrorCode(error);
    if (code === "name_required" || code === "name_too_long" || code === "no_fields_provided") {
      return authMessageError(status, code);
    }
    return authMessageError(status, code ?? "http_400");
  }
  if (status === 429) return authMessageError(status, "rate_limited");
  return authMessageError(status, "auth_unavailable");
}

async function mintRead(
  sessionToken: string,
  box: "inbox" | "outbox",
  timeoutMs: number,
): Promise<string> {
  try {
    const capability = await mintMessageReadCapability(sessionToken, box, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintSend(sessionToken: string, timeoutMs: number): Promise<string> {
  try {
    const capability = await mintMessageSendCapability(sessionToken, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

async function mintAddress(sessionToken: string, timeoutMs: number): Promise<string> {
  try {
    const capability = await mintMessageAddressCapability(sessionToken, { timeoutMs });
    return capability.token;
  } catch (error) {
    if (error instanceof MessageCapabilityError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_request" });
    }
    throw normalizeAuthError(error, "mint");
  }
}

function capabilityAuth(token: string): { kind: "capability"; token: string } {
  return { kind: "capability", token };
}

export interface ListInboxOptions {
  state: "active" | "archived";
  limit: number;
  cursor?: string;
}

export async function listInbox(
  sessionToken: string,
  options: ListInboxOptions,
): Promise<InboxList> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({
    state: options.state,
    limit: String(options.limit),
  });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/inbox?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isInboxList,
  );
}

export async function getInboxItem(
  sessionToken: string,
  id: string,
): Promise<InboxDetail> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/inbox/${encodeURIComponent(id)}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isInboxDetail,
  );
}

export async function updateInboxState(
  sessionToken: string,
  id: string,
  state: DeliveryState,
): Promise<DeliveryUpdate> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/inbox/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: { state },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isDeliveryUpdate,
  );
}

export async function deleteInboxItem(
  sessionToken: string,
  id: string,
): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "inbox", MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/inbox/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export interface ListOutboxOptions {
  limit: number;
  cursor?: string;
}

export async function listOutbox(
  sessionToken: string,
  options: ListOutboxOptions,
): Promise<OutboxList> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "outbox", MESSAGE_READ_TIMEOUT_MS);
  const params = new URLSearchParams({ limit: String(options.limit) });
  if (options.cursor !== undefined) params.set("cursor", options.cursor);
  return messageFetch(
    url,
    `/message/api/v1/outbox?${params.toString()}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isOutboxList,
  );
}

export async function getOutboxItem(
  sessionToken: string,
  id: string,
): Promise<OutboxDetail> {
  const url = requireServiceUrl();
  const capability = await mintRead(sessionToken, "outbox", MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    `/message/api/v1/outbox/${encodeURIComponent(id)}`,
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isOutboxDetail,
  );
}

export interface SendMessageInput {
  subject: string;
  body: string;
  idempotencyKey: string;
  forwardToEmail: boolean;
}

/**
 * Send one point-to-point message from the signed-in human (including admins).
 * `sourceApp` is never sent: the service derives it from the capability.
 */
export async function sendMessage(
  sessionToken: string,
  recipientSub: string,
  input: SendMessageInput,
): Promise<SendResult> {
  const url = requireServiceUrl();
  const capability = await mintSend(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/messages",
    {
      method: "POST",
      body: {
        recipients: [recipientSub],
        kind: "demo_note",
        subject: input.subject,
        body: input.body,
        idempotencyKey: input.idempotencyKey,
        forwardToEmail: input.forwardToEmail,
      },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSendResult,
  );
}

export async function getAddress(sessionToken: string): Promise<AddressState> {
  const url = requireServiceUrl();
  const capability = await mintAddress(sessionToken, MESSAGE_READ_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses",
    { auth: capabilityAuth(capability), timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    isAddressState,
  );
}

export interface PutAddressInput {
  address: string;
  verificationUrl: string;
}

export async function putAddress(
  sessionToken: string,
  input: PutAddressInput,
): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses",
    {
      method: "PUT",
      body: { address: input.address, verificationUrl: input.verificationUrl },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function confirmAddress(
  sessionToken: string,
  token: string,
): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses/confirm",
    {
      method: "POST",
      body: { token },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function deleteAddress(sessionToken: string): Promise<SuccessResult> {
  const url = requireServiceUrl();
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/addresses",
    {
      method: "DELETE",
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isSuccessResult,
  );
}

export async function setForwarding(
  sessionToken: string,
  forwardToEmail: boolean,
): Promise<PreferencesResult> {
  const url = requireServiceUrl();
  const capability = await mintAddress(sessionToken, MESSAGE_MUTATION_TIMEOUT_MS);
  return messageFetch(
    url,
    "/message/api/v1/preferences",
    {
      method: "PATCH",
      body: { forwardToEmail },
      auth: capabilityAuth(capability),
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isPreferencesResult,
  );
}

export async function getMessageStats(): Promise<MessageStats> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/stats",
    {
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_READ_TIMEOUT_MS,
    },
    isMessageStats,
  );
}

export async function getMessageSettings(): Promise<MessageSettings> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/settings",
    {
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_READ_TIMEOUT_MS,
    },
    isMessageSettings,
  );
}

export async function updateMessageSettings(
  patch: Record<string, number>,
): Promise<MessageSettingsUpdate> {
  const { url, token } = requireAdminConfig();
  return messageFetch(
    url,
    "/message/api/v1/admin/settings",
    {
      method: "PATCH",
      body: patch,
      auth: { kind: "service", token },
      timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS,
    },
    isMessageSettingsUpdate,
  );
}

export async function runMessageGc(): Promise<GcResult> {
  const { url, token } = requireAdminConfig();
  try {
    const response = await messageFetch(
      url,
      "/message/api/v1/admin/maintenance/gc",
      {
        method: "POST",
        auth: { kind: "service", token },
        timeoutMs: MESSAGE_GC_TIMEOUT_MS,
      },
      isGcResponse,
    );
    return response.result;
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      error.source === "message" &&
      (error.timedOut || (error.status === 0 && error.code === "unavailable"))
    ) {
      throw new MessageServiceError({
        source: "message",
        status: 0,
        code: "gc_partial",
        timedOut: error.timedOut,
      });
    }
    throw error;
  }
}

/** Log only operation + sanitized metadata; never bodies, tokens, or content. */
export function logMessageFailure(operation: string, error: unknown): void {
  if (error instanceof MessageServiceError) {
    console.warn(
      `[server] ${operation} failed: source=${error.source} status=${error.status} code=${error.code}`,
    );
    return;
  }
  const name = error instanceof Error ? error.name : "UnknownError";
  console.warn(`[server] ${operation} failed: ${name}`);
}
