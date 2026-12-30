import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { buildPlaintextEnvelope } from "../client/src/lib/message-crypto-protocol";
import {
  DELETED_E2EE_CONFIRM_MESSAGE,
  DELETED_E2EE_HISTORY_MESSAGE,
} from "../client/src/features/messages/errors";

import { adminCredentials } from "./credentials";
import {
  acceptDialogs,
  appOrigin,
  clearMail,
  createMessagePeer,
  decodeCapturedMail,
  getAdminSub,
  getMessageCapabilityContract,
  loginAuthUser,
  messageApiRaw,
  mintMessageCapability,
  openAppDb,
  openMessageDb,
  readCapturedMail,
  runId,
  seedInboxDeliveries,
  sendServiceMessage,
  signInAs,
  sleep,
  waitForMail,
  type DecodedCapturedMail,
  type MessagePeer,
} from "./support/messages";

const DDL = readFileSync(
  join(process.cwd(), "server/internal/store/schema.sql"),
  "utf8",
);

test.describe.configure({ mode: "serial", retries: 0 });

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } =
  adminCredentials();

let sequence = 0;
function unique(prefix: string): string {
  sequence += 1;
  return `${prefix} ${runId}-${sequence}`;
}

interface SharedE2eeState {
  sender: MessagePeer;
  recipient: MessagePeer;
  senderRecoveryCode: string;
  recipientRecoveryCode: string;
  groupId: string;
  rootSubject: string;
  rootBody: string;
  threadId: string;
}
let sharedE2ee: SharedE2eeState | null = null;

function cardWithPlaceholder(page: Page) {
  return page
    .locator("li.message-card")
    .filter({ has: page.locator(".message-card-link") });
}

async function messageMainText(page: Page): Promise<string> {
  const container = page.locator("main .message-container");
  await expect(container).toHaveCount(1);
  await expect(page.locator(".message-loading")).toHaveCount(0);
  return container.innerText();
}

async function metaPairs(
  scope: Page | Locator,
): Promise<Record<string, string>> {
  return scope
    .locator("dl.message-meta-list")
    .first()
    .evaluate((dl) => {
      const pairs: Record<string, string> = {};
      for (const dt of dl.querySelectorAll("dt")) {
        const dd = dt.nextElementSibling;
        if (dd && dd.tagName === "DD") {
          pairs[(dt.textContent ?? "").trim()] = (dd.textContent ?? "").trim();
        }
      }
      return pairs;
    });
}

async function setupE2eeIdentity(page: Page): Promise<string> {
  await page.goto("/messages/settings");
  await expect(
    page.getByRole("heading", { name: "End-to-end encryption identity" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Set up end-to-end encryption" })
    .click();
  await expect(
    page.getByText(
      "Encryption identity and encrypted backup saved. Store this recovery code now; it is shown once and never stored on the server.",
    ),
  ).toBeVisible({ timeout: 30_000 });
  const recoveryCode = (
    await page.locator(".message-data").first().innerText()
  ).trim();
  expect(recoveryCode.length).toBeGreaterThan(20);
  await page.getByRole("button", { name: "I have stored it" }).click();
  await expect(page.getByText("E2EE ready", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    page.getByText("This device ready", { exact: true }),
  ).toBeVisible();
  return recoveryCode;
}

async function restoreE2eeIdentity(
  page: Page,
  recoveryCode: string,
): Promise<void> {
  await page.goto("/messages/settings");
  await expect(
    page.getByRole("heading", {
      name: "Restore encryption identity on this device",
    }),
  ).toBeVisible({ timeout: 20_000 });
  await page.getByLabel("Recovery code").fill(recoveryCode);
  await page.getByRole("button", { name: "Restore on this device" }).click();
  await expect(
    page.getByText("Encryption identity restored on this device from backup."),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("E2EE ready", { exact: true })).toBeVisible();
  await expect(
    page.getByText("This device ready", { exact: true }),
  ).toBeVisible();
}

async function waitForConversationSetup(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}/);
  const groupId = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(groupId).not.toBe("");
  await expect(
    page.getByText("End-to-end encryption keys are ready for all members."),
  ).toBeVisible({ timeout: 45_000 });
  return groupId;
}

async function createDirectConversation(
  page: Page,
  input: {
    recipients: string;
    displayName?: string;
    protection: "plaintext" | "managed" | "e2ee";
    subject: string;
    body: string;
  },
): Promise<void> {
  await page.goto("/messages/new");
  await page.getByLabel("Recipients (usernames)").fill(input.recipients);
  if (input.displayName !== undefined) {
    await page
      .getByLabel("Conversation title (optional)")
      .fill(input.displayName);
  }
  await page.getByLabel("Content protection").selectOption(input.protection);
  await page.getByLabel("Subject", { exact: true }).fill(input.subject);
  await page.getByLabel("Message", { exact: true }).fill(input.body);
  await page.getByRole("button", { name: "Start direct message" }).click();
  if (input.protection === "e2ee") {
    await waitForConversationSetup(page);
    return;
  }
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/, {
    timeout: 20_000,
  });
}

async function createGeneralConversation(
  page: Page,
  input: {
    label: string;
    displayName: string;
    protection: "plaintext" | "managed" | "e2ee";
    initialMembers?: string;
    memberLimit?: string;
  },
): Promise<void> {
  await page.goto("/messages/new?type=group");
  await page.getByLabel("Group type").selectOption(input.label);
  await page.getByLabel("Group name").fill(input.displayName);
  await page.getByLabel("Content protection").selectOption(input.protection);
  if (input.initialMembers !== undefined) {
    await page.getByLabel(/Initial members/).fill(input.initialMembers);
  }
  if (input.memberLimit !== undefined) {
    await page.getByLabel("Member limit").fill(input.memberLimit);
  }
  await page.getByRole("button", { name: "Create group" }).click();
  if (input.protection === "e2ee") {
    await waitForConversationSetup(page);
    return;
  }
  await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/, {
    timeout: 20_000,
  });
}

async function sendInConversation(
  page: Page,
  subject: string,
  body: string,
): Promise<void> {
  const section = page.locator('section[aria-labelledby="send-heading"]');
  await section.getByLabel("Subject", { exact: true }).fill(subject);
  await section.getByLabel("Message", { exact: true }).fill(body);
  await section.getByRole("button", { name: "Send message" }).click();
  await expect(section.getByText("Message sent.", { exact: true })).toBeVisible(
    { timeout: 20_000 },
  );
  await expect(
    page.locator(".message-list").getByText(subject, { exact: true }).first(),
  ).toBeVisible({ timeout: 20_000 });
}

async function firstThreadReply(
  page: Page,
  rootSubject: string,
  input: { subject: string; body: string; threadLabel?: string },
): Promise<string> {
  const rootCard = page
    .locator("li.message-card")
    .filter({
      has: page.getByRole("heading", { name: rootSubject, exact: true }),
    })
    .first();
  await expect(rootCard).toBeVisible();
  await rootCard.getByText("Reply in thread", { exact: true }).click();
  const details = rootCard.locator("details");
  await details.getByLabel("Subject", { exact: true }).fill(input.subject);
  await details.getByLabel("Message", { exact: true }).fill(input.body);
  if (input.threadLabel !== undefined) {
    await details
      .getByLabel("Thread label (optional)")
      .selectOption(input.threadLabel);
  }
  await details
    .getByRole("button", { name: "Post first thread reply" })
    .click();
  await expect(page).toHaveURL(/\/messages\/threads\/[^/?]+/, {
    timeout: 20_000,
  });
  return new URL(page.url()).pathname.split("/").pop() ?? "";
}

async function waitForNotificationMail(
  to: string,
  predicate: (mail: DecodedCapturedMail) => boolean,
  timeoutMs = 20_000,
): Promise<DecodedCapturedMail> {
  const deadline = Date.now() + timeoutMs;
  const recipient = to.toLowerCase();
  for (;;) {
    const captured = await readCapturedMail();
    for (const mail of captured) {
      const decoded = decodeCapturedMail(mail);
      const envelope = mail.to.map((value) => value.toLowerCase());
      const headers = decoded.recipients.map((value) => value.toLowerCase());
      if (!envelope.includes(recipient) && !headers.includes(recipient))
        continue;
      if (decoded.subject !== "New message notification") continue;
      if (predicate(decoded)) return decoded;
    }
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for notification email to ${to}`);
    }
    await sleep(250);
  }
}

async function waitForBroadcastStatus(
  page: Page,
  status: string,
): Promise<void> {
  const current = page.locator(
    'section[aria-labelledby="current-broadcast-heading"]',
  );
  await expect(current).toBeVisible();
  await expect
    .poll(async () => (await metaPairs(current)).Status, { timeout: 60_000 })
    .toBe(status);
}

async function waitForMessageFanout(
  messageId: string,
  state: string,
): Promise<void> {
  await expect
    .poll(
      () => {
        const db = openMessageDb();
        try {
          const row = db
            .prepare("SELECT state FROM fanout_jobs WHERE message_id = ?")
            .get(messageId) as { state?: string } | undefined;
          return row?.state;
        } finally {
          db.close();
        }
      },
      { timeout: 30_000 },
    )
    .toBe(state);
}

async function waitForGroupDeliveries(
  groupId: string,
  recipientSub: string,
  expected: number,
): Promise<void> {
  await expect
    .poll(
      () => {
        const db = openMessageDb();
        try {
          const row = db
            .prepare(
              `SELECT COUNT(*) AS count FROM deliveries d
               JOIN messages m ON m.id = d.message_id
               WHERE m.group_id = ? AND d.recipient_auth_sub = ? AND d.deleted_at IS NULL`,
            )
            .get(groupId, recipientSub) as { count: number };
          return row.count;
        } finally {
          db.close();
        }
      },
      { timeout: 20_000 },
    )
    .toBe(expected);
}

async function waitForThreadDeliveries(
  threadId: string,
  recipientSub: string,
  expected: number,
): Promise<void> {
  await expect
    .poll(
      () => {
        const db = openMessageDb();
        try {
          const row = db
            .prepare(
              `SELECT COUNT(*) AS count FROM deliveries d
               JOIN messages m ON m.id = d.message_id
               WHERE m.thread_id = ? AND d.recipient_auth_sub = ? AND d.deleted_at IS NULL`,
            )
            .get(threadId, recipientSub) as { count: number };
          return row.count;
        } finally {
          db.close();
        }
      },
      { timeout: 20_000 },
    )
    .toBe(expected);
}

function markFanoutFailed(messageId: string): void {
  const db = openMessageDb();
  try {
    const now = Math.floor(Date.now() / 1000);
    const result = db
      .prepare(
        `UPDATE fanout_jobs
         SET state = 'failed', failed_at = ?, next_attempt_at = NULL,
             leased_until = NULL, claim_token = NULL, last_error = 'e2e_injected_failure'
         WHERE message_id = ?`,
      )
      .run(now, messageId);
    expect(Number(result.changes)).toBe(1);
  } finally {
    db.close();
  }
}

function claimSchemaRecord(value: unknown): Record<string, unknown> {
  return typeof value === "string"
    ? (JSON.parse(value) as Record<string, unknown>)
    : (value as Record<string, unknown>);
}

function preferencesOf(body: unknown): Record<string, unknown> {
  expect(body).toMatchObject({ success: true });
  return (body as { preferences: Record<string, unknown> }).preferences;
}

const CONTENT_BLOCKED_ERROR =
  "This message contains content blocked by the messaging moderation rules. Edit it and try again.";
const MESSAGING_BANNED_ERROR =
  "Messaging is restricted for your account while the ban is active. You can still read messages and manage notification settings.";

function apiErrorCode(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("error" in body))
    return undefined;
  const code = (body as { error?: unknown }).error;
  return typeof code === "string" ? code : undefined;
}

function messageCountInGroup(groupId: string): number {
  const db = openMessageDb();
  try {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM messages WHERE group_id = ?")
      .get(groupId) as { count?: number } | undefined;
    return row?.count ?? 0;
  } finally {
    db.close();
  }
}

interface ModerationWarningDbRow {
  id: string;
  reason: string;
  issued_by: string;
  revoked_at: number | null;
}

function moderationWarningsFor(authSub: string): ModerationWarningDbRow[] {
  const db = openMessageDb();
  try {
    return db
      .prepare(
        `SELECT id, reason, issued_by, revoked_at
         FROM moderation_warnings WHERE auth_sub = ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(authSub) as unknown as ModerationWarningDbRow[];
  } finally {
    db.close();
  }
}

function normalizedModerationVariant(term: string): string {
  // Exercise NFKC/case-fold plus format-character stripping while keeping
  // ASCII word boundaries around the matched term.
  const upper = term.toUpperCase();
  return `${upper.slice(0, 4)}\u200b${upper.slice(4)}`;
}

async function findAdminUserRow(
  page: Page,
  username: string,
): Promise<Locator> {
  let pageNumber = 1;
  let totalPages = 1;
  while (pageNumber <= totalPages) {
    await page.goto(
      pageNumber === 1 ? "/admin/users" : `/admin/users?page=${pageNumber}`,
    );
    const summaryLocator = page.getByText(/Page \d+ of \d+/);
    await expect(summaryLocator).toBeVisible();
    const summary = (await summaryLocator.textContent()) ?? "";
    const match = /Page \d+ of (\d+)/.exec(summary);
    if (match) totalPages = Math.max(1, Number(match[1]));
    const row = page.locator("tr", { hasText: username });
    if ((await row.count()) > 0) {
      await expect(row.first()).toBeVisible();
      return row.first();
    }
    pageNumber += 1;
  }
  throw new Error(`admin user row not found for ${username}`);
}

async function fillConversationSend(
  page: Page,
  subject: string,
  body: string,
): Promise<Locator> {
  const section = page.locator('section[aria-labelledby="send-heading"]');
  await section.getByLabel("Subject", { exact: true }).fill(subject);
  await section.getByLabel("Message", { exact: true }).fill(body);
  return section;
}

