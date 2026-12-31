import crypto from "node:crypto";
import { Pool, type QueryResultRow } from "pg";
import type { Page } from "@playwright/test";
import { adminCredentials } from "../credentials";
import { buildPlaintextEnvelope } from "../../client/src/lib/message-crypto-protocol";
import {
  extractLinks,
  extractMailRecipients,
  extractMailSubject,
  mailBodyText,
} from "./fake-smtp-core.mjs";

/** Unique per Playwright worker process, used for all E2E message fixtures. */
export const runId = `e2e${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;

export interface CapturedMail {
  id: number;
  from: string;
  to: string[];
  raw: string;
  receivedAt: string;
  size: number;
}

export interface CapturedConfirmLink {
  link: string;
  token: string;
  origin: string;
}

export interface DecodedCapturedMail {
  mail: CapturedMail;
  recipients: string[];
  subject: string;
  text: string;
  links: string[];
  confirm: CapturedConfirmLink | null;
}

export interface WaitForMailOptions {
  to: string;
  subject: string;
  excludeTokens?: readonly string[];
  timeoutMs?: number;
}

export interface MessagePeer {
  sub: string;
  username: string;
  password: string;
  displayName: string;
}

export interface AdminIdentity {
  sub: string;
  username: string;
  name: string;
}

export interface AuthSession {
  sessionToken: string;
  sub: string;
}

export interface CapabilityToken {
  token: string;
  jti: string;
  expiresAt: number;
  purpose: string;
  audience: string;
  sub: string;
}

export interface ServiceSendResult {
  messageId: string;
  deliveryIds: string[];
  subject: string;
}

export interface SeededInbox {
  messageIds: string[];
  deliveryIds: string[];
  subjects: string[];
  items: Array<{ messageId: string; deliveryId: string; subject: string }>;
}

export interface MessageServiceStats {
  storage: {
    addresses: number;
    preferences: number;
  };
}

export interface MessageCapabilityContractView {
  version: number;
  audience: string;
  purposes: Array<{ name: string; claimSchema: unknown }>;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`E2E message helper requires ${name}; run npm run test:e2e`);
  }
  return value;
}

function appPort(): string {
  return process.env.E2E_PORT || "3100";
}

/** The configured app origin (PUBLIC_ORIGIN) for this disposable E2E stack. */
export function appOrigin(): string {
  return `http://127.0.0.1:${appPort()}`;
}

function smtpControlBase(): string {
  return `http://127.0.0.1:${process.env.E2E_SMTP_HTTP_PORT || "3186"}`;
}

export function messageBase(): string {
  return `http://127.0.0.1:${process.env.E2E_MESSAGE_PORT || "3184"}`;
}

export function authBase(): string {
  return `http://127.0.0.1:${process.env.E2E_AUTH_PORT || "3182"}`;
}

export function messageToken(): string {
  return requiredEnv("MESSAGE_API_TOKEN");
}

export function authToken(): string {
  return requiredEnv("AUTH_API_TOKEN");
}

let appPool: Pool | null = null;
let messagePool: Pool | null = null;

function poolFor(urlName: string, current: Pool | null): Pool {
  if (current) return current;
  return new Pool({
    connectionString: requiredEnv(urlName),
    max: 4,
    allowExitOnIdle: true,
  });
}

function appDbPool(): Pool {
  appPool = poolFor("E2E_APP_DATABASE_URL", appPool);
  return appPool;
}

function messageDbPool(): Pool {
  messagePool = poolFor("E2E_MESSAGE_DATABASE_URL", messagePool);
  return messagePool;
}

/** Query the disposable app PostgreSQL database for E2E assertions/seams. */
export async function queryApp<T extends QueryResultRow>(
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const result = await appDbPool().query<T>(text, [...values]);
  return result.rows;
}

/** Query the disposable message PostgreSQL database for E2E assertions/seams. */
export async function queryMessage<T extends QueryResultRow>(
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const result = await messageDbPool().query<T>(text, [...values]);
  return result.rows;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJson(response: Response, label: string): Promise<unknown> {
  if (!response.ok) {
    let detail = "";
    try {
      detail = `: ${(await response.text()).slice(0, 300)}`;
    } catch {
      // Ignore unreadable error bodies.
    }
    throw new Error(`${label} failed (HTTP ${response.status})${detail}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}

export async function readCapturedMail(): Promise<CapturedMail[]> {
  const response = await fetch(`${smtpControlBase()}/messages`, {
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await readJson(response, "fake SMTP message list");
  if (
    typeof payload !== "object" ||
    payload === null ||
    !Array.isArray((payload as { messages?: unknown }).messages)
  ) {
    throw new Error("fake SMTP message list returned an unexpected payload");
  }
  return (payload as { messages: CapturedMail[] }).messages;
}

export async function clearMail(): Promise<void> {
  const response = await fetch(`${smtpControlBase()}/messages`, {
    method: "DELETE",
    signal: AbortSignal.timeout(10_000),
  });
  await readJson(response, "fake SMTP message clear");
}

export function decodeCapturedMail(mail: CapturedMail): DecodedCapturedMail {
  const links = extractLinks(mail.raw);
  let confirm: CapturedConfirmLink | null = null;
  for (const link of links) {
    let parsed: URL;
    try {
      parsed = new URL(link);
    } catch {
      continue;
    }
    if (parsed.pathname !== "/messages/settings/confirm") continue;
    const token = parsed.searchParams.get("token");
    if (token) {
      confirm = { link, token, origin: parsed.origin };
      break;
    }
  }
  return {
    mail,
    recipients: extractMailRecipients(mail.raw),
    subject: extractMailSubject(mail.raw),
    text: mailBodyText(mail.raw),
    links,
    confirm,
  };
}

/**
 * Wait up to 15 s (250 ms polling) for a captured message matching the
 * envelope recipient and decoded subject. Prior verification tokens can be
 * excluded so a resend must produce a distinct message.
 */
export async function waitForMail(
  options: WaitForMailOptions,
): Promise<DecodedCapturedMail> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;
  const recipient = options.to.toLowerCase();
  const excluded = options.excludeTokens ?? [];
  let lastCount = 0;

  for (;;) {
    const messages = await readCapturedMail();
    lastCount = messages.length;
    for (const mail of messages) {
      const decoded = decodeCapturedMail(mail);
      const envelopeRecipients = mail.to.map((value) => value.toLowerCase());
      const headerRecipients = decoded.recipients.map((value) => value.toLowerCase());
      if (
        !envelopeRecipients.includes(recipient) &&
        !headerRecipients.includes(recipient)
      ) {
        continue;
      }
      if (decoded.subject !== options.subject) continue;
      const excludedMatch = excluded.some(
        (token) =>
          decoded.text.includes(token) ||
          decoded.links.some((link) => link.includes(token)) ||
          decoded.confirm?.token === token,
      );
      if (excludedMatch) continue;
      return decoded;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `no captured mail for ${options.to} with subject "${options.subject}" ` +
          `after ${timeoutMs} ms (${lastCount} message(s) captured)`,
      );
    }
    await sleep(250);
  }
}

let cachedAdminIdentity: AdminIdentity | null = null;

async function authAdmin(pathname: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${authToken()}`);
  return fetch(`${authBase()}${pathname}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(10_000),
  });
}

export async function getAdminIdentity(): Promise<AdminIdentity> {
  if (cachedAdminIdentity) return cachedAdminIdentity;
  const { username } = adminCredentials();
  let match: AdminIdentity | null = null;
  for (const query of [
    `username=${encodeURIComponent(username)}`,
    "limit=200",
  ]) {
    const response = await authAdmin(`/auth/api/v1/admin/users?${query}`);
    const payload = await readJson(response, "auth admin user lookup");
    const items =
      typeof payload === "object" &&
      payload !== null &&
      Array.isArray((payload as { items?: unknown }).items)
        ? ((payload as { items: unknown[] }).items as Array<Record<string, unknown>>)
        : [];
    const found = items.find(
      (item) =>
        typeof item.username === "string" &&
        item.username.toLowerCase() === username.toLowerCase() &&
        typeof item.sub === "string" &&
        typeof item.name === "string",
    );
    if (found) {
      match = {
        sub: found.sub as string,
        username: found.username as string,
        name: found.name as string,
      };
      break;
    }
  }
  if (!match) {
    throw new Error(`could not resolve the admin identity for "${username}"`);
  }
  cachedAdminIdentity = match;
  return match;
}

export async function getAdminSub(): Promise<string> {
  return (await getAdminIdentity()).sub;
}

/**
 * Create one unique active guest account through the auth management API.
 * The returned sub is used only for admin API cleanup, local assertions, and
 * direct protocol calls; it is never placed in a browser URL or normal form.
 */
export async function createMessagePeer(
  seed: string = runId,
  options: { name?: string } = {},
): Promise<MessagePeer> {
  const suffix = crypto.randomBytes(3).toString("hex");
  const username = `peer${seed}${suffix}`.toLowerCase();
  const password = `e2e-password-${seed}-${suffix}`;
  const displayName = options.name ?? `Guest ${seed} ${suffix}`;
  const response = await authAdmin("/auth/api/v1/admin/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, name: displayName, password }),
  });
  const payload = await readJson(response, "create message peer");
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { sub?: unknown }).sub !== "string" ||
    typeof (payload as { name?: unknown }).name !== "string" ||
    typeof (payload as { username?: unknown }).username !== "string"
  ) {
    throw new Error("create message peer returned an unexpected payload");
  }
  return {
    sub: (payload as { sub: string }).sub,
    username: (payload as { username: string }).username,
    password,
    displayName: (payload as { name: string }).name,
  };
}

/** Soft-delete a peer; message rows may remain on the disposable stack. */
export async function deleteMessagePeer(sub: string): Promise<void> {
  const response = await authAdmin(`/auth/api/v1/admin/users/${encodeURIComponent(sub)}`, {
    method: "DELETE",
  });
  await readJson(response, "delete message peer");
}

interface AuthUserListingItem {
  sub: string;
  username: string;
  isActive: boolean;
}

async function listVisibleAuthUsers(): Promise<AuthUserListingItem[]> {
  const users: AuthUserListingItem[] = [];
  for (let offset = 0; offset < 10_000; offset += 200) {
    const response = await authAdmin(
      `/auth/api/v1/admin/users?limit=200&offset=${offset}`,
    );
    const payload = await readJson(response, "auth admin user list");
    if (
      typeof payload !== "object" ||
      payload === null ||
      !Array.isArray((payload as { items?: unknown }).items) ||
      typeof (payload as { total?: unknown }).total !== "number"
    ) {
      throw new Error("auth admin user list returned an unexpected payload");
    }
    const items = (payload as { items: unknown[] }).items;
    for (const item of items) {
      if (
        typeof item !== "object" ||
        item === null ||
        typeof (item as { sub?: unknown }).sub !== "string" ||
        typeof (item as { username?: unknown }).username !== "string" ||
        typeof (item as { isActive?: unknown }).isActive !== "boolean"
      ) {
        throw new Error("auth admin user list item was malformed");
      }
      users.push({
        sub: (item as { sub: string }).sub,
        username: (item as { username: string }).username,
        isActive: (item as { isActive: boolean }).isActive,
      });
    }
    const total = (payload as { total: number }).total;
    if (items.length < 200 || offset + items.length >= total) return users;
  }
  throw new Error("auth admin user list exceeded pagination bounds");
}

/** Resolve an active auth account's sub by username for local assertions. */
export async function getAuthUserSub(username: string): Promise<string> {
  const users = await listVisibleAuthUsers();
  const match = users.find(
    (user) => user.username.toLowerCase() === username.toLowerCase(),
  );
  if (!match) {
    throw new Error(`could not resolve the auth sub for "${username}"`);
  }
  return match.sub;
}

async function setAuthUserActive(sub: string, isActive: boolean): Promise<void> {
  const response = await authAdmin(`/auth/api/v1/admin/users/${encodeURIComponent(sub)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ isActive }),
  });
  await readJson(response, isActive ? "reactivate auth user" : "deactivate auth user");
}