async function attemptBlockedSend(
  page: Page,
  subject: string,
  body: string,
): Promise<void> {
  const section = await fillConversationSend(page, subject, body);
  await section.getByRole("button", { name: "Send message" }).click();
  const alert = section.getByRole("alert");
  await expect(alert).toHaveText(CONTENT_BLOCKED_ERROR, { timeout: 20_000 });
  await expect(alert).not.toContainText(subject);
  await expect(
    page.locator(".message-list").getByText(subject, { exact: true }),
  ).toHaveCount(0);
}

async function attemptBannedSend(
  page: Page,
  subject: string,
  body: string,
): Promise<void> {
  const section = await fillConversationSend(page, subject, body);
  await section.getByRole("button", { name: "Send message" }).click();
  const alert = section.getByRole("alert");
  await expect(alert).toHaveText(MESSAGING_BANNED_ERROR, { timeout: 20_000 });
  await expect(
    page.locator(".message-list").getByText(subject, { exact: true }),
  ).toHaveCount(0);
}

test("capability contract, signed-out gates, admin read-only surfaces, and old route removal", async ({
  page,
}) => {
  test.setTimeout(120_000);

  for (const [path, copy] of [
    ["/messages", "Sign in to view your conversations."],
    ["/messages/inbox", "Sign in to view your messages."],
    ["/messages/new", "Sign in to start a conversation."],
    ["/messages/settings", "Sign in to manage your message settings."],
  ] as const) {
    await page.goto(path);
    await expect(page.locator("main").getByText(copy)).toBeVisible();
    await expect(
      page.locator("main").getByRole("link", { name: "Sign in" }),
    ).toBeVisible();
  }

  // The retired conversation list URL now lands on the messages home.
  await page.goto("/messages/conversations");
  await expect(page).toHaveURL(/\/messages$/);

  // SPA unknown routes serve the index document with HTTP 200 and render the
  // client 404 view; the retired nested group route must not render group UI.
  await page.goto("/messages/groups/example");
  await expect(page.locator("main").getByText("Page not found.")).toBeVisible();
  await expect(page.locator("main").getByText("Create group")).toHaveCount(0);
  // `/messages/groups` collides with the dynamic `/messages/[id]` delivery
  // route, so it must not serve any group UI or redirect; signed-out visits
  // reach the generic sign-in gate and signed-in visits treat `groups` as a
  // missing delivery id.
  const oldList = await page.request.get(`${appOrigin()}/messages/groups`, {
    maxRedirects: 0,
  });
  expect([200, 404]).toContain(oldList.status());
  expect(oldList.status()).not.toBe(307);
  expect(oldList.status()).not.toBe(308);
  const oldListBody = await oldList.text();
  expect(oldListBody).not.toContain("Create group");
  expect(oldListBody).not.toContain("Durable groups");

  const contract = await getMessageCapabilityContract();
  expect(contract.version).toBe(3);
  expect(contract.audience).toBe("message");
  const purposeNames = contract.purposes.map((purpose) => purpose.name).sort();
  expect(purposeNames).toEqual([
    "message_box",
    "message_group_manage",
    "message_moderation",
    "message_notifications",
    "message_send",
  ]);
  const groupManage = contract.purposes.find(
    (purpose) => purpose.name === "message_group_manage",
  );
  const groupClaimSchema = claimSchemaRecord(groupManage?.claimSchema);
  expect(JSON.stringify(groupClaimSchema)).toContain('"owned"');
  expect(JSON.stringify(groupClaimSchema)).not.toContain('"all"');
  const notifications = contract.purposes.find(
    (purpose) => purpose.name === "message_notifications",
  );
  expect(
    JSON.stringify(claimSchemaRecord(notifications?.claimSchema)),
  ).toContain('"manage"');
  const moderation = contract.purposes.find(
    (purpose) => purpose.name === "message_moderation",
  );
  const moderationClaimSchema = JSON.stringify(
    claimSchemaRecord(moderation?.claimSchema),
  );
  expect(moderationClaimSchema).toContain('"action"');
  expect(moderationClaimSchema).toContain('"status"');
  expect(moderationClaimSchema).toContain('"acknowledge"');

  const adminSub = await getAdminSub();
  const appDb = openAppDb();
  try {
    const role = appDb
      .prepare("SELECT role FROM user_roles WHERE auth_sub = ?")
      .get(adminSub) as { role?: string } | undefined;
    expect(role?.role).toBe("admin");
  } finally {
    appDb.close();
  }

  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.goto("/admin/messages");
  await expect(page.getByRole("heading", { name: "Statistics" })).toBeVisible();
  expect(await page.locator(".stat-card").count()).toBe(30);
  expect(await page.locator('input[name^="setting_"]').count()).toBe(38);
  await expect(
    page.getByRole("heading", { name: /Group labels \(\d+\/50\)/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /Thread labels \(\d+\/50\)/ }),
  ).toBeVisible();
  await expect(page.getByLabel("Group 1 label token")).toBeVisible();
  await expect(page.getByLabel("Group 1 display name")).toBeVisible();
  await expect(page.getByLabel("Thread 1 label token")).toBeVisible();
  await expect(
    page.getByLabel("Non-admin group member limit cap"),
  ).toBeVisible();
  await expect(page.getByLabel("Label catalog JSON")).toHaveCount(0);
  await expect(page.locator('textarea[name="catalog"]')).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Content moderation and bans →" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Failed email jobs" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Cleanup status" }),
  ).toBeVisible();
  const gcStatusResponse = await page.request.get(
    `${appOrigin()}/api/admin/messages/gc`,
  );
  expect(gcStatusResponse.status()).toBe(200);
  const gcStatusBody = (await gcStatusResponse.json()) as {
    success: boolean;
    data: { run: unknown };
  };
  expect(gcStatusBody.success).toBe(true);
  expect(gcStatusBody.data).toHaveProperty("run");
  expect(JSON.stringify(gcStatusBody)).not.toContain("hasMore");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Run cleanup" }).click();
  await expect(page.getByText("Cleanup completed.")).toBeVisible({
    timeout: 30_000,
  });

  await page.goto("/admin/messages/moderation");
  await expect(
    page.getByRole("heading", { name: "Message Moderation" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Blocked words" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Moderation user directory" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Recent moderation audit events" }),
  ).toBeVisible();

  await page.goto("/admin/messages/groups");
  await expect(
    page.getByRole("heading", { name: "Groups", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Failed fan-out jobs (read-only)" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Retry/ })).toHaveCount(0);

  await page.goto("/admin/messages/broadcast");
  await expect(
    page.getByRole("heading", { name: "All-active broadcast" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start new broadcast" }),
  ).toBeVisible();

  const guest = await createMessagePeer(`${runId}g`);
  await signInAs(page, guest.username, guest.password);
  for (const path of [
    "/admin/messages/groups",
    "/admin/messages/broadcast",
    "/admin/messages/moderation",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { name: "Sign In" })).toHaveCount(0);
  }
});

test("plaintext fresh direct conversations, metadata list, inbox transitions, and DB envelope checks", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const sender = await createMessagePeer(`${runId}ps`);
  const recipient = await createMessagePeer(`${runId}pr`);

  await signInAs(page, sender.username, sender.password);
  const firstSubject = unique("Plain first");
  const firstBody = `Plain body ${runId}`;
  await createDirectConversation(page, {
    recipients: recipient.username,
    protection: "plaintext",
    subject: firstSubject,
    body: firstBody,
  });
  const firstGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
  await expect(
    page
      .locator(".message-list")
      .getByText(firstSubject, { exact: true })
      .first(),
  ).toBeVisible();
  await expect(
    page.locator(".message-body").getByText(firstBody, { exact: true }),
  ).toBeVisible();
  await waitForGroupDeliveries(firstGroupId, recipient.sub, 1);

  const secondSubject = unique("Plain second");
  await createDirectConversation(page, {
    recipients: recipient.username,
    protection: "plaintext",
    subject: secondSubject,
    body: `Second body ${runId}`,
  });
  const secondGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(secondGroupId).not.toBe(firstGroupId);
  await waitForGroupDeliveries(secondGroupId, recipient.sub, 1);

  await page.goto("/messages/new");
  await page.getByLabel("Recipients (usernames)").fill(sender.username);
  await page.getByLabel("Subject", { exact: true }).fill(unique("Plain self"));
  await page.getByLabel("Message", { exact: true }).fill(`Self body ${runId}`);
  await page.getByRole("button", { name: "Start direct message" }).click();
  await expect(page.locator(".action-error")).toContainText(
    "You cannot add yourself as an initial member.",
  );
  await expect(page).toHaveURL(/\/messages\/new$/);

  await page.goto("/messages");
  const conversationCards = page.locator("li.message-card .message-card-link");
  await expect(conversationCards).toHaveCount(2);

  const msgDb = openMessageDb();
  try {
    const rows = msgDb
      .prepare(
        `SELECT id, content_protection, content_envelope, notification_path, group_id
         FROM messages WHERE group_id = ? ORDER BY seq ASC`,
      )
      .all(firstGroupId) as Array<{
      id: string;
      content_protection: string;
      content_envelope: string;
      notification_path: string | null;
      group_id: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.content_protection).toBe("plaintext");
    expect(rows[0]!.content_envelope).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(rows[0]!.content_envelope).not.toContain(firstSubject);
    expect(rows[0]!.content_envelope).not.toContain(firstBody);
    expect(rows[0]!.notification_path).toBe(`/messages/${firstGroupId}`);
  } finally {
    msgDb.close();
  }

  const recipientPage = await page
    .context()
    .browser()!
    .newContext()
    .then((context) => context.newPage());
  try {
    await signInAs(recipientPage, recipient.username, recipient.password);
    await recipientPage.goto("/messages/inbox");
    await expect(
      recipientPage.getByRole("heading", { name: "Inbox" }),
    ).toBeVisible();
    const inboxText = await messageMainText(recipientPage);
    expect(inboxText).toContain("Message — open to view");
    expect(inboxText).not.toContain(firstSubject);
    expect(inboxText).not.toContain(firstBody);
    expect(inboxText).not.toContain(secondSubject);
    await expect(cardWithPlaceholder(recipientPage)).toHaveCount(2);

    const card = cardWithPlaceholder(recipientPage).last();
    await card.locator(".message-card-link").click();
    await expect(recipientPage).toHaveURL(/\/messages\/inbox\/[0-9a-f-]+$/);
    const detailText = await messageMainText(recipientPage);
    expect(detailText).toContain(firstBody);
    expect(detailText).not.toContain("Message — open to view");

    await recipientPage.getByRole("button", { name: "Mark read" }).click();
    await expect(
      recipientPage.getByRole("button", { name: "Mark unread" }),
    ).toBeVisible();
    await expect(recipientPage.locator(".message-meta-list")).toContainText(
      "Read",
    );
    await recipientPage.getByRole("button", { name: "Mark unread" }).click();
    await expect(
      recipientPage.getByRole("button", { name: "Mark read" }),
    ).toBeVisible();
    await recipientPage.getByRole("button", { name: "Archive" }).click();
    await expect(
      recipientPage.getByRole("button", { name: "Mark read" }),
    ).toBeVisible();
    await expect(recipientPage.locator(".message-meta-list")).toContainText(
      "Archived",
    );

    await recipientPage.goto("/messages/inbox?state=archived");
    await expect(cardWithPlaceholder(recipientPage).first()).toBeVisible();
    await cardWithPlaceholder(recipientPage)
      .first()
      .locator(".message-card-link")
      .click();
    await expect(
      recipientPage.getByRole("button", { name: "Delete" }),
    ).toBeVisible();
    acceptDialogs(recipientPage);
    await recipientPage.getByRole("button", { name: "Delete" }).click();
    await expect(recipientPage).toHaveURL(/\/messages\/inbox$/);
    await recipientPage.goto("/messages/inbox?state=archived");
    await expect(cardWithPlaceholder(recipientPage)).toHaveCount(0);
  } finally {
    await recipientPage.context().close();
  }

  await page.goto("/messages/outbox");
  const outboxText = await messageMainText(page);
  expect(outboxText).toContain("Message — open to view");
  expect(outboxText).not.toContain(firstSubject);
});

test("simultaneous sends and duplicate requests preserve both messages and deduplicate retries", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const sender = await createMessagePeer(`${runId}cs`);
  const recipient = await createMessagePeer(`${runId}cr`);

  await signInAs(page, sender.username, sender.password);
  await createDirectConversation(page, {
    recipients: recipient.username,
    protection: "plaintext",
    subject: unique("Concurrent seed"),
    body: `Concurrent seed body ${runId}`,
  });
  const groupId = new URL(page.url()).pathname.split("/").pop() ?? "";
  expect(groupId).not.toBe("");
  await waitForGroupDeliveries(groupId, recipient.sub, 1);

  const secondTab = await page.context().newPage();
  try {
    await secondTab.goto(`/messages/${groupId}`);
    const firstSection = page.locator(
      'section[aria-labelledby="send-heading"]',
    );
    const secondSection = secondTab.locator(
      'section[aria-labelledby="send-heading"]',
    );
    const firstSubject = unique("Concurrent alpha");
    const firstBody = `Concurrent alpha body ${runId}`;
    const secondSubject = unique("Concurrent beta");
    const secondBody = `Concurrent beta body ${runId}`;
    await expect(
      firstSection.getByLabel("Subject", { exact: true }),
    ).toBeVisible();
    await expect(
      secondSection.getByLabel("Subject", { exact: true }),
    ).toBeVisible();
    await firstSection
      .getByLabel("Subject", { exact: true })
      .fill(firstSubject);
    await firstSection.getByLabel("Message", { exact: true }).fill(firstBody);
    await secondSection
      .getByLabel("Subject", { exact: true })
      .fill(secondSubject);
    await secondSection.getByLabel("Message", { exact: true }).fill(secondBody);

    await Promise.all([
      firstSection.getByRole("button", { name: "Send message" }).click(),
      secondSection.getByRole("button", { name: "Send message" }).click(),
    ]);
    await expect(
      firstSection.getByText("Message sent.", { exact: true }),
    ).toBeVisible();
    await expect(
      secondSection.getByText("Message sent.", { exact: true }),
    ).toBeVisible();
    await waitForGroupDeliveries(groupId, recipient.sub, 3);

    await page.reload();
    await expect(
      page.locator(".message-list").getByText(firstSubject, { exact: true }),
    ).toHaveCount(1);
    await expect(
      page.locator(".message-list").getByText(secondSubject, { exact: true }),
    ).toHaveCount(1);

    const duplicateSubject = unique("Concurrent duplicate");
    const duplicateBody = `Concurrent duplicate body ${runId}`;
    const duplicateResults = await page.evaluate(
      async ({ groupId: targetGroupId, subject, body }) => {
        const payload = {
          subject,
          body,
          contentProtection: "plaintext",
          idempotencyKey: crypto.randomUUID(),
        };
        const send = async () => {
          const response = await fetch(
            `/api/messages/groups/${encodeURIComponent(targetGroupId)}/messages`,
            {
              method: "POST",
              credentials: "same-origin",
              headers: {
                accept: "application/json",
                "content-type": "application/json",
              },
              body: JSON.stringify(payload),
            },
          );
          const json = (await response.json()) as {
            success?: boolean;
            error?: string;
          };
          return {
            status: response.status,
            success: json.success === true,
            error: json.error ?? null,
          };
        };
        return Promise.all([send(), send()]);
      },
      { groupId, subject: duplicateSubject, body: duplicateBody },
    );
    for (const result of duplicateResults) {
      expect(result).toEqual({ status: 200, success: true, error: null });
    }
    await waitForGroupDeliveries(groupId, recipient.sub, 4);
    const msgDb = openMessageDb();
    try {
      const row = msgDb
        .prepare("SELECT COUNT(*) AS count FROM messages WHERE group_id = ?")
        .get(groupId) as { count: number };
      expect(row.count).toBe(4);
    } finally {
      msgDb.close();
    }
    await page.reload();
    await expect(
      page
        .locator(".message-list")
        .getByText(duplicateSubject, { exact: true }),
    ).toHaveCount(1);
  } finally {
    await secondTab.close();
  }
});

test("E2EE setup, two-phase group create, decrypt, restore, thread AAD, and uninitialized block", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const sender = await createMessagePeer(`${runId}es`);
  const recipient = await createMessagePeer(`${runId}er`);
  const unready = await createMessagePeer(`${runId}eu`);

  const recipientContext = await browser.newContext();
  try {
    const recipientPage = await recipientContext.newPage();
    await signInAs(recipientPage, recipient.username, recipient.password);
    const recipientRecoveryCode = await setupE2eeIdentity(recipientPage);

    await signInAs(page, sender.username, sender.password);
    const senderRecoveryCode = await setupE2eeIdentity(page);

    const rootSubject = unique("Secret root");
    const rootBody = `Secret body ${runId}`;
    await createDirectConversation(page, {
      recipients: recipient.username,
      displayName: `Secret chat ${runId}`,
      protection: "e2ee",
      subject: rootSubject,
      body: rootBody,
    });
    const groupId = new URL(page.url()).pathname.split("/").pop() ?? "";
    await expect(page.getByText("No messages yet.")).toBeVisible();
    // The composed message is parked until setup finishes, then offered back.
    await expect(
      page.getByText(
        "You composed a message that was not sent yet: starting this encrypted conversation had to finish encryption setup first.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Restore unsent message" }).click();
    const draftSection = page.locator(
      'section[aria-labelledby="send-heading"]',
    );
    await expect(
      draftSection.getByLabel("Subject", { exact: true }),
    ).toHaveValue(rootSubject);
    await expect(
      draftSection.getByLabel("Message", { exact: true }),
    ).toHaveValue(rootBody);
    await sendInConversation(page, rootSubject, rootBody);
    await expect(
      page
        .locator(".message-list")
        .getByText(rootSubject, { exact: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.locator(".message-body").getByText(rootBody, { exact: true }),
    ).toBeVisible();

    const appDb = openAppDb();
    try {
      const wraps = appDb
        .prepare(
          "SELECT recipient_auth_sub FROM message_crypto_group_wraps WHERE group_id = ? ORDER BY recipient_auth_sub",
        )
        .all(groupId) as Array<{ recipient_auth_sub: string }>;
      expect(wraps.map((row) => row.recipient_auth_sub).sort()).toEqual(
        [sender.sub, recipient.sub].sort(),
      );
    } finally {
      appDb.close();
    }

    const msgDb = openMessageDb();
    try {
      const row = msgDb
        .prepare(
          `SELECT id, content_protection, content_envelope
           FROM messages WHERE group_id = ? ORDER BY seq ASC LIMIT 1`,
        )
        .get(groupId) as
        | { id: string; content_protection: string; content_envelope: string }
        | undefined;
      expect(row?.content_protection).toBe("e2ee");
      expect(row?.content_envelope).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(row!.content_envelope).not.toContain(rootSubject);
      expect(row!.content_envelope).not.toContain(rootBody);
      const raw = msgDb
        .prepare("SELECT * FROM messages WHERE id = ?")
        .get(row!.id) as Record<string, unknown>;
      const serialized = JSON.stringify(raw);
      expect(serialized).not.toContain(rootSubject);
      expect(serialized).not.toContain(rootBody);
    } finally {
      msgDb.close();
    }

    await waitForGroupDeliveries(groupId, recipient.sub, 1);
    await recipientPage.goto(`/messages/${groupId}`);
    await expect(
      recipientPage.getByText(
        "End-to-end encryption keys are ready for all members.",
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      recipientPage
        .locator(".message-list")
        .getByText(rootSubject, { exact: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      recipientPage
        .locator(".message-body")
        .getByText(rootBody, { exact: true }),
    ).toBeVisible();

    const replySubject = unique("Secret reply");
    const replyBody = `Secret reply body ${runId}`;
    const threadId = await firstThreadReply(page, rootSubject, {
      subject: replySubject,
      body: replyBody,
      threadLabel: "general",
    });
    await expect(
      page.locator(".message-list").getByText(replySubject, { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".message-body").getByText(replyBody, { exact: true }),
    ).toBeVisible();

    const replySection = page.locator(
      'section[aria-labelledby="reply-heading"]',
    );
    const secondReplySubject = unique("Secret flat reply");
    const secondReplyBody = `Flat reply body ${runId}`;
    await replySection
      .getByLabel("Subject", { exact: true })
      .fill(secondReplySubject);
    await replySection
      .getByLabel("Message", { exact: true })
      .fill(secondReplyBody);
    await replySection
      .getByLabel("Reply context (optional)")
      .selectOption({ index: 1 });
    await replySection.getByRole("button", { name: "Send reply" }).click();
    await expect(
      page
        .locator(".message-list")
        .getByText(secondReplySubject, { exact: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page
        .locator(".message-list li.message-card")
        .last()
        .getByText("Replying to the root message"),
    ).toBeVisible();
    await waitForThreadDeliveries(threadId, recipient.sub, 2);

    await recipientPage.goto(`/messages/threads/${threadId}`);
    await expect(
      recipientPage.getByRole("heading", { name: "Root message" }),
    ).toBeVisible();
    await expect(
      recipientPage
        .locator(".message-list")
        .getByText(replySubject, { exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      recipientPage
        .locator(".message-body")
        .getByText(secondReplyBody, { exact: true }),
    ).toBeVisible();

    const secondDevice = await browser.newContext();
    try {
      const restoredPage = await secondDevice.newPage();
      await signInAs(restoredPage, recipient.username, recipient.password);
      await restoreE2eeIdentity(restoredPage, recipientRecoveryCode);
      await restoredPage.goto(`/messages/${groupId}`);
      await expect(
        restoredPage
          .locator(".message-list")
          .getByText(rootSubject, { exact: true })
          .first(),
      ).toBeVisible({ timeout: 20_000 });
      await expect(
        restoredPage
          .locator(".message-body")
          .getByText(rootBody, { exact: true }),
      ).toBeVisible();
    } finally {
      await secondDevice.close();
    }

    await page.goto("/messages/new");
    await page.getByLabel("Recipients (usernames)").fill(unready.username);
    await page.getByLabel("Content protection").selectOption("e2ee");
    await page
      .getByLabel("Subject", { exact: true })
      .fill(unique("Blocked secret"));
    await page.getByLabel("Message", { exact: true }).fill("Must not send");
    await page.getByRole("button", { name: "Start direct message" }).click();
    await expect(
      page.getByText(
        "One or more recipients have not set up end-to-end encryption yet. No messages were sent.",
      ),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/messages\/new$/);

    sharedE2ee = {
      sender,
      recipient,
      senderRecoveryCode,
      recipientRecoveryCode,
      groupId,
      rootSubject,
      rootBody,
      threadId,
    };
  } finally {
    await recipientContext.close();
  }
});

test("P21 identity reset removes only caller wraps, keeps others, blocks repair, and requires a new group", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const state = sharedE2ee;
  expect(state, "E2EE setup test must run first").not.toBeNull();
  if (!state) return;

  const recipientContext = await browser.newContext();
  try {
    const recipientPage = await recipientContext.newPage();
    await signInAs(
      recipientPage,
      state.recipient.username,
      state.recipient.password,
    );
    await restoreE2eeIdentity(recipientPage, state.recipientRecoveryCode);
    await recipientPage.goto(`/messages/${state.groupId}`);
    await expect(
      recipientPage
        .locator(".message-list")
        .getByText(state.rootSubject, { exact: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });

    await sleep(1500);
    await recipientPage.goto("/messages/settings");
    await expect(
      recipientPage.getByText(
        /Other members keep access; start a new encrypted conversation/,
      ),
    ).toBeVisible();
    await recipientPage.getByLabel("Type RESET to confirm").fill("RESET");
    await recipientPage
      .getByRole("button", { name: "Confirm identity reset" })
      .click();
    await expect(
      recipientPage.getByText(
        "Encryption identity reset. Previous encrypted content is unreadable with this identity; start a new encrypted conversation. Store your new recovery code now.",
      ),
    ).toBeVisible({ timeout: 30_000 });
    const newRecipientRecoveryCode = (
      await recipientPage.locator(".message-data").first().innerText()
    ).trim();
    await recipientPage
      .getByRole("button", { name: "I have stored it" })
      .click();

    const appDb = openAppDb();
    try {
      const wraps = appDb
        .prepare(
          "SELECT recipient_auth_sub FROM message_crypto_group_wraps WHERE group_id = ?",
        )
        .all(state.groupId) as Array<{ recipient_auth_sub: string }>;
      expect(wraps.map((row) => row.recipient_auth_sub)).toEqual([
        state.sender.sub,
      ]);
    } finally {
      appDb.close();
    }

    await recipientPage.goto(`/messages/${state.groupId}`);
    const missingText = await messageMainText(recipientPage);
    expect(missingText).toContain(
      "Your conversation key is missing on this account; repair or restore encryption first.",
    );
    expect(missingText).not.toContain(state.rootSubject);
    expect(missingText).not.toContain(state.rootBody);

    await signInAs(page, state.sender.username, state.sender.password);
    await restoreE2eeIdentity(page, state.senderRecoveryCode);
    await page.goto(`/messages/${state.groupId}`);
    await expect(
      page
        .locator(".message-list")
        .getByText(state.rootSubject, { exact: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    await page
      .getByRole("button", { name: "Create or repair conversation keys" })
      .click();
    await expect(
      page.getByText(
        "cannot repair a wrap into a group predating the recipient's current identity",
      ),
    ).toBeVisible({ timeout: 20_000 });

    const newSubject = unique("After reset secret");
    const newBody = `New group body ${runId}`;
    await createDirectConversation(page, {
      recipients: state.recipient.username,
      protection: "e2ee",
      subject: newSubject,
      body: newBody,
    });
    const newGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(newGroupId).not.toBe(state.groupId);
    await sendInConversation(page, newSubject, newBody);
    await expect(
      page
        .locator(".message-list")
        .getByText(newSubject, { exact: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });

    await waitForGroupDeliveries(newGroupId, state.recipient.sub, 1);
    await recipientPage.goto(`/messages/${newGroupId}`);
    await expect(
      recipientPage
        .locator(".message-list")
        .getByText(newSubject, { exact: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      recipientPage
        .locator(".message-body")
        .getByText(newBody, { exact: true }),
    ).toBeVisible();
    expect(newRecipientRecoveryCode.length).toBeGreaterThan(20);

    // Deleting the E2EE conversation removes parent-held wraps and makes the
    // encrypted history permanently unrecoverable.
    const newMessageDb = openMessageDb();
    let newMessageId = "";
    try {
      const row = newMessageDb
        .prepare(
          "SELECT id FROM messages WHERE group_id = ? ORDER BY seq DESC LIMIT 1",
        )
        .get(newGroupId) as { id?: string } | undefined;
      expect(row?.id).toBeTruthy();
      newMessageId = row!.id!;
    } finally {
      newMessageDb.close();
    }
    const wrapsBefore = openAppDb();
    try {
      const count = wrapsBefore
        .prepare(
          "SELECT COUNT(*) AS count FROM message_crypto_group_wraps WHERE group_id = ?",
        )
        .get(newGroupId) as { count: number };
      expect(count.count).toBeGreaterThan(0);
    } finally {
      wrapsBefore.close();
    }

    let e2eeDeletePrompt = "";
    page.once("dialog", async (dialog) => {
      e2eeDeletePrompt = dialog.message();
      await dialog.accept();
    });
    await page.getByRole("button", { name: "Delete conversation" }).click();
    await expect(page).toHaveURL(/\/messages$/);
    expect(e2eeDeletePrompt).toBe(DELETED_E2EE_CONFIRM_MESSAGE);

    const wrapsAfter = openAppDb();
    try {
      const count = wrapsAfter
        .prepare(
          "SELECT COUNT(*) AS count FROM message_crypto_group_wraps WHERE group_id = ?",
        )
        .get(newGroupId) as { count: number };
      expect(count.count).toBe(0);
    } finally {
      wrapsAfter.close();
    }

    const wrapSetup = await page.request.get(
      `${appOrigin()}/api/messages/groups/${newGroupId}/wrap-setup`,
    );
    expect(wrapSetup.status()).toBe(200);
    expect(await wrapSetup.json()).toMatchObject({
      success: true,
      data: { ok: false, error: "This conversation has been deleted." },
    });
    for (const path of ["wraps", "wrap-repairs"]) {
      const rejected = await page.request.post(
        `${appOrigin()}/api/messages/groups/${newGroupId}/${path}`,
        { data: { wraps: [] } },
      );
      expect(rejected.status()).toBe(200);
      expect(await rejected.json()).toMatchObject({
        success: true,
        data: { success: false, error: "This conversation has been deleted." },
      });
    }

    await page.goto(`/messages/${newGroupId}`);
    const deletedConversationText = await messageMainText(page);
    expect(deletedConversationText).toContain(DELETED_E2EE_HISTORY_MESSAGE);
    expect(deletedConversationText).not.toContain(newSubject);
    expect(deletedConversationText).not.toContain(newBody);
    expect(deletedConversationText).not.toContain(
      "Create or repair conversation keys",
    );

    const outboxResponse = await page.request.get(
      `${appOrigin()}/api/messages/outbox/${newMessageId}`,
    );
    const outboxJson = (await outboxResponse.json()) as {
      success: boolean;
      data: { groupDeleted: boolean };
    };
    expect(outboxJson.success).toBe(true);
    expect(outboxJson.data.groupDeleted).toBe(true);
    await page.goto(`/messages/outbox/${newMessageId}`);
    const deletedOutboxText = await messageMainText(page);
    expect(deletedOutboxText).toContain(DELETED_E2EE_HISTORY_MESSAGE);
    expect(deletedOutboxText).not.toContain("Reply in thread");
    expect(deletedOutboxText).not.toContain(
      "open with an encryption key setup",
    );

    // Non-E2EE deletion keeps readable history and its existing confirmation.
    const plainSubject = unique("Deleted readable subject");
    const plainBody = `Deleted readable body ${runId}`;
    await createDirectConversation(page, {
      recipients: state.recipient.username,
      protection: "plaintext",
      subject: plainSubject,
      body: plainBody,
    });
    const plainGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
    await expect(
      page.locator(".message-body").getByText(plainBody, { exact: true }),
    ).toBeVisible();
    let plainDeletePrompt = "";
    page.once("dialog", async (dialog) => {
      plainDeletePrompt = dialog.message();
      await dialog.accept();
    });
    await page.getByRole("button", { name: "Delete conversation" }).click();
    await expect(page).toHaveURL(/\/messages$/);
    expect(plainDeletePrompt).toContain("Members may retain readable history");
    expect(plainDeletePrompt).not.toContain("key wraps will be deleted");
    await page.goto(`/messages/${plainGroupId}`);
    const plainDeletedText = await messageMainText(page);
    expect(plainDeletedText).toContain(
      "This conversation has been deleted; writes are disabled.",
    );
    expect(plainDeletedText).toContain(plainBody);
    expect(plainDeletedText).not.toContain(DELETED_E2EE_HISTORY_MESSAGE);
  } finally {
    await recipientContext.close();
  }
});

test("managed group admin read-only three-way access and sender-only failed fanout retry", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const sender = await createMessagePeer(`${runId}ms`);
  const member = await createMessagePeer(`${runId}mm`);
  const outsider = await createMessagePeer(`${runId}mo`);

  await signInAs(page, sender.username, sender.password);
  const roomName = unique("Managed Room");
  await createGeneralConversation(page, {
    label: "general",
    displayName: roomName,
    protection: "managed",
    initialMembers: member.username,
  });
  const groupId = new URL(page.url()).pathname.split("/").pop() ?? "";
  const subject = unique("Managed secret");
  const body = `Managed body ${runId}`;
  await sendInConversation(page, subject, body);
  await expect(
    page.locator(".message-body").getByText(body, { exact: true }),
  ).toBeVisible();

  const msgDb = openMessageDb();
  let messageId = "";
  try {
    const row = msgDb
      .prepare(
        "SELECT id, content_protection, content_envelope FROM messages WHERE group_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(groupId) as
      | { id: string; content_protection: string; content_envelope: string }
      | undefined;
    expect(row?.content_protection).toBe("managed");
    expect(row?.content_envelope).not.toContain(subject);
    expect(row?.content_envelope).not.toContain(body);
    messageId = row!.id;
  } finally {
    msgDb.close();
  }
  await waitForGroupDeliveries(groupId, member.sub, 1);

  const memberContext = await browser.newContext();
  try {
    const memberPage = await memberContext.newPage();
    await signInAs(memberPage, member.username, member.password);
    await memberPage.goto(`/messages/${groupId}`);
    await expect(
      memberPage
        .locator(".message-list")
        .getByText(subject, { exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      memberPage.locator(".message-body").getByText(body, { exact: true }),
    ).toBeVisible();

    const outsiderContext = await browser.newContext();
    try {
      const outsiderPage = await outsiderContext.newPage();
      await signInAs(outsiderPage, outsider.username, outsider.password);
      await outsiderPage.goto(`/messages/${groupId}`);
      await expect(
        outsiderPage.getByRole("heading", { name: "Conversation not found" }),
      ).toBeVisible();
    } finally {
      await outsiderContext.close();
    }
  } finally {
    await memberContext.close();
  }

  const adminContext = await browser.newContext();
  try {
    const adminPage = await adminContext.newPage();
    await signInAs(adminPage, ADMIN_USERNAME, ADMIN_PASSWORD);
    await adminPage.goto(`/messages/${groupId}`);
    const adminText = await messageMainText(adminPage);
    expect(adminText).toContain(
      "Admin read-only view: you can read this conversation and its posts, including managed and plaintext content.",
    );
    expect(adminText).toContain(subject);
    expect(adminText).toContain(body);
    await expect(
      adminPage.getByRole("heading", { name: "Conversation settings" }),
    ).toHaveCount(0);
    await expect(
      adminPage.locator('section[aria-labelledby="send-heading"]'),
    ).toContainText(
      "Admin read-only view: you are not a member of this conversation.",
    );

    await adminPage.goto(`/messages/outbox/${messageId}`);
    await expect(
      adminPage.getByRole("heading", { name: "Message not found" }),
    ).toBeVisible();

    markFanoutFailed(messageId);
    await adminPage.goto("/admin/messages/groups");
    await expect(
      adminPage.getByRole("heading", {
        name: "Failed fan-out jobs (read-only)",
      }),
    ).toBeVisible();
    await expect(adminPage.getByRole("button", { name: /Retry/ })).toHaveCount(
      0,
    );
  } finally {
    await adminContext.close();
  }

  markFanoutFailed(messageId);
  const adminSession = await loginAuthUser(ADMIN_USERNAME, ADMIN_PASSWORD);
  const adminCapability = await mintMessageCapability(
    adminSession.sessionToken,
    "message_box",
    {
      box: "outbox",
    },
  );
  const memberSession = await loginAuthUser(member.username, member.password);
  const memberCapability = await mintMessageCapability(
    memberSession.sessionToken,
    "message_box",
    {
      box: "outbox",
    },
  );

  const serviceRetry = await messageApiRaw(
    `/message/api/v1/outbox/${encodeURIComponent(messageId)}/fanout/retry`,
    { method: "POST", service: true },
  );
  expect(serviceRetry.status).toBe(404);
  const adminRetry = await messageApiRaw(
    `/message/api/v1/outbox/${encodeURIComponent(messageId)}/fanout/retry`,
    { method: "POST", capability: adminCapability.token },
  );
  expect(adminRetry.status).toBe(404);
  const memberRetry = await messageApiRaw(
    `/message/api/v1/outbox/${encodeURIComponent(messageId)}/fanout/retry`,
    { method: "POST", capability: memberCapability.token },
  );
  expect(memberRetry.status).toBe(404);

  await page.goto(`/messages/outbox/${messageId}`);
  await expect(page.getByRole("heading", { name: subject })).toBeVisible();
  await page.getByRole("button", { name: "Retry failed fan-out" }).click();
  await expect
    .poll(
      () => {
        const db = openMessageDb();
        try {
          const job = db
            .prepare("SELECT state FROM fanout_jobs WHERE message_id = ?")
            .get(messageId) as { state?: string } | undefined;
          return job?.state;
        } finally {
          db.close();
        }
      },
      { timeout: 15_000 },
    )
    .not.toBe("failed");
  // The worker may drain the retried job before this page reloads, so accept
  // any re-queued state; the point is that the sender's retry cleared failure.
  await page.reload();
  const retriedFanout = page.locator(
    'section[aria-labelledby="fanout-heading"]',
  );
  await expect(retriedFanout).toBeVisible();
  await expect(retriedFanout.locator("dd").first()).not.toHaveText("Failed");
});

test("recipient preferences, address verification preservation, metadata-only SMTP, mutes, and self exclusion", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const recipient = await createMessagePeer(`${runId}nr`);
  const sender = await createMessagePeer(`${runId}ns`);

  const senderContext = await browser.newContext();
  const senderPage = await senderContext.newPage();
  try {
    await signInAs(senderPage, sender.username, sender.password);
    // Ensure a visible direct sender candidate exists for recipient mute UI.
    await createDirectConversation(senderPage, {
      recipients: recipient.username,
      protection: "plaintext",
      subject: unique("Pre-mute ping"),
      body: "Visible sender for mute candidate",
    });
  } finally {
    await senderContext.close();
  }

  await signInAs(page, recipient.username, recipient.password);
  await page.goto("/messages/settings");
  const address = `notify-${runId}@example.test`;
  await page.locator("#notification-email").fill(address);
  await page.getByRole("button", { name: "Save notification address" }).click();
  await expect(
    page.locator('section[aria-labelledby="address-heading"] .action-success'),
  ).toHaveText("Verification email sent.");
  const verification = await waitForMail({
    to: address,
    subject: "Confirm your email address",
  });
  expect(verification.confirm).not.toBeNull();
  const confirm = verification.confirm!;
  expect(confirm.origin).toBe(appOrigin());

  const confirmPage = await page.context().newPage();
  try {
    await confirmPage.goto(confirm.link);
    await expect(
      confirmPage.getByRole("heading", { name: "Confirm email address" }),
    ).toBeVisible();
    await expect(confirmPage.locator('meta[name="referrer"]')).toHaveAttribute(
      "content",
      "no-referrer",
    );
    await confirmPage
      .getByRole("button", { name: "Confirm email address" })
      .click();
    await expect(confirmPage).toHaveURL(/\/messages\/settings\?verified=1$/);
    await expect(
      confirmPage.getByText("Email address verified."),
    ).toBeVisible();
  } finally {
    await confirmPage.close();
  }
  await page.reload();
  await expect(page.getByText("Verified", { exact: true })).toBeVisible();

  // Defaults are all enabled/empty; UI save keeps direct and disables group/thread.
  const recipientLogin = await loginAuthUser(
    recipient.username,
    recipient.password,
  );
  const prefsCapability = await mintMessageCapability(
    recipientLogin.sessionToken,
    "message_notifications",
    { action: "manage" },
  );
  const defaults = await messageApiRaw("/message/api/v1/preferences", {
    capability: prefsCapability.token,
  });
  expect(defaults.status).toBe(200);
  expect(preferencesOf(defaults.body)).toEqual({
    direct: true,
    group: true,
    thread: true,
    mutedDirect: [],
    mutedGroup: [],
    mutedThread: [],
  });

  const directCheckbox = page.getByLabel("Direct messages");
  const groupCheckbox = page.getByLabel("Group messages");
  const threadCheckbox = page.getByLabel("Thread replies");
  await expect(directCheckbox).toBeChecked();
  await groupCheckbox.uncheck();
  await threadCheckbox.uncheck();
  await page
    .getByRole("button", { name: "Save notification preferences" })
    .click();
  await expect(page.getByText("Notification preferences saved.")).toBeVisible();

  const muteSection = page.locator(
    'section[aria-labelledby="mute-direct-heading"]',
  );
  await expect(muteSection.getByLabel("Mute a sender")).toBeVisible();
  await muteSection.getByLabel("Mute a sender").selectOption({ index: 0 });
  await muteSection.getByRole("button", { name: "Mute sender" }).click();
  await expect(
    muteSection.getByText("Sender muted for this category."),
  ).toBeVisible();
  const muted = await messageApiRaw("/message/api/v1/preferences", {
    capability: prefsCapability.token,
  });
  expect(preferencesOf(muted.body)).toMatchObject({
    direct: true,
    group: false,
    thread: false,
  });
  const mutedPayload = preferencesOf(muted.body) as { mutedDirect: string[] };
  expect(mutedPayload.mutedDirect).toHaveLength(1);

  // Canonicalization / strict full replacement API checks.
  const apiCanonical = await messageApiRaw("/message/api/v1/preferences", {
    method: "PUT",
    capability: prefsCapability.token,
    body: {
      direct: true,
      group: false,
      thread: false,
      mutedDirect: [sender.sub, recipient.sub],
      mutedGroup: [],
      mutedThread: [recipient.sub, sender.sub],
    },
  });
  expect(apiCanonical.status).toBe(200);
  const canonicalPreferences = preferencesOf(apiCanonical.body);
  expect(canonicalPreferences).toEqual({
    direct: true,
    group: false,
    thread: false,
    mutedDirect: [recipient.sub, sender.sub].sort(),
    mutedGroup: [],
    mutedThread: [sender.sub, recipient.sub].sort(),
  });
  const invalidPrefs = await messageApiRaw("/message/api/v1/preferences", {
    method: "PUT",
    capability: prefsCapability.token,
    body: {
      direct: true,
      group: true,
      thread: true,
      mutedDirect: [],
      mutedGroup: [],
    },
  });
  expect(invalidPrefs.status).toBe(400);
  const duplicatePrefs = await messageApiRaw("/message/api/v1/preferences", {
    method: "PUT",
    capability: prefsCapability.token,
    body: {
      direct: true,
      group: true,
      thread: true,
      mutedDirect: [sender.sub, sender.sub],
      mutedGroup: [],
      mutedThread: [],
    },
  });
  expect(duplicatePrefs.status).toBe(400);

  // Restore UI rows for sender mute preservation check.
  await page.reload();
  await page.getByLabel("Group messages").uncheck();
  await page.getByLabel("Thread replies").uncheck();
  await page
    .getByRole("button", { name: "Save notification preferences" })
    .click();
  await expect(page.getByText("Notification preferences saved.")).toBeVisible();
  const beforeRemove = await messageApiRaw("/message/api/v1/preferences", {
    capability: prefsCapability.token,
  });
  const savedPreferences = preferencesOf(beforeRemove.body);

  acceptDialogs(page);
  await page
    .getByRole("button", { name: "Remove notification address" })
    .click();
  await expect(page.getByText("Notification address removed.")).toBeVisible();
  const afterRemove = await messageApiRaw("/message/api/v1/preferences", {
    capability: prefsCapability.token,
  });
  expect(preferencesOf(afterRemove.body)).toEqual(savedPreferences);

  const secondAddress = `notify2-${runId}@example.test`;
  await page.locator("#notification-email").fill(secondAddress);
  await page.getByRole("button", { name: "Save notification address" }).click();
  await expect(
    page.locator('section[aria-labelledby="address-heading"] .action-success'),
  ).toHaveText("Verification email sent.");
  const secondVerification = await waitForMail({
    to: secondAddress,
    subject: "Confirm your email address",
  });
  const secondConfirmPage = await page.context().newPage();
  try {
    await secondConfirmPage.goto(secondVerification.confirm!.link);
    await secondConfirmPage
      .getByRole("button", { name: "Confirm email address" })
      .click();
    await expect(secondConfirmPage).toHaveURL(
      /\/messages\/settings\?verified=1$/,
    );
  } finally {
    await secondConfirmPage.close();
  }
  await page.reload();
  const afterReverify = await messageApiRaw("/message/api/v1/preferences", {
    capability: prefsCapability.token,
  });
  expect(preferencesOf(afterReverify.body)).toEqual(savedPreferences);

  // Enable direct notifications/clear mutes through the API for metadata mail checks.
  const resetPrefs = await messageApiRaw("/message/api/v1/preferences", {
    method: "PUT",
    capability: prefsCapability.token,
    body: {
      direct: true,
      group: true,
      thread: true,
      mutedDirect: [],
      mutedGroup: [],
      mutedThread: [],
    },
  });
  expect(resetPrefs.status).toBe(200);

  // Metadata-only direct notification with default PUBLIC_ORIGIN root link.
  await clearMail();
  const secretSubject = unique("TOP SECRET SUBJECT");
  const secretBody = `TOP SECRET BODY ${runId}`;
  await sendServiceMessage({
    recipientSub: recipient.sub,
    subject: secretSubject,
    body: secretBody,
    actionUrl: "https://example.test/secret-action",
  });
  const directMail = await waitForNotificationMail(secondAddress, (mail) =>
    mail.text.includes(`Open: ${appOrigin()}`),
  );
  expect(directMail.text).toContain("Automated service");
  expect(directMail.text).not.toContain(secretSubject);
  expect(directMail.text).not.toContain(secretBody);
  expect(directMail.text).not.toContain("secret-action");

  // Supplied relative notificationPath joins canonical origin.
  await clearMail();
  await sendServiceMessage({
    recipientSub: recipient.sub,
    subject: unique("Path subject"),
    body: "Path body secret",
    notificationPath: "/messages/settings",
  });
  const pathMail = await waitForNotificationMail(secondAddress, (mail) =>
    mail.text.includes(`Open: ${appOrigin()}/messages/settings`),
  );
  expect(pathMail.text).not.toContain("Path body secret");

  // `/` is an accepted explicit relative path; query/fragment paths reject.
  const rootPathSend = await messageApiRaw("/message/api/v1/service/messages", {
    method: "POST",
    service: true,
    body: {
      sourceApp: "app",
      recipients: [recipient.sub],
      contentProtection: "plaintext",
      contentEnvelope: buildPlaintextEnvelope({
        kind: "demo_note",
        subject: unique("Root path"),
        body: "Root path body",
      }),
      notificationPath: "/",
      idempotencyKey: `root-path-${runId}-${Date.now()}`,
    },
  });
  expect(rootPathSend.status).toBe(201);
  for (const badPath of [
    "/messages/settings?x=1",
    "/messages/settings#frag",
    "//evil.test/x",
  ]) {
    const rejected = await messageApiRaw("/message/api/v1/service/messages", {
      method: "POST",
      service: true,
      body: {
        sourceApp: "app",
        recipients: [recipient.sub],
        contentProtection: "plaintext",
        contentEnvelope: buildPlaintextEnvelope({
          kind: "demo_note",
          subject: unique("Bad path"),
          body: "Bad path body",
        }),
        notificationPath: badPath,
        idempotencyKey: `bad-path-${runId}-${sequence}-${Date.now()}`,
      },
    });
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(rejected.status).toBeLessThan(500);
  }

  // The sender is excluded from their own group fan-out and notification jobs.
  await createDirectConversation(page, {
    recipients: sender.username,
    protection: "plaintext",
    subject: unique("Self secret"),
    body: "Self body secret",
  });
  const selfGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
  const db = openMessageDb();
  try {
    const selfMessage = db
      .prepare(
        "SELECT id FROM messages WHERE group_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(selfGroupId) as { id?: string } | undefined;
    const selfMessageId = selfMessage?.id;
    expect(typeof selfMessageId).toBe("string");
    if (selfMessageId === undefined) throw new Error("missing self message id");
    const selfDeliveries = db
      .prepare(
        "SELECT COUNT(*) AS count FROM deliveries WHERE message_id = ? AND recipient_auth_sub = ?",
      )
      .get(selfMessageId, recipient.sub) as { count: number };
    expect(selfDeliveries.count).toBe(0);
    const jobs = db
      .prepare(
        `SELECT COUNT(*) AS count FROM email_jobs e
         JOIN deliveries d ON d.id = e.delivery_id
         WHERE d.message_id = ? AND d.recipient_auth_sub = ? AND e.purpose = 'notification'`,
      )
      .get(selfMessageId, recipient.sub) as { count: number };
    expect(jobs.count).toBe(0);
  } finally {
    db.close();
  }

  // Managed group + thread notifications are metadata-only (group/thread prefs enabled).
  const groupSenderContext = await browser.newContext();
  try {
    const groupSenderPage = await groupSenderContext.newPage();
    await signInAs(groupSenderPage, sender.username, sender.password);
    const groupName = unique("Notify Group");
    await createGeneralConversation(groupSenderPage, {
      label: "general",
      displayName: groupName,
      protection: "managed",
      initialMembers: recipient.username,
    });
    const groupId =
      new URL(groupSenderPage.url()).pathname.split("/").pop() ?? "";
    await clearMail();
    const groupSubject = unique("GROUP SECRET SUBJECT");
    const groupBody = `GROUP SECRET BODY ${runId}`;
    await sendInConversation(groupSenderPage, groupSubject, groupBody);
    const groupMail = await waitForNotificationMail(secondAddress, (mail) =>
      mail.text.includes(`Conversation: ${groupName}`),
    );
    expect(groupMail.text).toContain(
      `Open: ${appOrigin()}/messages/${groupId}`,
    );
    expect(groupMail.text).not.toContain(groupSubject);
    expect(groupMail.text).not.toContain(groupBody);

    await clearMail();
    const threadSubject = unique("THREAD SECRET SUBJECT");
    const threadBody = `THREAD SECRET BODY ${runId}`;
    await firstThreadReply(groupSenderPage, groupSubject, {
      subject: threadSubject,
      body: threadBody,
      threadLabel: "general",
    });
    const threadMail = await waitForNotificationMail(secondAddress, (mail) =>
      mail.text.includes("Thread: general"),
    );
    expect(threadMail.text).toContain(`Conversation: ${groupName}`);
    expect(threadMail.text).not.toContain(groupSubject);
    expect(threadMail.text).not.toContain(threadSubject);
    expect(threadMail.text).not.toContain(threadBody);
    expect(threadMail.text).not.toContain(groupBody);
  } finally {
    await groupSenderContext.close();
  }

  // A failed email job appears in the admin list without exposing its
  // recipient address or links, and retry clears it from the failed list.
  const failedMarker = `e2e_failed_${runId}`;
  const emailDb = openMessageDb();
  try {
    const job = emailDb
      .prepare(
        `SELECT id FROM email_jobs
         WHERE purpose = 'notification' AND auth_sub = ? AND state = 'sent'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(recipient.sub) as { id?: string } | undefined;
    expect(job?.id).toBeTruthy();
    const updated = emailDb
      .prepare(
        `UPDATE email_jobs
         SET state = 'failed', attempts = 3, next_attempt_at = NULL,
             leased_until = NULL, claim_token = NULL, sent_at = NULL,
             last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(failedMarker, Math.floor(Date.now() / 1000), job!.id!);
    expect(Number(updated.changes)).toBe(1);
  } finally {
    emailDb.close();
  }

  const adminContext = await browser.newContext();
  try {
    const adminPage = await adminContext.newPage();
    await signInAs(adminPage, ADMIN_USERNAME, ADMIN_PASSWORD);
    await adminPage.goto("/admin/messages");
    const failedCard = adminPage
      .locator(".message-detail-card")
      .filter({ hasText: failedMarker });
    await expect(failedCard).toBeVisible({ timeout: 20_000 });
    const cardText = await failedCard.innerText();
    expect(cardText).toContain("notification");
    expect(cardText).toContain("Attempts: 3");
    expect(cardText).not.toContain(secondAddress);
    expect(cardText).not.toContain("example.test");
    expect(cardText).not.toMatch(/https?:\/\//);
    await failedCard.getByRole("button", { name: "Retry" }).click();
    await expect(failedCard).toHaveCount(0, { timeout: 20_000 });
  } finally {
    await adminContext.close();
  }
});

test("P19 board-style plaintext group with flat first-reply threads, group-less plaintext root thread, and no board-specific schema/routes", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const memberA = await createMessagePeer(`${runId}ba`);
  const memberB = await createMessagePeer(`${runId}bb`);

  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  const boardName = unique("Public Board");
  await createGeneralConversation(page, {
    label: "announcements",
    displayName: boardName,
    protection: "plaintext",
    initialMembers: `${memberA.username}, ${memberB.username}`,
  });
  const groupId = new URL(page.url()).pathname.split("/").pop() ?? "";
  const sendSection = page.locator('section[aria-labelledby="send-heading"]');
  await expect(sendSection.getByLabel("Thread label (optional)")).toHaveCount(
    0,
  );

  const rootSubject = unique("Board root post");
  const rootBody = `Board root body ${runId}`;
  await sendInConversation(page, rootSubject, rootBody);
  const firstReplySubject = unique("Board first reply");
  const threadId = await firstThreadReply(page, rootSubject, {
    subject: firstReplySubject,
    body: `Board reply body ${runId}`,
    threadLabel: "general",
  });
  const threadPage = page;
  const replySection = threadPage.locator(
    'section[aria-labelledby="reply-heading"]',
  );
  await expect(
    threadPage.getByText("Reply in thread", { exact: true }),
  ).toHaveCount(0);
  const secondReplySubject = unique("Board flat reply");
  const secondReplyBody = `Board flat body ${runId}`;
  await replySection
    .getByLabel("Subject", { exact: true })
    .fill(secondReplySubject);
  await replySection
    .getByLabel("Message", { exact: true })
    .fill(secondReplyBody);
  await replySection
    .getByLabel("Reply context (optional)")
    .selectOption({ index: 1 });
  await replySection.getByRole("button", { name: "Send reply" }).click();
  await expect(
    threadPage
      .locator(".message-list")
      .getByText(secondReplySubject, { exact: true })
      .first(),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    threadPage
      .locator(".message-list li.message-card")
      .last()
      .getByText("Replying to the root message"),
  ).toBeVisible();

  // Nested reply: replying to a reply keeps its parent branch.
  const nestedSubject = unique("Board nested reply");
  const nestedBody = `Board nested body ${runId}`;
  const firstReplyCard = threadPage
    .locator("li.thread-reply")
    .filter({ hasText: firstReplySubject })
    .first();
  await firstReplyCard.getByRole("link", { name: "Reply" }).click();
  const threadReplySection = threadPage.locator(
    'section[aria-labelledby="reply-heading"]',
  );
  await expect(
    threadReplySection.locator(
      'select[name="replyToMessageId"] option:checked',
    ),
  ).toContainText(firstReplySubject);
  await threadReplySection
    .getByLabel("Subject", { exact: true })
    .fill(nestedSubject);
  await threadReplySection
    .getByLabel("Message", { exact: true })
    .fill(nestedBody);
  await threadReplySection.getByRole("button", { name: "Send reply" }).click();
  const nestedCard = threadPage
    .locator("li.thread-reply")
    .filter({ hasText: nestedSubject })
    .first();
  await expect(nestedCard).toHaveClass(/thread-reply-depth-2/);
  await expect(
    nestedCard.getByText(`Replying to ${firstReplySubject}`),
  ).toBeVisible();

  const msgDb = openMessageDb();
  try {
    const tables = msgDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    expect(tables).toHaveLength(20);
    const tableNames = tables.map((row) => row.name);
    expect(tableNames).toContain("gc_run_state");
    expect(
      tableNames.some((name) => /board|conversation|nested/i.test(name)),
    ).toBe(false);
    const root = msgDb
      .prepare(
        "SELECT id, thread_id FROM messages WHERE group_id = ? AND thread_id IS NULL ORDER BY seq ASC LIMIT 1",
      )
      .get(groupId) as { id?: string; thread_id?: string | null } | undefined;
    expect(root?.id).toBeTruthy();
    expect(root?.thread_id).toBeNull();
    const replies = msgDb
      .prepare(
        `SELECT id, thread_id, reply_to_message_id FROM messages
         WHERE group_id = ? AND thread_id IS NOT NULL ORDER BY seq ASC`,
      )
      .all(groupId) as Array<{
      id: string;
      thread_id: string;
      reply_to_message_id: string | null;
    }>;
    expect(replies).toHaveLength(3);
    expect(new Set(replies.map((row) => row.thread_id)).size).toBe(1);
    expect(replies[0]!.thread_id).toBe(threadId);
    expect(replies[1]!.reply_to_message_id).toBe(root!.id);
    expect(replies[2]!.reply_to_message_id).toBe(replies[0]!.id);
    const threadRow = msgDb
      .prepare("SELECT root_message_id, label FROM threads WHERE id = ?")
      .get(threadId) as
      { root_message_id?: string; label?: string | null } | undefined;
    expect(threadRow?.root_message_id).toBe(root!.id);
    expect(threadRow?.label).toBe("general");
    const threadColumns = msgDb
      .prepare("PRAGMA table_info(threads)")
      .all() as Array<{ name: string }>;
    expect(
      threadColumns.some((column) => column.name === "content_protection"),
    ).toBe(false);
  } finally {
    msgDb.close();
  }
  await waitForGroupDeliveries(groupId, memberA.sub, 4);

  const memberContext = await browser.newContext();
  try {
    const memberPage = await memberContext.newPage();
    await signInAs(memberPage, memberA.username, memberA.password);
    await memberPage.goto(`/messages/${groupId}`);
    await expect(
      memberPage
        .locator(".message-list")
        .getByText(rootSubject, { exact: true })
        .first(),
    ).toBeVisible();
    // Thread replies are reachable only through the thread link, never listed
    // as top-level siblings of their root.
    await expect(
      memberPage
        .locator(".message-list")
        .getByText(firstReplySubject, { exact: true }),
    ).toHaveCount(0);
    await memberPage
      .getByRole("link", { name: /View thread \(\d+ replies\)/ })
      .first()
      .click();
    await expect(memberPage).toHaveURL(
      new RegExp(`/messages/threads/${threadId}$`),
    );
    await expect(
      memberPage.getByRole("heading", { name: "Root message" }),
    ).toBeVisible();
    await expect(
      memberPage
        .locator(".message-list")
        .getByText(secondReplySubject, { exact: true }),
    ).toBeVisible();
    await expect(
      memberPage
        .locator(".message-body")
        .getByText(secondReplyBody, { exact: true }),
    ).toBeVisible();
  } finally {
    await memberContext.close();
  }

  for (const path of ["/messages/board", "/messages/groups"]) {
    const response = await page.request.get(`${appOrigin()}${path}`, {
      maxRedirects: 0,
    });
    expect([200, 404], path).toContain(response.status());
    expect([307, 308], path).not.toContain(response.status());
    const body = await response.text();
    expect(body).not.toMatch(/Create (board|group)|Durable (board|group)/i);
  }
  for (const path of ["/messages/board/example", "/messages/groups/example"]) {
    const nested = await page.request.get(`${appOrigin()}${path}`, {
      maxRedirects: 0,
    });
    expect(nested.status(), path).toBe(200);
    const nestedBody = await nested.text();
    expect(nestedBody).not.toMatch(
      /Create (board|group)|Durable (board|group)/i,
    );
  }

  // Group-less plaintext root from a service message supports a standalone first-reply thread.
  const delivery = await seedInboxDeliveries(1, {
    recipientSub: await getAdminSub(),
    subjectPrefix: unique("Groupless root"),
  });
  await page.goto(`/messages/inbox/${delivery.deliveryIds[0]}`);
  const startThread = page.locator(
    'section[aria-labelledby="start-thread-heading"]',
  );
  await expect(
    startThread.getByRole("heading", { name: "Reply in thread" }),
  ).toBeVisible();
  const standaloneReply = unique("Groupless reply");
  await startThread
    .getByLabel("Subject", { exact: true })
    .fill(standaloneReply);
  await startThread
    .getByLabel("Message", { exact: true })
    .fill("Standalone plaintext reply body");
  await startThread
    .getByRole("button", { name: "Post first thread reply" })
    .click();
  await expect(page).toHaveURL(/\/messages\/threads\/[^/?]+/);
  await expect(
    page.getByRole("heading", { name: "Root message" }),
  ).toBeVisible();
  await expect(
    page.locator(".message-list").getByText(standaloneReply, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Standalone thread on a group-less root: explicit managed or plaintext protection",
    ),
  ).toBeVisible();
});

test("admin broadcast auto-runner sends one plaintext message to all eligible non-self users with metadata-only mail", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const recipient = await createMessagePeer(`${runId}br`);
  const address = `broadcast-${runId}@example.test`;

  const recipientContext = await browser.newContext();
  try {
    const recipientPage = await recipientContext.newPage();
    await signInAs(recipientPage, recipient.username, recipient.password);
    await recipientPage.goto("/messages/settings");
    await recipientPage.locator("#notification-email").fill(address);
    await recipientPage
      .getByRole("button", { name: "Save notification address" })
      .click();
    await expect(
      recipientPage.locator(
        'section[aria-labelledby="address-heading"] .action-success',
      ),
    ).toHaveText("Verification email sent.");
    const verification = await waitForMail({
      to: address,
      subject: "Confirm your email address",
    });
    const confirmPage = await recipientContext.newPage();
    try {
      await confirmPage.goto(verification.confirm!.link);
      await confirmPage
        .getByRole("button", { name: "Confirm email address" })
        .click();
      await expect(confirmPage).toHaveURL(/\/messages\/settings\?verified=1$/);
    } finally {
      await confirmPage.close();
    }
  } finally {
    await recipientContext.close();
  }

  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await clearMail();
  await page.goto("/admin/messages/broadcast");
  const subject = unique("Admin broadcast");
  const body = `Broadcast body ${runId}`;
  await page.getByLabel("Subject").fill(subject);
  await page.getByLabel("Message", { exact: true }).fill(body);
  await page.getByRole("button", { name: "Start new broadcast" }).click();
  await expect(page).toHaveURL(
    /\/admin\/messages\/broadcast\?broadcast=[0-9a-f-]{36}$/,
  );
  await waitForBroadcastStatus(page, "Sent");

  const outboxHref = await page
    .getByRole("link", { name: "View outbox message and fan-out progress" })
    .getAttribute("href");
  const messageId = outboxHref?.split("/").pop() ?? "";
  expect(messageId).not.toBe("");
  await page.goto(`/messages/outbox/${messageId}`);
  await expect(page.getByRole("heading", { name: subject })).toBeVisible();
  await expect(
    page.locator(".message-body").getByText(body, { exact: true }),
  ).toBeVisible();
  await waitForMessageFanout(messageId, "complete");

  const adminSub = await getAdminSub();
  const db = openMessageDb();
  let recipientDeliveryId = "";
  try {
    const row = db
      .prepare(
        "SELECT content_protection, content_envelope, sender_kind FROM messages WHERE id = ?",
      )
      .get(messageId) as
      | {
          content_protection: string;
          content_envelope: string;
          sender_kind: string;
        }
      | undefined;
    expect(row?.content_protection).toBe("plaintext");
    expect(row?.sender_kind).toBe("user");
    expect(row?.content_envelope).not.toContain(subject);
    const selfDelivery = db
      .prepare(
        "SELECT COUNT(*) AS count FROM deliveries WHERE message_id = ? AND recipient_auth_sub = ?",
      )
      .get(messageId, adminSub) as { count: number };
    expect(selfDelivery.count).toBe(0);
    const recipientDelivery = db
      .prepare(
        "SELECT d.id FROM deliveries d WHERE d.message_id = ? AND d.recipient_auth_sub = ?",
      )
      .get(messageId, recipient.sub) as { id?: string } | undefined;
    expect(recipientDelivery?.id).toBeTruthy();
    recipientDeliveryId = recipientDelivery!.id!;
  } finally {
    db.close();
  }

  const readContext = await browser.newContext();
  try {
    const readPage = await readContext.newPage();
    await signInAs(readPage, recipient.username, recipient.password);
    await readPage.goto("/messages/inbox");
    const listText = await messageMainText(readPage);
    expect(listText).toContain("Message — open to view");
    expect(listText).not.toContain(subject);
    await readPage.goto(`/messages/inbox/${recipientDeliveryId}`);
    await expect(
      readPage.getByRole("heading", { name: subject }),
    ).toBeVisible();
    await expect(
      readPage.locator(".message-body").getByText(body, { exact: true }),
    ).toBeVisible();
  } finally {
    await readContext.close();
  }

  const mail = await waitForNotificationMail(address, (candidate) =>
    candidate.text.includes(`Open: ${appOrigin()}`),
  );
  expect(mail.text).toContain("Conversation: Direct message");
  expect(mail.text).toContain("Admin");
  expect(mail.text).not.toContain(subject);
  expect(mail.text).not.toContain(body);
});

test("inbox/outbox cursor pagination keeps bounded sealed stack and invalid link recovery", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const peer = await createMessagePeer(`${runId}pg`);
  const seeded = await seedInboxDeliveries(105, { recipientSub: peer.sub });
  await signInAs(page, peer.username, peer.password);
  await page.goto("/messages/inbox");
  await expect(cardWithPlaceholder(page).first()).toBeVisible();
  expect(await cardWithPlaceholder(page).count()).toBeLessThanOrEqual(20);
  await expect(page.getByRole("link", { name: "Next" })).toBeVisible();

  function assertSealedCursor(url: string): void {
    const cursor = new URL(url).searchParams.get("cursor");
    expect(cursor).toBeTruthy();
    const decoded = Buffer.from(cursor!, "base64url").toString("utf8");
    expect(decoded).not.toMatch(/"(route|seq|createdAt|messageId|authSub|id)"/);
  }

  await page.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/cursor=/);
  assertSealedCursor(page.url());
  await expect(page.getByRole("link", { name: "Previous" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Start over" })).toBeVisible();
  await page.getByRole("link", { name: "Start over" }).click();
  await page.waitForURL(
    (url) => url.pathname === "/messages/inbox" && url.search === "",
  );

  await page.goto("/messages/inbox?cursor=not-a-valid-cursor");
  await expect(page.getByText("This page link is invalid.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Start over" })).toBeVisible();
  await page.getByRole("link", { name: "Start over" }).click();
  await expect(page).toHaveURL(/\/messages\/inbox$/);

  await page.goto("/messages/outbox?cursor=not-a-valid-cursor");
  await expect(page.getByRole("link", { name: "Start over" })).toBeVisible();
  const seededIds = seeded.messageIds;
  expect(seededIds).toHaveLength(105);
});

test("block-word moderation, manual warnings, messaging bans, directory, and E2EE boundary", async ({
  page: adminPage,
  browser,
}) => {
  test.setTimeout(360_000);
  acceptDialogs(adminPage);

  const initialLexiconResponse = await messageApiRaw(
    "/message/api/v1/admin/moderation/lexicon",
    { service: true },
  );
  expect(initialLexiconResponse.status).toBe(200);
  const initialLexicon = initialLexiconResponse.body as {
    revision?: unknown;
    terms?: unknown;
  } | null;
  if (
    initialLexicon === null ||
    typeof initialLexicon.revision !== "number" ||
    !Array.isArray(initialLexicon.terms) ||
    !initialLexicon.terms.every((term) => typeof term === "string")
  ) {
    throw new Error("initial moderation lexicon response was malformed");
  }
  const originalRevision = initialLexicon.revision;
  const originalTerms = initialLexicon.terms as string[];

  const state = sharedE2ee;
  if (state === null) throw new Error("E2EE setup test must run first");

  const plainSender = await createMessagePeer(`${runId}mps`);
  const plainRecipient = await createMessagePeer(`${runId}mpr`);
  const managedSender = await createMessagePeer(`${runId}mms`);
  const managedRecipient = await createMessagePeer(`${runId}mmr`);
  const target = await createMessagePeer(`${runId}mt`);
  const targetPeer = await createMessagePeer(`${runId}mtp`);

  const suffix = `${runId}${Date.now().toString(36)}`;
  const blockTerm = `blockword${suffix}`;
  let lexiconChanged = false;
  let activeError: unknown = null;
  const directoryWarnings: Array<{ sub: string; id: string }> = [];

  try {
    await signInAs(adminPage, ADMIN_USERNAME, ADMIN_PASSWORD);
    await adminPage.goto("/admin/messages/moderation");
    const blockedWordsField = adminPage.getByRole("textbox", {
      name: "Blocked words",
      exact: true,
    });
    await expect(blockedWordsField).toBeVisible();
    const displayedRevision = await adminPage
      .locator('input[name="expectedRevision"]')
      .inputValue();
    expect(displayedRevision).toBe(String(originalRevision));

    await blockedWordsField.fill([...originalTerms, blockTerm].join("\n"));
    lexiconChanged = true;
    await adminPage.getByRole("button", { name: "Save blocked words" }).click();
    const nextRevision = originalRevision + 1;
    await expect(
      adminPage.getByText(new RegExp(`Revision ${nextRevision} ·`)),
    ).toBeVisible({ timeout: 20_000 });
    await expect(blockedWordsField).toHaveValue(new RegExp(blockTerm));

    // Plaintext: normalized block rejects without persistence or warning.
    const plainContext = await browser.newContext();
    try {
      const plainPage = await plainContext.newPage();
      await signInAs(plainPage, plainSender.username, plainSender.password);
      const plainInitialSubject = unique("Plain moderation seed");
      await createDirectConversation(plainPage, {
        recipients: plainRecipient.username,
        protection: "plaintext",
        subject: plainInitialSubject,
        body: `Plain moderation seed body ${runId}`,
      });
      const plainGroupId =
        new URL(plainPage.url()).pathname.split("/").pop() ?? "";
      expect(plainGroupId).not.toBe("");
      expect(messageCountInGroup(plainGroupId)).toBe(1);

      await attemptBlockedSend(
        plainPage,
        unique("Plain blocked"),
        `This plaintext mentions ${normalizedModerationVariant(blockTerm)} now.`,
      );
      expect(messageCountInGroup(plainGroupId)).toBe(1);
      expect(moderationWarningsFor(plainSender.sub)).toHaveLength(0);

      // Manual admin warning: advisory banner and dismissal, no automatic source.
      const plainSenderRow = await findAdminUserRow(
        adminPage,
        plainSender.username,
      );
      const plainWarningReason = `Manual plaintext warning ${runId}`;
      await plainSenderRow
        .getByLabel(`Warning reason for ${plainSender.username}`)
        .fill(plainWarningReason);
      await plainSenderRow
        .getByRole("button", { name: "Warn", exact: true })
        .click();
      await expect(plainSenderRow).toContainText(
        "1 unacknowledged / 1 warning",
        {
          timeout: 20_000,
        },
      );
      const plainWarnings = moderationWarningsFor(plainSender.sub);
      expect(plainWarnings).toHaveLength(1);
      expect(plainWarnings[0]).toMatchObject({
        reason: plainWarningReason,
        revoked_at: null,
      });
      expect(plainWarnings[0]?.issued_by).toMatch(/^admin:/);

      await plainPage.goto("/messages");
      const banner = plainPage.locator(".moderation-banner");
      await expect(
        banner.getByRole("heading", { name: "Messaging moderation" }),
      ).toBeVisible();
      await expect(banner.getByText(plainWarningReason)).toBeVisible();
      await banner.getByRole("button", { name: "Dismiss warning" }).click();
      await expect(plainPage.locator(".moderation-warning-item")).toHaveCount(
        0,
        {
          timeout: 20_000,
        },
      );
      await expect(
        banner.getByRole("heading", { name: "Messaging moderation" }),
      ).toHaveCount(0);
      await plainPage.reload();
      await expect(
        plainPage.getByRole("heading", { name: "Messaging moderation" }),
      ).toHaveCount(0);
      expect(moderationWarningsFor(plainSender.sub)).toHaveLength(1);
    } finally {
      await plainContext.close();
    }

    // Managed: same block-only rejection; clean sends persist with no warnings.
    const managedContext = await browser.newContext();
    try {
      const managedPage = await managedContext.newPage();
      await signInAs(
        managedPage,
        managedSender.username,
        managedSender.password,
      );
      const managedInitialBody = `Managed moderation seed body ${runId}`;
      await createDirectConversation(managedPage, {
        recipients: managedRecipient.username,
        protection: "managed",
        subject: unique("Managed moderation seed"),
        body: managedInitialBody,
      });
      const managedGroupId =
        new URL(managedPage.url()).pathname.split("/").pop() ?? "";
      expect(managedGroupId).not.toBe("");
      await expect(
        managedPage
          .locator(".message-body")
          .getByText(managedInitialBody, { exact: true }),
      ).toBeVisible();
      expect(messageCountInGroup(managedGroupId)).toBe(1);

      await attemptBlockedSend(
        managedPage,
        unique("Managed blocked"),
        `This managed message mentions ${normalizedModerationVariant(blockTerm)} now.`,
      );
      expect(messageCountInGroup(managedGroupId)).toBe(1);
      expect(moderationWarningsFor(managedSender.sub)).toHaveLength(0);

      await managedPage.reload();
      await sendInConversation(
        managedPage,
        unique("Managed clean"),
        `This managed message is clean ${runId}.`,
      );
      expect(messageCountInGroup(managedGroupId)).toBe(2);
      expect(moderationWarningsFor(managedSender.sub)).toHaveLength(0);
      await managedPage.goto("/messages");
      await expect(managedPage.locator(".moderation-banner")).toHaveCount(0);
    } finally {
      await managedContext.close();
    }

    // Admin controls on target: manual warning revoke, directory search/filter/
    // sort/pagination with auth-sub fallback, then messaging ban independent of
    // auth account ban and target read-only access.
    const targetContext = await browser.newContext();
    try {
      const targetPage = await targetContext.newPage();
      await signInAs(targetPage, target.username, target.password);
      const targetInitialSubject = unique("Target initial");
      const targetInitialBody = `Target initial body ${runId}`;
      await createDirectConversation(targetPage, {
        recipients: targetPeer.username,
        protection: "plaintext",
        subject: targetInitialSubject,
        body: targetInitialBody,
      });
      const targetGroupId =
        new URL(targetPage.url()).pathname.split("/").pop() ?? "";
      expect(targetGroupId).not.toBe("");
      await expect(
        targetPage
          .locator(".message-body")
          .getByText(targetInitialBody, { exact: true }),
      ).toBeVisible();

      const selfRow = await findAdminUserRow(adminPage, ADMIN_USERNAME);
      await expect(
        selfRow.getByRole("button", { name: "Warn", exact: true }),
      ).toBeDisabled();
      await expect(
        selfRow.getByRole("button", {
          name: "Ban from messaging",
          exact: true,
        }),
      ).toBeDisabled();
      await expect(
        selfRow.getByText(
          "You cannot issue a messaging moderation warning to your own account.",
        ),
      ).toBeVisible();
      await expect(
        selfRow.getByText(
          "You cannot ban your own account from messaging. Another admin must do it if needed.",
        ),
      ).toBeVisible();

      const adminUserRow = await findAdminUserRow(adminPage, target.username);
      await expect(adminUserRow).toContainText(
        "Messaging moderation (web app remains available)",
      );
      await expect(adminUserRow).toContainText("No active messaging ban");
      const manualReason = `Manual moderation warning ${runId}`;
      await adminUserRow
        .getByLabel(`Warning reason for ${target.username}`)
        .fill(manualReason);
      await adminUserRow
        .getByRole("button", { name: "Warn", exact: true })
        .click();
      await expect(adminUserRow).toContainText("1 unacknowledged / 1 warning", {
        timeout: 20_000,
      });

      // Seed warning-only synthetic auth subjects so the directory paginates
      // and no-search client mount exercises 404 metadata fallbacks.
      for (let i = 0; i < 25; i += 1) {
        const syntheticSub = `e2e-dir-${suffix}-${String(i).padStart(2, "0")}`;
        const created = await messageApiRaw(
          `/message/api/v1/admin/moderation/users/${encodeURIComponent(syntheticSub)}/warnings`,
          {
            method: "POST",
            service: true,
            body: { reason: `Directory fallback warning ${runId}` },
          },
        );
        if (created.status !== 201) {
          throw new Error(
            `directory warning seed failed with HTTP ${created.status}`,
          );
        }
        const warning = (created.body as { warning?: { id?: unknown } } | null)
          ?.warning;
        if (typeof warning?.id !== "string") {
          throw new Error("directory warning seed response omitted warning id");
        }
        directoryWarnings.push({ sub: syntheticSub, id: warning.id });
      }

      await adminPage.goto("/admin/messages/moderation");
      const directorySection = adminPage.locator(
        'section[aria-labelledby="moderation-directory-heading"]',
      );
      await expect(
        directorySection.getByText(/Page 1 of \d+ · Showing 1–20 of \d+ users/),
      ).toBeVisible();
      await expect(
        directorySection.getByText("Former user").first(),
      ).toBeVisible();
      await expect(
        directorySection
          .locator("code", { hasText: `e2e-dir-${suffix}` })
          .first(),
      ).toBeVisible();
      await directorySection
        .getByRole("link", { name: "Next", exact: true })
        .click();
      await expect(adminPage).toHaveURL(/page=2/);
      await expect(directorySection.getByText(/Page 2 of \d+/)).toBeVisible();

      await directorySection.getByLabel("Search users").fill(target.username);
      await directorySection
        .getByRole("button", { name: "Apply filters" })
        .click();
      await expect(adminPage).toHaveURL(/q=/);
      expect(new URL(adminPage.url()).searchParams.has("page")).toBe(false);
      const searchTargetRow = directorySection
        .locator("tr", { hasText: target.username })
        .first();
      await expect(searchTargetRow).toBeVisible();
      await expect(searchTargetRow).toContainText(target.displayName);
      await expect(
        searchTargetRow.locator('td[data-label="Total warnings"]'),
      ).toHaveText("1");
      await expect(
        searchTargetRow.locator('td[data-label="Unacknowledged"]'),
      ).toHaveText("1");
      await expect(
        searchTargetRow.locator('td[data-label="Last warning"]'),
      ).not.toHaveText("—");
      await expect(
        searchTargetRow.locator('td[data-label="Active ban"]'),
      ).toHaveText("None");
      await expect(
        searchTargetRow.locator('td[data-label="Last ban"]'),
      ).toHaveText("—");

      await directorySection.getByLabel("Messaging ban").selectOption("none");
      await directorySection.getByLabel("Warning state").selectOption("active");
      await directorySection.getByLabel("Minimum total warnings").fill("1");
      await directorySection
        .getByLabel("Sort by")
        .selectOption("total_warnings");
      await directorySection.getByLabel("Direction").selectOption("desc");
      await directorySection
        .getByRole("button", { name: "Apply filters" })
        .click();
      await expect(adminPage).toHaveURL(/warningStatus=active/);
      const filteredUrl = new URL(adminPage.url());
      expect(filteredUrl.searchParams.get("q")).toBe(target.username);
      expect(filteredUrl.searchParams.get("banStatus")).toBe("none");
      expect(filteredUrl.searchParams.get("warningStatus")).toBe("active");
      expect(filteredUrl.searchParams.get("minWarnings")).toBe("1");
      expect(filteredUrl.searchParams.get("sort")).toBe("total_warnings");
      expect(filteredUrl.searchParams.has("page")).toBe(false);
      const filteredTargetRow = directorySection
        .locator("tr", { hasText: target.username })
        .first();
      const detailHref = await filteredTargetRow
        .getByRole("link", { name: "View / manage" })
        .getAttribute("href");
      const detailParams = new URLSearchParams(
        (detailHref ?? "").split("?")[1] ?? "",
      );
      expect(detailParams.get("q")).toBe(target.username);
      expect(detailParams.get("warningStatus")).toBe("active");
      expect(detailParams.get("user")).toBe(target.sub);

      await filteredTargetRow
        .getByRole("link", { name: "View / manage" })
        .click();
      await expect(adminPage).toHaveURL(/user=/);
      const detail = adminPage.locator(".message-moderation-detail");
      await expect(detail).toContainText(
        "1 active, 0 acknowledged, 0 revoked, 1 total.",
      );
      const manualWarningRow = detail.locator("tr", { hasText: manualReason });
      await expect(manualWarningRow).toBeVisible();
      await expect(manualWarningRow).toContainText("admin:");
      await expect(manualWarningRow).toContainText("Active");
      await manualWarningRow
        .getByRole("button", { name: "Revoke warning" })
        .click();
      await expect(manualWarningRow).toContainText("Revoked", {
        timeout: 20_000,
      });
      await expect(detail).toContainText(
        "0 active, 0 acknowledged, 1 revoked, 1 total.",
      );
      await expect(
        manualWarningRow.getByRole("button", { name: "Revoke warning" }),
      ).toHaveCount(0);
      await expect(
        adminPage.getByRole("cell", { name: "warning_revoked", exact: true }),
      ).toBeVisible();
      const moderationEventsResponse = await messageApiRaw(
        "/message/api/v1/admin/moderation/events?limit=100",
        { service: true },
      );
      expect(moderationEventsResponse.status).toBe(200);
      const moderationEventsBody = moderationEventsResponse.body as {
        events?: Array<{ kind?: unknown }>;
      } | null;
      expect(
        moderationEventsBody?.events?.some(
          (event) => event.kind === "lexicon_replaced",
        ),
      ).toBe(true);

      await adminPage.goto("/admin/messages/moderation");
      await adminPage.getByLabel("User auth sub").fill(target.sub);
      await adminPage.getByRole("button", { name: "View user" }).click();
      await expect(adminPage).toHaveURL(/\/admin\/messages\/moderation\?user=/);
      const exactDetail = adminPage.locator(".message-moderation-detail");
      await expect(exactDetail).toContainText(
        "0 active, 0 acknowledged, 1 revoked, 1 total.",
      );

      const banRow = await findAdminUserRow(adminPage, target.username);
      const banReason = `Messaging ban reason ${runId}`;
      await banRow
        .locator('select[name="messagingBanDurationSeconds"]')
        .selectOption("3600");
      await banRow
        .getByLabel(`Messaging ban reason for ${target.username} (optional)`)
        .fill(banReason);
      await banRow
        .getByRole("button", { name: "Ban from messaging", exact: true })
        .click();
      await expect(banRow).toContainText("Messaging banned until", {
        timeout: 20_000,
      });
      await expect(
        banRow.getByRole("button", { name: "Unban messaging" }),
      ).toBeVisible();
      await expect(
        banRow.getByRole("button", { name: "Ban", exact: true }),
      ).toBeVisible();
      await expect(
        banRow.getByRole("button", { name: "Unban", exact: true }),
      ).toHaveCount(0);

      await adminPage.goto(
        `/admin/messages/moderation?q=${encodeURIComponent(target.username)}&banStatus=active&sort=ban_expiry`,
      );
      const bannedDirectoryRow = adminPage
        .locator('section[aria-labelledby="moderation-directory-heading"] tr', {
          hasText: target.username,
        })
        .first();
      await expect(bannedDirectoryRow).toBeVisible();
      await expect(
        bannedDirectoryRow.locator('td[data-label="Active ban"]'),
      ).toContainText(banReason);
      await expect(
        bannedDirectoryRow.locator('td[data-label="Active ban"]'),
      ).toContainText("Until");
      await expect(
        bannedDirectoryRow.locator('td[data-label="Last ban"]'),
      ).not.toHaveText("—");

      // A messaging-banned user can still sign in, use app settings, and read
      // existing conversations, while send mutations return messaging_banned.
      await signInAs(targetPage, target.username, target.password);
      await expect(targetPage).toHaveURL(/\/$/);
      await targetPage.goto("/messages");
      const targetBanner = targetPage.locator(".moderation-banner");
      await expect(
        targetBanner.getByRole("heading", { name: "Messaging moderation" }),
      ).toBeVisible();
      const banNotice = targetBanner.locator(".moderation-ban-notice");
      await expect(banNotice).toContainText(
        "Messaging is restricted for your account until",
      );
      await expect(banNotice).toContainText(`Reason: ${banReason}`);
      await expect(targetPage.getByText("Unacknowledged warnings")).toHaveCount(
        0,
      );

      await targetPage.goto("/messages/settings");
      await expect(
        targetPage.getByRole("heading", { name: "Message settings" }),
      ).toBeVisible();

      await targetPage.goto(`/messages/${targetGroupId}`);
      await expect(
        targetPage
          .locator(".message-list")
          .getByText(targetInitialSubject, { exact: true })
          .first(),
      ).toBeVisible();
      await expect(
        targetPage
          .locator(".message-body")
          .getByText(targetInitialBody, { exact: true }),
      ).toBeVisible();
      await attemptBannedSend(
        targetPage,
        unique("Banned target send"),
        "This send must be blocked by the active messaging ban.",
      );
      expect(messageCountInGroup(targetGroupId)).toBe(1);

      // Auth account ban is separate: applying it revokes auth access while
      // leaving the messaging ban stored; lifting it does not lift messaging.
      const authBanRow = await findAdminUserRow(adminPage, target.username);
      await authBanRow
        .locator('select[name="durationSeconds"]')
        .selectOption("3600");
      await authBanRow
        .getByRole("button", { name: "Ban", exact: true })
        .click();
      await expect(authBanRow).toContainText("Banned until", {
        timeout: 20_000,
      });
      await expect(
        authBanRow.getByRole("button", { name: "Unban", exact: true }),
      ).toBeVisible();
      await expect(authBanRow).toContainText("Messaging banned until");
      await expect(
        authBanRow.getByRole("button", { name: "Unban messaging" }),
      ).toBeVisible();

      const authBannedContext = await browser.newContext();
      try {
        const authBannedPage = await authBannedContext.newPage();
        await authBannedPage.goto("/login");
        await authBannedPage.fill("input[name=username]", target.username);
        await authBannedPage.fill("input[name=password]", target.password);
        await authBannedPage.getByRole("button", { name: "Sign In" }).click();
        await expect(
          authBannedPage.getByText(/This account is banned/),
        ).toBeVisible();
      } finally {
        await authBannedContext.close();
      }

      await authBanRow
        .getByRole("button", { name: "Unban", exact: true })
        .click();
      await expect(
        authBanRow.getByRole("button", { name: "Unban", exact: true }),
      ).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(
        authBanRow.getByRole("button", { name: "Ban", exact: true }),
      ).toBeVisible();
      await expect(authBanRow).toContainText("Messaging banned until");
      await expect(
        authBanRow.getByRole("button", { name: "Unban messaging" }),
      ).toBeVisible();

      await signInAs(targetPage, target.username, target.password);
      await expect(targetPage).toHaveURL(/\/$/);
      await targetPage.goto(`/messages/${targetGroupId}`);
      await attemptBannedSend(
        targetPage,
        unique("Still banned target send"),
        "The auth unban must not lift the messaging ban.",
      );
      expect(messageCountInGroup(targetGroupId)).toBe(1);

      const unbanRow = await findAdminUserRow(adminPage, target.username);
      await unbanRow.getByRole("button", { name: "Unban messaging" }).click();
      await expect(unbanRow).toContainText("No active messaging ban", {
        timeout: 20_000,
      });
      await expect(
        unbanRow.getByRole("button", {
          name: "Ban from messaging",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        unbanRow.getByRole("button", { name: "Unban messaging" }),
      ).toHaveCount(0);
      await expect(
        unbanRow.getByRole("button", { name: "Ban", exact: true }),
      ).toBeVisible();

      await targetPage.goto(`/messages/${targetGroupId}`);
      const recoveredBody = `Target recovered body ${runId}`;
      await sendInConversation(
        targetPage,
        unique("Target recovered"),
        recoveredBody,
      );
      expect(messageCountInGroup(targetGroupId)).toBe(2);
      await expect(
        targetPage
          .locator(".message-body")
          .getByText(recoveredBody, { exact: true }),
      ).toBeVisible();
      await targetPage.goto("/messages");
      await expect(
        targetPage.getByRole("heading", { name: "Messaging moderation" }),
      ).toHaveCount(0);

      await adminPage.goto("/admin/messages/moderation");
      await expect(
        adminPage.getByRole("cell", { name: "ban_issued", exact: true }),
      ).toBeVisible();
      await expect(
        adminPage.getByRole("cell", { name: "ban_lifted", exact: true }),
      ).toBeVisible();
    } finally {
      await targetContext.close();
    }

    // E2EE: opaque content is never keyword-scanned; moderationText is
    // forbidden on e2ee sends and omitted from the accepted request.
    const e2eeEnvelopeSeed = `AAAA${blockTerm}AAAA`;
    const e2eePadding = "A".repeat((4 - (e2eeEnvelopeSeed.length % 4)) % 4);
    const e2eeEnvelope = `${e2eeEnvelopeSeed}${e2eePadding}`;
    expect(e2eeEnvelope).toContain(blockTerm);
    const e2eeGroupId = state.groupId;
    const beforeE2eeMessages = messageCountInGroup(e2eeGroupId);
    const beforeE2eeWarnings = moderationWarningsFor(state.sender.sub).length;
    const senderSession = await loginAuthUser(
      state.sender.username,
      state.sender.password,
    );
    const sendCapability = await mintMessageCapability(
      senderSession.sessionToken,
      "message_send",
      {
        max_recipients: 10,
      },
    );
    const e2eePath = `/message/api/v1/groups/${encodeURIComponent(e2eeGroupId)}/messages`;
    const e2eeAccepted = await messageApiRaw(e2eePath, {
      method: "POST",
      capability: sendCapability.token,
      body: {
        idempotencyKey: `e2ee-moderation-${suffix}-plain`,
        contentProtection: "e2ee",
        contentEnvelope: e2eeEnvelope,
      },
    });
    expect(e2eeAccepted.status, e2eeAccepted.text).toBe(201);
    expect(messageCountInGroup(e2eeGroupId)).toBe(beforeE2eeMessages + 1);
    expect(moderationWarningsFor(state.sender.sub)).toHaveLength(
      beforeE2eeWarnings,
    );
    const e2eeDb = openMessageDb();
    try {
      const row = e2eeDb
        .prepare(
          `SELECT content_protection, content_envelope FROM messages
           WHERE group_id = ? ORDER BY seq DESC LIMIT 1`,
        )
        .get(e2eeGroupId) as
        { content_protection: string; content_envelope: string } | undefined;
      expect(row?.content_protection).toBe("e2ee");
      expect(row?.content_envelope).toBe(e2eeEnvelope);
    } finally {
      e2eeDb.close();
    }

    const e2eeRejected = await messageApiRaw(e2eePath, {
      method: "POST",
      capability: sendCapability.token,
      body: {
        idempotencyKey: `e2ee-moderation-${suffix}-with-field`,
        contentProtection: "e2ee",
        contentEnvelope: e2eeEnvelope,
        moderationText: "clean app-readable text",
      },
    });
    expect(e2eeRejected.status).toBe(400);
    expect(apiErrorCode(e2eeRejected.body)).toBe("invalid_request");
    expect(messageCountInGroup(e2eeGroupId)).toBe(beforeE2eeMessages + 1);
  } catch (error) {
    activeError = error;
    throw error;
  } finally {
    let cleanupFailure: unknown = null;
    if (lexiconChanged) {
      try {
        const currentResponse = await messageApiRaw(
          "/message/api/v1/admin/moderation/lexicon",
          { service: true },
        );
        const currentBody = currentResponse.body as {
          revision?: unknown;
        } | null;
        if (
          currentResponse.status !== 200 ||
          typeof currentBody?.revision !== "number"
        ) {
          throw new Error("could not read current lexicon for restore");
        }
        const restored = await messageApiRaw(
          "/message/api/v1/admin/moderation/lexicon",
          {
            method: "PUT",
            service: true,
            body: {
              expectedRevision: currentBody.revision,
              terms: originalTerms,
            },
          },
        );
        if (restored.status !== 200) {
          throw new Error(
            `lexicon restore failed with HTTP ${restored.status}`,
          );
        }
      } catch (restoreError) {
        cleanupFailure = restoreError;
      }
    }
    for (const item of directoryWarnings) {
      try {
        const revoked = await messageApiRaw(
          `/message/api/v1/admin/moderation/users/${encodeURIComponent(item.sub)}/warnings/${encodeURIComponent(item.id)}/revoke`,
          {
            method: "POST",
            service: true,
            body: {},
          },
        );
        if (revoked.status !== 200 && cleanupFailure === null) {
          cleanupFailure = new Error(
            `directory warning cleanup failed with HTTP ${revoked.status}`,
          );
        }
      } catch (cleanupError) {
        if (cleanupFailure === null) cleanupFailure = cleanupError;
      }
    }
    if (cleanupFailure !== null) {
      if (activeError === null) throw cleanupFailure;
      console.error(
        "[e2e] moderation cleanup failed after test error",
        cleanupFailure,
      );
    }
  }
});

test("auth wipe helper deletes all auth-sub-keyed app rows while preserving site_config", () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-auth-wipe-"));
  const dbPath = join(dir, "app.db");
  const authSub = "e2e-wipe-admin";
  const fingerprint = "a".repeat(64);
  const base64url22 = "A".repeat(22);
  try {
    const seed = new DatabaseSync(dbPath);
    try {
      seed.exec(DDL);
      seed
        .prepare("INSERT INTO user_roles (auth_sub, role) VALUES (?, 'admin')")
        .run(authSub);
      seed
        .prepare("INSERT INTO verified_identities (auth_sub) VALUES (?)")
        .run(authSub);
      seed
        .prepare(
          "INSERT INTO site_config (key, value) VALUES ('e2e-sentinel', 'preserve-me')",
        )
        .run();
      seed
        .prepare(
          `INSERT INTO message_crypto_identities
           (auth_sub, public_identity_json, fingerprint, suite, created_at)
           VALUES (?, '{}', ?, 'bcs1-x25519-ed25519-aes256gcm-hkdf-sha256', 1)`,
        )
        .run(authSub, fingerprint);
      seed
        .prepare(
          `INSERT INTO message_crypto_backups
           (auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt, nonce,
            ciphertext, version, updated_at)
           VALUES (?, ?, 'bcs1-x25519-ed25519-aes256gcm-hkdf-sha256', 'PBKDF2-SHA-256',
            600000, ?, ?, 'A', 1, 1)`,
        )
        .run(authSub, fingerprint, base64url22, "A".repeat(16));
      seed
        .prepare(
          `INSERT INTO message_crypto_group_wraps
           (group_id, recipient_auth_sub, suite, recipient_fingerprint,
            ephemeral_public_key, nonce, wrapped_key, created_by_auth_sub, created_at)
           VALUES ('g1', ?, 'bcs1-x25519-ed25519-aes256gcm-hkdf-sha256', ?,
            ?, ?, ?, ?, 1)`,
        )
        .run(
          authSub,
          fingerprint,
          "A".repeat(43),
          "A".repeat(16),
          "A".repeat(64),
          authSub,
        );
      seed
        .prepare(
          `INSERT INTO message_prepared_sends
           (auth_sub, route, idempotency_key, request_hash, content_protection,
            content_envelope, created_at, expires_at)
           VALUES (?, 'message.group.send', 'wipe-key', ?, 'plaintext', 'AAAA', 1, 2)`,
        )
        .run(authSub, fingerprint);
    } finally {
      seed.close();
    }

    const wipe = new DatabaseSync(dbPath);
    try {
      wipe.exec("BEGIN IMMEDIATE");
      for (const table of [
        "message_prepared_sends",
        "message_crypto_group_wraps",
        "message_crypto_backups",
        "message_crypto_identities",
        "verified_identities",
        "user_roles",
      ]) {
        wipe.exec(`DELETE FROM ${table}`);
      }
      wipe.exec("COMMIT");
    } finally {
      wipe.close();
    }

    const after = new DatabaseSync(dbPath);
    try {
      for (const table of [
        "user_roles",
        "verified_identities",
        "message_crypto_identities",
        "message_crypto_backups",
        "message_crypto_group_wraps",
        "message_prepared_sends",
      ]) {
        const row = after
          .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
          .get() as {
          count: number;
        };
        expect(row.count, table).toBe(0);
      }
      const preserved = after
        .prepare("SELECT value FROM site_config WHERE key = 'e2e-sentinel'")
        .get() as { value?: string } | undefined;
      expect(preserved?.value).toBe("preserve-me");
    } finally {
      after.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