/**
 * Temporarily deactivate every other visible active auth account so a
 * UI-driven all-active scan observes zero eligible recipients. Returns the
 * deactivated subs for `reactivateAuthUsers`. Deactivation revokes their
 * sessions, so callers must not rely on those pages until sign-in again.
 */
export async function deactivateOtherAuthUsers(keepSub: string): Promise<string[]> {
  const users = await listVisibleAuthUsers();
  const deactivated: string[] = [];
  for (const user of users) {
    if (user.sub === keepSub || !user.isActive) continue;
    await setAuthUserActive(user.sub, false);
    deactivated.push(user.sub);
  }
  return deactivated;
}

export async function reactivateAuthUsers(subs: readonly string[]): Promise<void> {
  for (const sub of subs) {
    await setAuthUserActive(sub, true);
  }
}

/** Sign in directly against auth to obtain a session and capability tokens. */
export async function loginAuthUser(username: string, password: string): Promise<AuthSession> {
  const response = await fetch(`${authBase()}/auth/api/v1/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: username, password, clientId: "app" }),
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await readJson(response, "auth session login");
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { sessionToken?: unknown }).sessionToken !== "string" ||
    typeof (payload as { user?: { sub?: unknown } }).user?.sub !== "string"
  ) {
    throw new Error("auth session login returned an unexpected payload");
  }
  return {
    sessionToken: (payload as { sessionToken: string }).sessionToken,
    sub: (payload as { user: { sub: string } }).user.sub,
  };
}

export async function mintMessageCapability(
  sessionToken: string,
  purpose: string,
  claims: Record<string, unknown>,
): Promise<CapabilityToken> {
  const response = await fetch(`${authBase()}/auth/api/v1/capabilities`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${sessionToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ purpose, claims }),
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await readJson(response, "message capability mint");
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { token?: unknown }).token !== "string"
  ) {
    throw new Error("message capability mint returned an unexpected payload");
  }
  return payload as unknown as CapabilityToken;
}

export interface MessageApiRawResponse {
  status: number;
  body: unknown;
  text: string;
}

/** Raw message-service call with either a Capability token or service bearer token. */
export async function messageApiRaw(
  pathname: string,
  options: {
    method?: string;
    capability?: string;
    service?: boolean;
    body?: unknown;
  } = {},
): Promise<MessageApiRawResponse> {
  const headers = new Headers({ accept: "application/json" });
  if (options.capability !== undefined) {
    headers.set("authorization", `Capability ${options.capability}`);
  } else if (options.service === true) {
    headers.set("authorization", `Bearer ${messageToken()}`);
  }
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(`${messageBase()}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

export async function getMessageServiceStats(): Promise<MessageServiceStats> {
  const response = await fetch(`${messageBase()}/message/api/v1/admin/stats`, {
    headers: { authorization: `Bearer ${messageToken()}` },
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await readJson(response, "message service stats");
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { storage?: unknown }).storage !== "object" ||
    (payload as { storage?: unknown }).storage === null
  ) {
    throw new Error("message service stats returned an unexpected payload");
  }
  const storage = (payload as { storage: Record<string, unknown> }).storage;
  if (
    typeof storage.addresses !== "number" ||
    typeof storage.preferences !== "number"
  ) {
    throw new Error("message service stats omitted address counts");
  }
  return {
    storage: {
      addresses: storage.addresses,
      preferences: storage.preferences,
    },
  };
}

export async function getMessageCapabilityContract(): Promise<MessageCapabilityContractView> {
  const response = await fetch(`${messageBase()}/message/api/v1/capability-contract`, {
    headers: { authorization: `Bearer ${messageToken()}` },
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await readJson(response, "message capability contract");
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { version?: unknown }).version !== "number" ||
    typeof (payload as { audience?: unknown }).audience !== "string" ||
    !Array.isArray((payload as { purposes?: unknown }).purposes)
  ) {
    throw new Error("message capability contract returned an unexpected payload");
  }
  return payload as MessageCapabilityContractView;
}

export interface ServiceSendInput {
  recipientSub: string;
  subject: string;
  body: string;
  kind?: string;
  sourceApp?: string;
  idempotencyKey?: string;
  notificationPath?: string;
  data?: Record<string, unknown>;
  actionUrl?: string;
  sourceRef?: string;
}

/**
 * Send one service-principal message (sourceApp "app" by default) using the
 * required explicit plaintext envelope contract. Service sends are not part of
 * the human admin's outbox.
 */
export async function sendServiceMessage(
  input: ServiceSendInput,
): Promise<ServiceSendResult> {
  const idempotencyKey =
    input.idempotencyKey ??
    `service-${runId}-${crypto.randomBytes(6).toString("hex")}`;
  const contentEnvelope = buildPlaintextEnvelope({
    kind: input.kind ?? "demo_note",
    subject: input.subject,
    body: input.body,
    ...(input.data === undefined ? {} : { data: input.data }),
    ...(input.actionUrl === undefined ? {} : { actionUrl: input.actionUrl }),
    ...(input.sourceRef === undefined ? {} : { sourceRef: input.sourceRef }),
  });
  const response = await fetch(`${messageBase()}/message/api/v1/service/messages`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${messageToken()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      recipients: [input.recipientSub],
      contentProtection: "plaintext",
      contentEnvelope,
      idempotencyKey,
      sourceApp: input.sourceApp ?? "app",
      ...(input.notificationPath === undefined
        ? {}
        : { notificationPath: input.notificationPath }),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await readJson(response, "message service send");
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { message?: { id?: unknown } }).message?.id !== "string" ||
    !Array.isArray((payload as { deliveries?: unknown }).deliveries)
  ) {
    throw new Error("message service send returned an unexpected payload");
  }
  const deliveries = (payload as { deliveries: Array<{ id?: unknown }> }).deliveries;
  const deliveryIds = deliveries
    .map((delivery) => delivery.id)
    .filter((id): id is string => typeof id === "string");
  if (deliveryIds.length !== deliveries.length || deliveryIds.length === 0) {
    throw new Error("message service send returned invalid delivery ids");
  }
  return {
    messageId: (payload as { message: { id: string } }).message.id,
    deliveryIds,
    subject: input.subject,
  };
}

/**
 * Seed a bounded set of active inbox deliveries for one auth subject. Each
 * message has a unique subject and idempotency key.
 */
export async function seedInboxDeliveries(
  count: number,
  options: { recipientSub?: string; subjectPrefix?: string } = {},
): Promise<SeededInbox> {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("seedInboxDeliveries count must be a positive integer");
  }
  const recipientSub = options.recipientSub ?? (await getAdminSub());
  const prefix = options.subjectPrefix ?? `Seed ${runId}`;
  const items: SeededInbox["items"] = [];
  for (let index = 1; index <= count; index += 1) {
    const subject = `${prefix} ${index}`;
    const body = `Seeded message body ${index} for ${runId}.`;
    const sent = await sendServiceMessage({
      recipientSub,
      subject,
      body,
      idempotencyKey: `seed-${runId}-${index}-${crypto.randomBytes(4).toString("hex")}`,
    });
    items.push({
      messageId: sent.messageId,
      deliveryId: sent.deliveryIds[0]!,
      subject,
    });
  }
  return {
    messageIds: items.map((item) => item.messageId),
    deliveryIds: items.map((item) => item.deliveryId),
    subjects: items.map((item) => item.subject),
    items,
  };
}

const acceptedDialogPages = new WeakSet<Page>();

/**
 * Register a persistent confirm/alert acceptor before an action that opens
 * window.confirm. Repeated calls on the same page are idempotent.
 */
export function acceptDialogs(page: Page): void {
  if (acceptedDialogPages.has(page)) return;
  acceptedDialogPages.add(page);
  page.on("dialog", (dialog) => {
    void dialog.accept();
  });
}

/**
 * Sign in through the standard login form on the given page/context, then wait
 * for the app's post-login redirect (admin dashboard or home).
 */
export async function signInAs(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  // Switching accounts on the same page must not bounce an existing admin
  // session from /login to /admin before the form renders.
  await page.context().clearCookies();
  await page.goto("/login");
  await page.fill("input[name=username]", username);
  await page.fill("input[name=password]", password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL((url) => url.pathname !== "/login", { timeout: 15_000 });
}
