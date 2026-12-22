import { test, expect, type Locator, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";
import {
  acceptDialogs,
  appOrigin,
  clearMail,
  createMessagePeer,
  deactivateOtherAuthUsers,
  decodeCapturedMail,
  deleteMessagePeer,
  getAdminIdentity,
  getAuthUserSub,
  getMessageServiceStats,
  reactivateAuthUsers,
  readCapturedMail,
  runId,
  seedInboxDeliveries,
  signInAs,
  waitForMail,
  waitForOutboxEmailJobState,
} from "./support/messages";

test.describe.configure({ mode: "serial", retries: 0 });

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = adminCredentials();

let admin = { sub: "", username: ADMIN_USERNAME, name: "" };
let adminSentMessageId = "";
let seededDeliveryId = "";
let seededSubjects: string[] = [];
let generalGroupId = "";
let groupThreadId = "";
let standaloneThreadId = "";

interface LabelCatalogJson {
  groups: Array<Record<string, unknown>>;
  threads: Array<Record<string, unknown>>;
}

const PRIVATE_GROUP_LABEL: Record<string, unknown> = {
  label: "private",
  displayName: "Private Room",
  kind: "room",
  postPolicy: "members",
  memberVisibility: "owners",
  createPolicy: "users",
  defaultForwardToEmail: false,
};

test.beforeAll(async () => {
  admin = await getAdminIdentity();
});

function cardWithSubject(page: Page, subject: string) {
  return page
    .locator(".message-card")
    .filter({ has: page.getByText(subject, { exact: true }) });
}

function assertSealedCursor(url: string): string {
  const cursor = new URL(url).searchParams.get("cursor");
  expect(cursor).toBeTruthy();
  expect(cursor!.length).toBeLessThanOrEqual(1024);
  const decoded = Buffer.from(cursor!, "base64url").toString("utf8");
  expect(decoded).not.toMatch(/"(route|seq|createdAt|messageId|authSub|id)"/);
  return cursor!;
}

function addressStatus(page: Page) {
  return page.locator('section[aria-labelledby="address-heading"] .message-status');
}

async function expectNoHorizontalOverflow(page: Page, context: string): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `${context} scrolls horizontally`).toBeLessThanOrEqual(clientWidth);
}

async function expectStatusesLive(statuses: Locator): Promise<void> {
  const count = await statuses.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    await expect(statuses.nth(index)).toHaveAttribute("aria-live", "polite");
  }
}

/**
 * Reads the visible message page content after the route loading fallback has
 * been replaced by the streamed page. During dev streaming both `<main>`
 * elements can briefly coexist, which makes a bare `locator("main")` ambiguous.
 */
async function messageMainText(page: Page): Promise<string> {
  await expect(page.locator(".message-loading")).toHaveCount(0);
  const container = page.locator("main .message-container");
  await expect(container).toHaveCount(1);
  return container.innerText();
}

async function metaPairs(scope: Locator): Promise<Record<string, string>> {
  return scope.locator("dl.message-meta-list").first().evaluate((dl) => {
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

// React hydration initializes an uncontrolled <textarea> from its defaultValue
// and can overwrite a value filled before hydration finishes, so wait for
// React's fiber/props attachment on the element before interacting.
async function waitForReactHydration(page: Page, selector: string): Promise<void> {
  await page.waitForFunction(
    (target: string) => {
      const element = document.querySelector(target);
      return (
        element !== null &&
        Object.keys(element).some((key) => key.startsWith("__react"))
      );
    },
    selector,
  );
}

async function ensurePrivateLabel(page: Page): Promise<void> {
  await page.goto("/admin/messages");
  await waitForReactHydration(page, "#message-label-catalog");
  const textarea = page.getByLabel("Label catalog JSON");
  const catalog = JSON.parse(await textarea.inputValue()) as LabelCatalogJson;
  if (catalog.groups.some((group) => group.label === "private")) return;
  catalog.groups.push({ ...PRIVATE_GROUP_LABEL });
  await textarea.fill(JSON.stringify(catalog, null, 2));
  await page.getByRole("button", { name: "Save label catalog" }).click();
  await expect(page.getByText("Label catalog saved.")).toBeVisible();
}

async function waitForFanoutComplete(
  page: Page,
  messageId: string,
  expectedTarget?: number,
): Promise<string> {
  const deadline = Date.now() + 25_000;
  for (;;) {
    await page.goto(`/messages/outbox/${encodeURIComponent(messageId)}`);
    await page
      .locator('section[aria-labelledby="email-jobs-heading"]')
      .waitFor({ state: "visible" });
    const fanout = page.locator('section[aria-labelledby="fanout-heading"]');
    if ((await fanout.count()) > 0) {
      await fanout.waitFor({ state: "visible" });
      const text = await fanout.innerText();
      const match = text.match(
        /Complete\s*·\s*([^·\n]+?)\s*·\s*(\d+)\s+of\s+(\d+)\s+deliveries/,
      );
      if (match) {
        const delivered = Number(match[2]);
        const target = Number(match[3]);
        if (
          delivered === target &&
          (expectedTarget === undefined || target === expectedTarget)
        ) {
          return text;
        }
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(`fan-out for ${messageId} did not complete as expected`);
    }
    await page.waitForTimeout(500);
  }
}

async function waitForBroadcastStatus(
  page: Page,
  broadcastUrl: string,
  status: string,
): Promise<void> {
  const deadline = Date.now() + 25_000;
  for (;;) {
    await page.goto(broadcastUrl);
    const section = page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    if ((await section.count()) > 0) {
      await section.waitFor({ state: "visible" });
      const text = await section.innerText();
      if (new RegExp(`Status\\s+${status}\\b`).test(text)) return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`broadcast did not reach ${status}`);
    }
    await page.waitForTimeout(500);
  }
}

test("signed-out and guest gates stay read-only", async ({ page, browser }) => {
  test.setTimeout(120_000);

  await page.goto("/messages");
  await expect(page.locator("main").getByText("Sign in to view your messages.")).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Sign in" })).toBeVisible();

  await page.goto("/messages/new");
  await expect(page.locator("main").getByText("Sign in to send messages.")).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Sign in" })).toBeVisible();

  await page.goto("/messages/settings");
  await expect(
    page.locator("main").getByText("Sign in to manage your message settings."),
  ).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Sign in" })).toBeVisible();

  await page.goto("/messages/settings/confirm?token=abc");
  const confirmMain = page.locator("main");
  await expect(confirmMain.getByRole("heading", { name: "Confirm email address" })).toBeVisible();
  await expect(
    confirmMain.getByText("Sign in in another tab, then reload this page."),
  ).toBeVisible();
  await expect(confirmMain.getByRole("link", { name: /sign in/i })).toHaveCount(0);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute(
    "content",
    "no-referrer",
  );
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

  const before = await getMessageServiceStats();
  const guest = await createMessagePeer(runId);
  const guestContext = await browser.newContext();
  try {
    const guestPage = await guestContext.newPage();
    await signInAs(guestPage, guest.username, guest.password);
    await guestPage.goto("/messages");
    await expect(guestPage.getByRole("heading", { name: "Messages" })).toBeVisible();
    await expect(guestPage.getByText("No messages.", { exact: true })).toBeVisible();

    await guestPage.goto("/messages/new");
    await expect(guestPage.getByLabel("To (username)")).toBeVisible();
    await expect(guestPage.getByRole("button", { name: "Send message" })).toBeVisible();

    await guestPage.goto("/messages/settings");
    await expect(guestPage.getByText("No forwarding address saved.")).toBeVisible();
    await expect(guestPage.getByText("Forwarding is disabled.")).toBeVisible();

    await guestPage.goto("/admin/messages");
    await expect(guestPage).toHaveURL(/\/login$/);
  } finally {
    await guestContext.close();
    await deleteMessagePeer(guest.sub);
  }

  const after = await getMessageServiceStats();
  expect(after.storage.addresses).toBe(before.storage.addresses);
  expect(after.storage.preferences).toBe(before.storage.preferences);
});

test("cross-user point-to-point labels, reply, and display name update", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const peer = await createMessagePeer(runId);
  const peerContext = await browser.newContext();

  try {
    await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
    await page.goto("/messages/new");
    await expect(page.locator('input[name="recipient"]')).toHaveCount(1);
    await expect(
      page.locator(
        'input[name="recipients"], input[name="cc"], input[name="bcc"], textarea[name="recipients"]',
      ),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /broadcast/i })).toHaveCount(0);

    const subject = `Point to point ${runId}`;
    const body = `Admin message body ${runId}`;
    await page.getByLabel("To (username)").fill(peer.username);
    await page.getByLabel("Subject").fill(subject);
    await page.getByLabel("Message", { exact: true }).fill(body);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);
    adminSentMessageId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(adminSentMessageId).not.toBe("");

    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    await expect(page.locator(".message-body")).toContainText(body);
    const deliveries = page.locator('section[aria-labelledby="deliveries-heading"]');
    await expect(deliveries.locator(".message-sender")).toHaveText(peer.displayName);
    await expect(deliveries.locator(".badge-admin")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(peer.sub);
    await expect(page.locator("body")).not.toContainText(admin.sub);

    await page.goto("/messages/outbox");
    await expect(cardWithSubject(page, subject)).toBeVisible();

    const peerPage = await peerContext.newPage();
    await signInAs(peerPage, peer.username, peer.password);
    await peerPage.goto("/messages");
    const inboxCard = cardWithSubject(peerPage, subject);
    await expect(inboxCard).toBeVisible();
    await expect(inboxCard.locator(".message-sender")).toHaveText(admin.name);
    await expect(inboxCard.locator(".badge-admin")).toHaveText("Admin");
    await inboxCard.locator(".message-card-link").click();
    await expect(peerPage).toHaveURL(/\/messages\/[0-9a-f-]+$/);
    await expect(peerPage.getByRole("heading", { name: subject })).toBeVisible();
    await expect(peerPage.locator(".message-body")).toContainText(body);
    const from = peerPage.locator(".message-meta-list").first();
    await expect(from).toContainText(admin.name);
    await expect(from.locator(".badge-admin")).toHaveText("Admin");
    await expect(peerPage.locator("body")).not.toContainText(admin.sub);
    await expect(peerPage.locator("body")).not.toContainText(peer.sub);

    const replyLink = peerPage.getByRole("link", { name: "Reply" });
    await expect(replyLink).toBeVisible();
    await replyLink.click();
    await expect(peerPage).toHaveURL(/\/messages\/new\?/);
    await expect(peerPage.getByLabel("To (username)")).toHaveValue(admin.username);
    await expect(peerPage.getByLabel("Subject")).toHaveValue(`Re: ${subject}`);
    const replyBody = `Peer reply body ${runId}`;
    await peerPage.getByLabel("Message", { exact: true }).fill(replyBody);
    await peerPage.getByRole("button", { name: "Send message" }).click();
    await expect(peerPage).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);
    const peerDeliveries = peerPage.locator('section[aria-labelledby="deliveries-heading"]');
    await expect(peerDeliveries.locator(".message-sender")).toHaveText(admin.name);
    await expect(peerDeliveries.locator(".badge-admin")).toHaveText("Admin");

    await page.goto("/messages");
    const replyCard = cardWithSubject(page, `Re: ${subject}`);
    await expect(replyCard).toBeVisible();
    await expect(replyCard.locator(".message-sender")).toHaveText(peer.displayName);
    await expect(replyCard.locator(".badge-admin")).toHaveCount(0);
    await replyCard.locator(".message-card-link").click();
    await expect(page.getByRole("heading", { name: `Re: ${subject}` })).toBeVisible();
    await expect(page.locator(".message-body")).toContainText(replyBody);

    const adminReplyLink = page.getByRole("link", { name: "Reply" });
    await expect(adminReplyLink).toBeVisible();
    await adminReplyLink.click();
    await expect(page).toHaveURL(/\/messages\/new\?/);
    await expect(page.getByLabel("To (username)")).toHaveValue(peer.username);
    await expect(page.getByLabel("Subject")).toHaveValue(`Re: Re: ${subject}`);
    await page.getByLabel("Message", { exact: true }).fill(`Admin follow-up ${runId}`);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);

    await page.goto("/messages/outbox");
    const sentOriginal = cardWithSubject(page, subject);
    const sentFollowUp = cardWithSubject(page, `Re: Re: ${subject}`);
    await expect(sentOriginal).toBeVisible();
    await expect(sentFollowUp).toBeVisible();
    const originalHref = await sentOriginal.locator(".message-card-link").getAttribute("href");
    const followUpHref = await sentFollowUp.locator(".message-card-link").getAttribute("href");
    expect(originalHref).not.toBe(followUpHref);
    expect(await messageMainText(page)).not.toMatch(/thread/i);

    const updatedName = `Updated ${runId}`;
    await peerPage.goto("/messages/settings");
    await expect(
      peerPage.locator("p").filter({ hasText: "Current display name:" }),
    ).toContainText(peer.displayName);
    await peerPage.getByRole("textbox", { name: "Display name" }).fill(updatedName);
    await peerPage.getByRole("button", { name: "Save display name" }).click();
    await expect(peerPage.getByText("Display name saved.")).toBeVisible();
    await peerPage.reload();
    await expect(
      peerPage.locator("p").filter({ hasText: "Current display name:" }),
    ).toContainText(updatedName);
    await expect(peerPage.getByRole("textbox", { name: "Display name" })).toHaveValue(updatedName);
    expect(peerPage.url()).not.toContain(updatedName);
    expect(peerPage.url()).not.toContain(peer.displayName);

    await page.goto("/messages");
    const updatedReplyCard = cardWithSubject(page, `Re: ${subject}`);
    await expect(updatedReplyCard.locator(".message-sender")).toHaveText(updatedName);
    await updatedReplyCard.locator(".message-card-link").click();
    await expect(page.locator(".message-meta-list").first()).toContainText(updatedName);
    await expect(page.locator(".badge-admin")).toHaveCount(0);
    await expect(page.locator(".message-container")).not.toContainText(peer.displayName);
    expect(page.url()).not.toContain(updatedName);
  } finally {
    await peerContext.close();
    await deleteMessagePeer(peer.sub);
  }
});

test("self-send inbox transitions, archive, and delete", async ({ page }) => {
  test.setTimeout(180_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  const subject = `Self ${runId}`;
  const body = `Self body ${runId}`;

  await page.goto("/messages/new");
  await page.getByLabel("To (username)").fill(ADMIN_USERNAME);
  await page.getByLabel("Subject").fill(subject);
  await page.getByLabel("Message", { exact: true }).fill(body);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: subject })).toBeVisible();
  await expect(page.locator(".message-body")).toContainText(body);
  const deliveries = page.locator('section[aria-labelledby="deliveries-heading"]');
  await expect(deliveries.locator(".message-sender")).toHaveText("You");
  await expect(deliveries.locator(".badge-admin")).toHaveCount(0);
  const emailJobs = page.locator('section[aria-labelledby="email-jobs-heading"]');
  await expect(emailJobs).toBeVisible();
  await expect(emailJobs).toContainText(/No email jobs\.|Skipped/);

  await page.goto("/messages/outbox");
  await expect(cardWithSubject(page, subject)).toBeVisible();

  await page.goto("/messages");
  const inboxCard = cardWithSubject(page, subject);
  await expect(inboxCard).toBeVisible();
  await expect(inboxCard).toContainText("Unread");
  await inboxCard.locator(".message-card-link").click();
  await expect(page.getByRole("heading", { name: subject })).toBeVisible();
  await expect(page.locator(".message-body")).toContainText(body);

  await page.getByRole("button", { name: "Mark read" }).click();
  await expect(page.getByRole("button", { name: "Mark unread" })).toBeVisible();
  await expect(page.locator(".message-meta-list")).toContainText("Read");
  await page.getByRole("button", { name: "Mark unread" }).click();
  await expect(page.getByRole("button", { name: "Mark read" })).toBeVisible();
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByRole("button", { name: "Mark read" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark unread" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Move to inbox" })).toHaveCount(0);
  await expect(page.locator(".message-meta-list")).toContainText("Archived");

  await page.goto("/messages?state=archived");
  const archivedCard = cardWithSubject(page, subject);
  await expect(archivedCard).toBeVisible();
  await archivedCard.locator(".message-card-link").click();
  await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark read" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark unread" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Move to inbox" })).toHaveCount(0);
  await page.getByRole("button", { name: "Mark read" }).click();
  await expect(page.locator(".message-meta-list")).toContainText("Read");

  await page.goto("/messages");
  const activeCard = cardWithSubject(page, subject);
  await expect(activeCard).toBeVisible();
  await expect(activeCard).toContainText("Read");
  await page.goto("/messages?state=archived");
  await expect(cardWithSubject(page, subject)).toHaveCount(0);

  await page.goto("/messages");
  await cardWithSubject(page, subject).locator(".message-card-link").click();
  acceptDialogs(page);
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page).toHaveURL(/\/messages$/);
  await expect(cardWithSubject(page, subject)).toHaveCount(0);
  await page.goto("/messages?state=archived");
  await expect(cardWithSubject(page, subject)).toHaveCount(0);
  await page.goto("/messages/outbox");
  await expect(cardWithSubject(page, subject)).toBeVisible();
});

test("inbox pagination keeps cursors in a bounded stack", async ({ page }) => {
  test.setTimeout(180_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  const seeded = await seedInboxDeliveries(105);
  seededDeliveryId = seeded.deliveryIds[0] ?? "";
  seededSubjects = seeded.subjects;
  expect(seededDeliveryId).not.toBe("");
  expect(seededSubjects).toHaveLength(105);

  await page.goto("/messages");
  await expect(page.locator(".message-card").first()).toBeVisible();
  expect(await page.locator(".message-card").count()).toBeLessThanOrEqual(20);
  await expect(page.getByRole("link", { name: "Next" })).toBeVisible();

  const seenSubjects: string[] = [];
  async function collectPage(): Promise<void> {
    const subjects = await page.locator(".message-card .message-subject").allInnerTexts();
    expect(subjects.length).toBeLessThanOrEqual(20);
    seenSubjects.push(...subjects);
  }

  await collectPage();
  await page.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/cursor=/);
  assertSealedCursor(page.url());
  await expect(page.getByRole("link", { name: "Previous" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Start over" })).toBeVisible();
  await collectPage();

  await page.getByRole("link", { name: "Previous" }).click();
  await page.waitForURL(
    (url) => url.pathname === "/messages" && url.search === "",
  );
  await expect(page.getByRole("link", { name: "Previous" })).toHaveCount(0);

  await page.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/cursor=/);
  assertSealedCursor(page.url());
  let pages = 1;
  while ((await page.getByRole("link", { name: "Next" }).count()) > 0) {
    pages += 1;
    expect(pages).toBeLessThan(10);
    const previousUrl = page.url();
    await page.getByRole("link", { name: "Next" }).click();
    await page.waitForURL((url) => url.toString() !== previousUrl);
    assertSealedCursor(page.url());
    await collectPage();
  }

  for (const subject of seededSubjects) {
    expect(
      seenSubjects.filter((seen) => seen === subject),
      `${subject} should appear exactly once across pages`,
    ).toHaveLength(1);
  }

  await page.getByRole("link", { name: "Start over" }).click();
  await page.waitForURL(
    (url) => url.pathname === "/messages" && url.search === "",
  );
  expect(page.url()).not.toContain("cursor=");

  await page.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/cursor=/);
  assertSealedCursor(page.url());
  await page
    .locator(".message-nav")
    .getByRole("link", { name: "Archived", exact: true })
    .click();
  await page.waitForURL(/\/messages\?state=archived$/);
  expect(page.url()).not.toContain("cursor=");
  await page
    .locator(".message-nav")
    .getByRole("link", { name: "Inbox", exact: true })
    .click();
  await page.waitForURL((url) => url.pathname === "/messages" && url.search === "");
  expect(page.url()).not.toContain("cursor=");
});

test("address verification, cooldown, forwarding, and removal", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.goto("/messages/settings");

  if ((await page.getByRole("button", { name: "Remove address" }).count()) > 0) {
    acceptDialogs(page);
    await page.getByRole("button", { name: "Remove address" }).click();
    await expect(page.getByText("No forwarding address saved.")).toBeVisible();
  }
  if ((await page.getByRole("button", { name: "Disable forwarding" }).count()) > 0) {
    await page.getByRole("button", { name: "Disable forwarding" }).click();
    await expect(page.getByText("Forwarding is disabled.")).toBeVisible();
  }

  const address = `e2e-${runId}@example.test`;
  await page.getByLabel("Forwarding email address").fill(address);
  await page.getByRole("button", { name: "Save address" }).click();
  await expect(page.getByText("Not verified")).toBeVisible();
  await expect(
    page.locator('section[aria-labelledby="address-heading"]'),
  ).toContainText(address);

  const verification = await waitForMail({
    to: address,
    subject: "Confirm your email address",
  });
  expect(verification.confirm).not.toBeNull();
  const confirm = verification.confirm;
  if (!confirm) throw new Error("verification mail did not contain a confirm link");
  expect(confirm.origin).toBe(appOrigin());
  expect(verification.links).toContain(confirm.link);

  const confirmContext = await browser.newContext();
  try {
    const confirmPage = await confirmContext.newPage();
    await confirmPage.goto(confirm.link);
    await expect(
      confirmPage.getByRole("heading", { name: "Confirm email address" }),
    ).toBeVisible();
    await expect(
      confirmPage.getByText("Sign in in another tab, then reload this page."),
    ).toBeVisible();
    const signInTab = await confirmContext.newPage();
    await signInAs(signInTab, ADMIN_USERNAME, ADMIN_PASSWORD);
    await confirmPage.reload();
    await expect(
      confirmPage.getByRole("button", { name: "Confirm email address" }),
    ).toBeVisible();
    expect(await confirmPage.locator("body").innerText()).not.toContain(confirm.token);
    await expect(confirmPage.locator('meta[name="referrer"]')).toHaveAttribute(
      "content",
      "no-referrer",
    );
    await expect(confirmPage.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
    await confirmPage.getByRole("button", { name: "Confirm email address" }).click();
    await expect(confirmPage).toHaveURL(/\/messages\/settings\?verified=1$/);
    await expect(confirmPage.getByText("Email address verified.")).toBeVisible();
    await expect(confirmPage.getByText("Verified", { exact: true })).toBeVisible();
    expect(await messageMainText(confirmPage)).not.toContain(confirm.token);
  } finally {
    await confirmContext.close();
  }

  await page.reload();
  await expect(page.getByText("Verified", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Enable forwarding" }).click();
  await expect(page.getByText("Forwarding is enabled.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Disable forwarding" })).toBeVisible();

  const forwardSubject = `Forward ${runId}`;
  const forwardBody = `Forwarded body ${runId}`;
  await page.goto("/messages/new");
  await expect(page.getByLabel("Forward a copy to my email")).toBeVisible();
  await page.getByLabel("To (username)").fill(ADMIN_USERNAME);
  await page.getByLabel("Subject").fill(forwardSubject);
  await page.getByLabel("Message", { exact: true }).fill(forwardBody);
  await page.getByLabel("Forward a copy to my email").check();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);
  const forwardMessageId = new URL(page.url()).pathname.split("/").pop() ?? "";

  const forwardMail = await waitForMail({ to: address, subject: forwardSubject });
  expect(forwardMail.text).toContain(forwardBody);
  const jobs = await waitForOutboxEmailJobState(page, forwardMessageId, {
    purpose: "forward",
    state: "sent",
  });
  const job = jobs.find((candidate) => candidate.purpose === "forward");
  expect(job).toMatchObject({
    purpose: "forward",
    state: "sent",
    attempts: 1,
  });
  expect(job?.sentAt).toBeTruthy();
  expect(job?.createdAt).toBeTruthy();
  expect(job?.updatedAt).toBeTruthy();
  expect(job).not.toHaveProperty("skipReason");
  expect(job).not.toHaveProperty("lastError");
  const jobsText = await page
    .locator('section[aria-labelledby="email-jobs-heading"]')
    .innerText();
  expect(jobsText).not.toContain(address);
  expect(jobsText).not.toContain(admin.sub);
  expect(jobsText).not.toContain("authSub");
  expect(jobsText).not.toContain("idempotency");
  expect(jobsText).not.toContain("deliveryId");
  expect(jobsText).not.toContain("toAddress");
  expect(jobsText).not.toContain("leasedUntil");
  const outboxDetailText = await messageMainText(page);
  expect(outboxDetailText).not.toContain(address);
  expect(outboxDetailText).not.toContain(admin.sub);
  expect(outboxDetailText).not.toContain("idempotency");

  await page.goto("/messages/settings");
  acceptDialogs(page);
  await page.getByRole("button", { name: "Remove address" }).click();
  await expect(page.getByText("No forwarding address saved.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Disable forwarding" })).toBeVisible();

  const secondAddress = `e2e-resend-${runId}@example.test`;
  await page.getByLabel("Forwarding email address").fill(secondAddress);
  await page.getByRole("button", { name: "Save address" }).click();
  await expect(page.getByText("Not verified")).toBeVisible();
  await expect(
    page.locator('section[aria-labelledby="address-heading"]'),
  ).toContainText(secondAddress);

  await page.getByRole("button", { name: "Resend verification email" }).click();
  await expect(addressStatus(page)).toContainText(
    /Too many requests\. Try again in \d+ seconds\./,
  );

  const initialResendMail = await waitForMail({
    to: secondAddress,
    subject: "Confirm your email address",
  });
  const priorToken = initialResendMail.confirm?.token;
  expect(priorToken).toBeTruthy();
  await clearMail();

  const deadline = Date.now() + 25_000;
  let newMail: Awaited<ReturnType<typeof waitForMail>> | null = null;
  while (Date.now() < deadline) {
    const resend = page.getByRole("button", { name: "Resend verification email" });
    const actionResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/messages/settings",
    );
    await resend.click();
    await actionResponse;
    await expect(resend).toBeEnabled({ timeout: 10_000 });
    const status = await addressStatus(page).innerText();
    const capturedResend = (await readCapturedMail()).some((mail) => {
      const decoded = decodeCapturedMail(mail);
      if (decoded.subject !== "Confirm your email address") return false;
      if (decoded.confirm?.token === undefined || decoded.confirm.token === priorToken) {
        return false;
      }
      return (
        mail.to.some((value) => value.toLowerCase() === secondAddress.toLowerCase()) ||
        decoded.recipients.some((value) => value.toLowerCase() === secondAddress.toLowerCase())
      );
    });
    if (status.includes("Verification email sent.") || capturedResend) {
      newMail = await waitForMail({
        to: secondAddress,
        subject: "Confirm your email address",
        excludeTokens: priorToken ? [priorToken] : [],
        timeoutMs: Math.max(1_000, deadline - Date.now()),
      });
      break;
    }
    await page.waitForTimeout(1_000);
  }
  expect(newMail).not.toBeNull();
  expect(newMail?.confirm?.token).toBeTruthy();
  expect(newMail?.confirm?.token).not.toBe(priorToken);

  acceptDialogs(page);
  await page.getByRole("button", { name: "Remove address" }).click();
  await expect(page.getByText("No forwarding address saved.")).toBeVisible();
  await page.getByRole("button", { name: "Disable forwarding" }).click();
  await expect(page.getByText("Forwarding is disabled.")).toBeVisible();
  await page.goto("/messages/new");
  await expect(page.getByLabel("Forward a copy to my email")).toHaveCount(0);
});

test("admin label catalog validates label grammar and saves visibility labels", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.goto("/admin/messages");
  await waitForReactHydration(page, "#message-label-catalog");
  const textarea = page.getByLabel("Label catalog JSON");
  const capInput = page.getByLabel("Non-admin group member limit cap");
  const originalCatalog = JSON.parse(await textarea.inputValue()) as LabelCatalogJson;
  await expect(capInput).toHaveValue("20");

  const invalidLabelCatalog = {
    ...originalCatalog,
    groups: [
      ...originalCatalog.groups,
      {
        label: "Invalid Label",
        displayName: "Invalid",
        kind: "room",
        postPolicy: "members",
        memberVisibility: "members",
        createPolicy: "users",
        defaultForwardToEmail: false,
      },
    ],
  };
  const saveButton = page.getByRole("button", { name: "Save label catalog" });
  const invalidCatalogJson = JSON.stringify(invalidLabelCatalog);
  await textarea.fill(invalidCatalogJson);
  await expect(textarea).toHaveValue(invalidCatalogJson);
  await saveButton.click();
  await expect(page.getByText(/label must be a lowercase label token/)).toBeVisible();
  // React resets uncontrolled form fields once a form action completes, so
  // wait for the button to settle and re-fill before the next submission.
  await expect(saveButton).toBeEnabled();

  const nextCatalog = {
    ...originalCatalog,
    groups: [
      ...originalCatalog.groups.filter((group) => group.label !== "private"),
      { ...PRIVATE_GROUP_LABEL },
    ],
  };
  await textarea.fill(JSON.stringify(nextCatalog, null, 2));
  await capInput.fill("0");
  await saveButton.click();
  await expect(
    page.getByText(/non-admin group member cap must be 1–1,?000/),
  ).toBeVisible();
  await expect(saveButton).toBeEnabled();

  await textarea.fill(JSON.stringify(nextCatalog, null, 2));
  await capInput.fill("20");
  await saveButton.click();
  await expect(page.getByText("Label catalog saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Label catalog JSON")).toHaveValue(/"label": "private"/);
});

test("durable groups: membership, visibility, and group fan-out", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await ensurePrivateLabel(page);
  const peerA = await createMessagePeer(`${runId}ga`);
  const peerB = await createMessagePeer(`${runId}gb`);
  const peerC = await createMessagePeer(`${runId}gc`);
  const peerAContext = await browser.newContext();
  const peerBContext = await browser.newContext();
  const peerCContext = await browser.newContext();
  const peerAPage = await peerAContext.newPage();
  const peerBPage = await peerBContext.newPage();
  const peerCPage = await peerCContext.newPage();
  try {
    await signInAs(peerAPage, peerA.username, peerA.password);
    await signInAs(peerBPage, peerB.username, peerB.password);
    await signInAs(peerCPage, peerC.username, peerC.password);

    await page.goto("/messages/groups");
    await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
    await page.getByLabel("Group label").selectOption("general");
    await page.getByLabel("Member limit").fill("10");
    await page.getByRole("button", { name: "Create group" }).click();
    await expect(page).toHaveURL(/\/messages\/groups\/[0-9a-f-]+$/);
    generalGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(generalGroupId).not.toBe("");
    const groupDetail = page.locator("article.message-detail");
    await expect(groupDetail).toContainText("General");
    await expect(groupDetail).toContainText("Any member can post");
    await expect(groupDetail).toContainText("Members can view the directory");

    const addForm = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Add members" }) });
    await addForm
      .getByLabel("Add members (usernames)")
      .fill(`${peerA.username} ${peerB.username} ${peerC.username}`);
    await addForm.getByRole("button", { name: "Add members" }).click();
    await expect(addForm.locator(".message-status")).toHaveText(
      /Added 3; unchanged 0\. Member count 4\./,
    );

    const removeForm = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Remove members" }) });
    await removeForm.getByLabel("Remove members (usernames)").fill(peerC.username);
    await removeForm.getByRole("button", { name: "Remove members" }).click();
    await expect(removeForm.locator(".message-status")).toHaveText(
      /Removed 1; unchanged 0\. Member count 3\./,
    );

    await addForm.getByLabel("Add members (usernames)").fill(peerC.username);
    await addForm.getByRole("button", { name: "Add members" }).click();
    await expect(addForm.locator(".message-status")).toHaveText(
      /Added 1; unchanged 0\. Member count 4\./,
    );

    const membersSection = page.locator(
      'section[aria-labelledby="group-members-heading"]',
    );
    for (const peer of [peerA, peerB, peerC]) {
      await expect(membersSection).toContainText(peer.displayName);
    }
    let text = await messageMainText(page);
    for (const sub of [admin.sub, peerA.sub, peerB.sub, peerC.sub]) {
      expect(text).not.toContain(sub);
    }

    await peerAPage.goto(`/messages/groups/${generalGroupId}`);
    const peerMembers = peerAPage.locator(
      'section[aria-labelledby="group-members-heading"]',
    );
    await expect(peerMembers).toContainText("You");
    await expect(peerMembers).toContainText(peerB.displayName);
    await expect(peerMembers).toContainText(peerC.displayName);
    await expect(peerAPage.getByRole("heading", { name: "Send to group" })).toBeVisible();
    await expect(
      peerAPage.getByRole("button", { name: "Send group message" }),
    ).toBeVisible();
    await expect(
      peerAPage.getByRole("heading", { name: "Manage members" }),
    ).toHaveCount(0);
    text = await messageMainText(peerAPage);
    for (const sub of [admin.sub, peerA.sub]) expect(text).not.toContain(sub);

    await page.goto("/messages/groups");
    await page.getByLabel("Group label").selectOption("private");
    await page.getByLabel("Member limit").fill("5");
    await page.getByRole("button", { name: "Create group" }).click();
    await expect(page).toHaveURL(/\/messages\/groups\/[0-9a-f-]+$/);
    const privateGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(privateGroupId).not.toBe("");
    await expect(page.locator("article.message-detail")).toContainText("Private Room");
    const privateAddForm = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Add members" }) });
    await privateAddForm.getByLabel("Add members (usernames)").fill(peerA.username);
    await privateAddForm.getByRole("button", { name: "Add members" }).click();
    await expect(privateAddForm.locator(".message-status")).toHaveText(
      /Added 1; unchanged 0\. Member count 2\./,
    );
    await expect(
      page.locator('section[aria-labelledby="group-members-heading"]'),
    ).toContainText(peerA.displayName);

    await peerAPage.goto(`/messages/groups/${privateGroupId}`);
    await expect(peerAPage.locator("article.message-detail")).toContainText("Private Room");
    const hiddenMembers = peerAPage.locator(
      'section[aria-labelledby="group-members-heading"]',
    );
    await expect(hiddenMembers).toContainText(
      "The member directory is hidden for this group.",
    );
    await expect(hiddenMembers.locator(".message-detail-card")).toHaveCount(0);
    await expect(
      peerAPage.getByRole("button", { name: "Send group message" }),
    ).toBeVisible();

    await page.goto("/messages/groups");
    await page.getByLabel("Group label").selectOption("announcements");
    await page.getByLabel("Member limit").fill("5");
    await page.getByRole("button", { name: "Create group" }).click();
    await expect(page).toHaveURL(/\/messages\/groups\/[0-9a-f-]+$/);
    const announcementsGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(announcementsGroupId).not.toBe("");
    await expect(page.locator("article.message-detail")).toContainText("Announcements");
    await expect(page.locator("article.message-detail")).toContainText("List");
    const announcementsAddForm = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Add members" }) });
    await announcementsAddForm
      .getByLabel("Add members (usernames)")
      .fill(peerA.username);
    await announcementsAddForm.getByRole("button", { name: "Add members" }).click();
    await expect(announcementsAddForm.locator(".message-status")).toHaveText(
      /Added 1; unchanged 0\. Member count 2\./,
    );

    await peerAPage.goto(`/messages/groups/${announcementsGroupId}`);
    const announcementsMembers = peerAPage.locator(
      'section[aria-labelledby="group-members-heading"]',
    );
    await expect(announcementsMembers).toContainText("You");
    await expect(announcementsMembers).toContainText(admin.name);
    await expect(
      peerAPage.getByText("Only group owners can post in this group."),
    ).toBeVisible();
    await expect(
      peerAPage.getByRole("button", { name: "Send group message" }),
    ).toHaveCount(0);

    await page.goto(`/messages/groups/${announcementsGroupId}`);
    await expect(page.locator("article.message-detail")).toContainText("Announcements");
    acceptDialogs(page);
    await page.getByRole("button", { name: "Delete group" }).click();
    await expect(page).toHaveURL(/\/messages\/groups$/);
    await peerAPage.goto(`/messages/groups/${announcementsGroupId}`);
    await expect(peerAPage.locator("article.message-detail")).toContainText(
      "Announcements",
    );
    await expect(
      peerAPage.getByText(
        "This group is deleted; history stays readable and writes are disabled.",
      ),
    ).toBeVisible();
    await expect(
      peerAPage.getByRole("button", { name: "Send group message" }),
    ).toHaveCount(0);

    await page.goto(`/messages/groups/${generalGroupId}`);
    const groupSubject = `Group hello ${runId}`;
    const groupBody = `Group body ${runId}`;
    const groupSend = page.locator('section[aria-labelledby="group-send-heading"]');
    await groupSend.getByLabel("Subject").fill(groupSubject);
    await groupSend.getByLabel("Message").fill(groupBody);
    await groupSend.getByRole("button", { name: "Send group message" }).click();
    await expect(groupSend.locator(".message-status")).toContainText("Message sent.");

    await page.goto("/messages/outbox");
    const sentCard = cardWithSubject(page, groupSubject);
    await expect(sentCard).toBeVisible();
    await sentCard.locator(".message-card-link").click();
    await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);
    const outboxMessageId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(outboxMessageId).not.toBe("");
    await expect(page.getByRole("heading", { name: groupSubject })).toBeVisible();
    await expect(page.getByRole("link", { name: "General" })).toHaveAttribute(
      "href",
      `/messages/groups/${generalGroupId}`,
    );
    const fanoutText = await waitForFanoutComplete(page, outboxMessageId, 3);
    expect(fanoutText).toContain("Complete");
    const deliveriesSection = page.locator(
      'section[aria-labelledby="deliveries-heading"]',
    );
    for (const peer of [peerA, peerB, peerC]) {
      await expect(deliveriesSection).toContainText(peer.displayName);
    }
    text = await messageMainText(page);
    for (const sub of [admin.sub, peerA.sub, peerB.sub, peerC.sub]) {
      expect(text).not.toContain(sub);
    }
    expect(text).not.toContain("idempotency");
    await expect(page.getByRole("link", { name: "More deliveries" })).toHaveCount(0);

    await peerBPage.goto("/messages");
    const peerBCard = cardWithSubject(peerBPage, groupSubject);
    await expect(peerBCard).toBeVisible();
    await expect(peerBCard.locator(".message-sender")).toHaveText(admin.name);
    await expect(peerBCard.locator(".badge-admin")).toHaveText("Admin");
    await peerBCard.locator(".message-card-link").click();
    await expect(
      peerBPage.getByRole("heading", { name: groupSubject }),
    ).toBeVisible();
    await expect(peerBPage.getByRole("link", { name: "General" })).toHaveAttribute(
      "href",
      `/messages/groups/${generalGroupId}`,
    );
  } finally {
    await peerAContext.close();
    await peerBContext.close();
    await peerCContext.close();
    await deleteMessagePeer(peerA.sub);
    await deleteMessagePeer(peerB.sub);
    await deleteMessagePeer(peerC.sub);
  }
});

test("group and standalone threads enforce delivery-filtered private replies", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  const peerA = await createMessagePeer(`${runId}ta`);
  const peerB = await createMessagePeer(`${runId}tb`);
  const peerC = await createMessagePeer(`${runId}tc`);
  const peerAContext = await browser.newContext();
  const peerBContext = await browser.newContext();
  const peerCContext = await browser.newContext();
  const peerAPage = await peerAContext.newPage();
  const peerBPage = await peerBContext.newPage();
  const peerCPage = await peerCContext.newPage();
  try {
    await signInAs(peerAPage, peerA.username, peerA.password);
    await signInAs(peerBPage, peerB.username, peerB.password);
    await signInAs(peerCPage, peerC.username, peerC.password);

    await page.goto("/messages/groups");
    await page.getByLabel("Group label").selectOption("general");
    await page.getByLabel("Member limit").fill("10");
    await page.getByRole("button", { name: "Create group" }).click();
    await expect(page).toHaveURL(/\/messages\/groups\/[0-9a-f-]+$/);
    const threadGroupId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(threadGroupId).not.toBe("");
    const addForm = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Add members" }) });
    await addForm
      .getByLabel("Add members (usernames)")
      .fill(`${peerA.username} ${peerB.username} ${peerC.username}`);
    await addForm.getByRole("button", { name: "Add members" }).click();
    // The shared "general" group may already exist from earlier serial tests
    // via create-or-get, so assert the addition without assuming a fresh group.
    await expect(addForm.locator(".message-status")).toHaveText(
      /Added 3; unchanged 0\. Member count \d+\./,
    );

    const rootSubject = `Thread root ${runId}`;
    const rootBody = `Thread root body ${runId}`;
    const groupSend = page.locator('section[aria-labelledby="group-send-heading"]');
    await groupSend.getByLabel("Subject").fill(rootSubject);
    await groupSend.getByLabel("Message").fill(rootBody);
    await groupSend.getByRole("button", { name: "Send group message" }).click();
    await expect(groupSend.locator(".message-status")).toContainText("Message sent.");
    await page.goto("/messages/outbox");
    const rootCard = cardWithSubject(page, rootSubject);
    await expect(rootCard).toBeVisible();
    await rootCard.locator(".message-card-link").click();
    await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);
    const rootOutboxId = new URL(page.url()).pathname.split("/").pop() ?? "";
    await waitForFanoutComplete(page, rootOutboxId);

    await peerAPage.goto("/messages");
    const inboxCard = cardWithSubject(peerAPage, rootSubject);
    await expect(inboxCard).toBeVisible();
    await inboxCard.locator(".message-card-link").click();
    await expect(peerAPage).toHaveURL(/\/messages\/[0-9a-f-]+$/);
    await expect(
      peerAPage.getByRole("heading", { name: rootSubject }),
    ).toBeVisible();
    await expect(peerAPage.getByRole("link", { name: "General" })).toHaveAttribute(
      "href",
      `/messages/groups/${threadGroupId}`,
    );
    const startSection = peerAPage.locator(
      'section[aria-labelledby="start-thread-heading"]',
    );
    await expect(startSection).toBeVisible();
    await expect(
      startSection.getByText(
        "Starts a group thread; the first message is sent to the current group snapshot.",
      ),
    ).toBeVisible();
    await startSection.getByLabel("Thread label").selectOption("general");
    await startSection.getByLabel("Subject").fill(`Re: ${rootSubject}`);
    const firstReply = `First thread reply ${runId}`;
    await startSection.getByLabel("First reply").fill(firstReply);
    await startSection.getByRole("button", { name: "Start thread" }).click();
    await expect(peerAPage).toHaveURL(/\/messages\/threads\/[0-9a-f-]+$/);
    groupThreadId = new URL(peerAPage.url()).pathname.split("/").pop() ?? "";
    expect(groupThreadId).not.toBe("");
    await expect(peerAPage.locator("article.message-detail")).toContainText(
      "Group thread",
    );
    const groupThreadMessages = peerAPage.locator(
      'section[aria-labelledby="thread-messages-heading"]',
    );
    await expect(groupThreadMessages).toContainText(rootSubject);
    await expect(groupThreadMessages).toContainText(firstReply);

    const replyForm = peerAPage.locator(
      'section[aria-labelledby="thread-reply-heading"]',
    );
    const privateSubject = `Private reply ${runId}`;
    const privateBody = `Only peer B ${runId}`;
    await expect(
      replyForm.getByRole("option", { name: "Reply to group" }),
    ).toHaveCount(1);
    await expect(
      replyForm.getByRole("option", {
        name: "Reply to selected members (this message only)",
      }),
    ).toHaveCount(1);
    await expect(
      replyForm.getByText(/group roster is unchanged/),
    ).toBeVisible();
    await replyForm.getByLabel("Recipients").selectOption("specific");
    await expect(
      replyForm.getByRole("group", {
        name: "Reply to selected members (this message only)",
      }),
    ).toBeVisible();
    await replyForm
      .locator(`input[name="recipients"][value="${peerB.username}"]`)
      .check();
    await replyForm.getByLabel("Subject").fill(privateSubject);
    await replyForm.getByLabel("Reply", { exact: true }).fill(privateBody);
    const replyResponse = peerAPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/messages/threads/${groupThreadId}`,
    );
    await replyForm.getByRole("button", { name: "Send reply" }).click();
    await replyResponse;
    await peerAPage.reload();
    await expect(
      peerAPage.locator('section[aria-labelledby="thread-messages-heading"]'),
    ).toContainText(privateSubject);
    await expect(
      peerAPage.locator('section[aria-labelledby="thread-messages-heading"]'),
    ).toContainText(privateBody);

    await peerBPage.goto(`/messages/threads/${groupThreadId}`);
    const peerBMessages = peerBPage.locator(
      'section[aria-labelledby="thread-messages-heading"]',
    );
    await expect(peerBMessages).toContainText(privateSubject);
    await expect(peerBMessages).toContainText(privateBody);
    for (const sub of [admin.sub, peerA.sub, peerB.sub, peerC.sub]) {
      expect(await messageMainText(peerBPage)).not.toContain(sub);
    }

    for (const viewerPage of [peerCPage, page]) {
      await viewerPage.goto(`/messages/threads/${groupThreadId}`);
      const visible = viewerPage.locator(
        'section[aria-labelledby="thread-messages-heading"]',
      );
      await expect(visible).toContainText(rootSubject);
      await expect(visible).toContainText(firstReply);
      await expect(visible).not.toContainText(privateSubject);
      await expect(visible).not.toContainText(privateBody);
    }

    await peerCPage.goto(`/messages/groups/${threadGroupId}`);
    const peerCGroupMessages = peerCPage.locator(
      'section[aria-labelledby="group-messages-heading"]',
    );
    await expect(peerCGroupMessages).toContainText(rootSubject);
    await expect(peerCGroupMessages).not.toContainText(privateSubject);

    await peerBPage.goto("/messages");
    await expect(cardWithSubject(peerBPage, privateSubject)).toBeVisible();
    await peerCPage.goto("/messages");
    await expect(cardWithSubject(peerCPage, privateSubject)).toHaveCount(0);
    await page.goto("/messages");
    await expect(cardWithSubject(page, privateSubject)).toHaveCount(0);

    const directSubject = `Direct root ${runId}`;
    await page.goto("/messages/new");
    await page.getByLabel("To (username)").fill(peerA.username);
    await page.getByLabel("Subject").fill(directSubject);
    await page.getByLabel("Message", { exact: true }).fill(`Direct body ${runId}`);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);

    await peerAPage.goto("/messages");
    const directCard = cardWithSubject(peerAPage, directSubject);
    await expect(directCard).toBeVisible();
    await directCard.locator(".message-card-link").click();
    await expect(peerAPage).toHaveURL(/\/messages\/[0-9a-f-]+$/);
    const standaloneStart = peerAPage.locator(
      'section[aria-labelledby="start-thread-heading"]',
    );
    await expect(standaloneStart).toBeVisible();
    await expect(
      standaloneStart.getByText(
        "Starts a standalone thread with the existing participants.",
      ),
    ).toBeVisible();
    await standaloneStart.getByLabel("Thread label").selectOption("general");
    await standaloneStart.getByLabel("Subject").fill(`Re: ${directSubject}`);
    const standaloneReply = `Standalone first reply ${runId}`;
    await standaloneStart.getByLabel("First reply").fill(standaloneReply);
    await standaloneStart.getByRole("button", { name: "Start thread" }).click();
    await expect(peerAPage).toHaveURL(/\/messages\/threads\/[0-9a-f-]+$/);
    standaloneThreadId = new URL(peerAPage.url()).pathname.split("/").pop() ?? "";
    expect(standaloneThreadId).not.toBe("");
    await expect(peerAPage.locator("article.message-detail")).toContainText(
      "Standalone thread",
    );
    const participants = peerAPage.locator(
      'section[aria-labelledby="thread-participants-heading"]',
    );
    await expect(participants).toContainText("You");
    await expect(participants).toContainText(admin.name);
    const standaloneMessages = peerAPage.locator(
      'section[aria-labelledby="thread-messages-heading"]',
    );
    await expect(standaloneMessages).toContainText(directSubject);
    await expect(standaloneMessages).toContainText(standaloneReply);

    const standaloneReplyForm = peerAPage.locator(
      'section[aria-labelledby="thread-reply-heading"]',
    );
    const standalonePrivateSubject = `Standalone private ${runId}`;
    const standalonePrivateBody = `Only admin ${runId}`;
    await expect(
      standaloneReplyForm.getByRole("option", {
        name: "Reply to thread participants",
      }),
    ).toHaveCount(1);
    await expect(
      standaloneReplyForm.getByRole("option", { name: "Add participants" }),
    ).toHaveCount(1);
    await expect(
      standaloneReplyForm.getByText(/future replies to the thread include them/),
    ).toBeVisible();
    await standaloneReplyForm.getByLabel("Recipients").selectOption("specific");
    await expect(
      standaloneReplyForm.getByRole("group", { name: "Add participants" }),
    ).toBeVisible();
    await standaloneReplyForm
      .locator(`input[name="recipients"][value="${ADMIN_USERNAME}"]`)
      .check();
    await standaloneReplyForm
      .getByLabel("Subject")
      .fill(standalonePrivateSubject);
    await standaloneReplyForm
      .getByLabel("Reply", { exact: true })
      .fill(standalonePrivateBody);
    const standaloneResponse = peerAPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/messages/threads/${standaloneThreadId}`,
    );
    await standaloneReplyForm.getByRole("button", { name: "Send reply" }).click();
    await standaloneResponse;
    await peerAPage.reload();
    await expect(
      peerAPage.locator('section[aria-labelledby="thread-messages-heading"]'),
    ).toContainText(standalonePrivateSubject);
    await expect(
      peerAPage.locator('section[aria-labelledby="thread-messages-heading"]'),
    ).toContainText(standalonePrivateBody);

    await page.goto(`/messages/threads/${standaloneThreadId}`);
    const adminStandaloneMessages = page.locator(
      'section[aria-labelledby="thread-messages-heading"]',
    );
    await expect(adminStandaloneMessages).toContainText(standalonePrivateSubject);
    await expect(adminStandaloneMessages).toContainText(standalonePrivateBody);
    await expect(
      page.locator('section[aria-labelledby="thread-participants-heading"]'),
    ).toContainText(peerA.displayName);
    const adminThreadText = await messageMainText(page);
    for (const sub of [admin.sub, peerA.sub]) {
      expect(adminThreadText).not.toContain(sub);
    }
  } finally {
    await peerAContext.close();
    await peerBContext.close();
    await peerCContext.close();
    await deleteMessagePeer(peerA.sub);
    await deleteMessagePeer(peerB.sub);
    await deleteMessagePeer(peerC.sub);
  }
});

test("durable all-active broadcast stays owner-only, isolates another admin's sweep, and sends once without a group", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  acceptDialogs(page);
  const peer1 = await createMessagePeer(`${runId}b1`);
  const peer2 = await createMessagePeer(`${runId}b2`);
  const admin2Username = `e2eadmin2${runId}`.toLowerCase();
  const admin2Password = `e2e-admin2-password-${runId}`;
  const admin2DisplayName = `Second Admin ${runId}`;
  let admin2Created = false;
  const peer1Context = await browser.newContext();
  const peer2Context = await browser.newContext();
  const admin2Context = await browser.newContext();
  const peer1Page = await peer1Context.newPage();
  const peer2Page = await peer2Context.newPage();
  const admin2Page = await admin2Context.newPage();
  try {
    await signInAs(peer1Page, peer1.username, peer1.password);
    await signInAs(peer2Page, peer2.username, peer2.password);

    await page.goto("/admin/users");
    await page.fill("#new-user-username", admin2Username);
    await page.fill("#new-user-name", admin2DisplayName);
    await page.fill("#new-user-password", admin2Password);
    await page.selectOption("#new-user-role", "admin");
    await page.getByRole("button", { name: "Create user" }).click();
    await expect(page.locator("tr", { hasText: admin2Username })).toContainText("admin");
    admin2Created = true;
    const admin2Sub = await getAuthUserSub(admin2Username);
    await signInAs(admin2Page, admin2Username, admin2Password);
    acceptDialogs(admin2Page);

    await page.goto("/admin/messages/broadcast");
    await expect(
      page.getByRole("heading", { name: "All-active broadcast" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Start new broadcast" }).click();
    await expect(page).toHaveURL(/\/admin\/messages\/broadcast\?broadcast=[0-9a-f-]{36}$/);
    const broadcastUrl = page.url();
    const broadcastId = new URL(broadcastUrl).searchParams.get("broadcast") ?? "";
    expect(broadcastId).not.toBe("");
    const current = page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(current).toContainText("Scanning");
    await expect(current).not.toContainText("bc-");
    await expect(current.getByRole("link", { name: /broadcast group/i })).toHaveCount(0);
    const scanningPairs = await metaPairs(current);
    expect(scanningPairs["Status"]).toBe("Scanning");
    expect(scanningPairs["Broadcast ID"]).toBe(broadcastId);
    expect(scanningPairs["Explicit audience"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    const audienceId = scanningPairs["Explicit audience"];
    expect(scanningPairs["Audience entries"]).toBe("0");

    await page.reload();
    const reloadedPairs = await metaPairs(
      page.locator('section[aria-labelledby="current-broadcast-heading"]'),
    );
    expect(reloadedPairs["Status"]).toBe("Scanning");
    expect(reloadedPairs["Explicit audience"]).toBe(audienceId);

    // A second admin views A's broadcast read-only: metadata is visible, but
    // no advance/abandon controls or ownership-equivalent actions exist.
    await admin2Page.goto(broadcastUrl);
    const admin2Current = admin2Page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(admin2Current).toContainText("Scanning");
    expect((await metaPairs(admin2Current))["Explicit audience"]).toBe(audienceId);
    await expect(admin2Current).toContainText(
      "Only the admin who started this broadcast can continue or clean it up.",
    );
    await expect(admin2Page.getByRole("button", { name: "Scan next window" })).toHaveCount(0);
    await expect(admin2Page.getByRole("button", { name: "Abandon broadcast" })).toHaveCount(0);
    await expect(
      admin2Page.locator('section[aria-labelledby="broadcast-history-heading"]'),
    ).toContainText("Started by another admin");

    // B can start and abandon their own broadcast, but that must not sweep or
    // alter A's audience or record.
    await admin2Page.goto("/admin/messages/broadcast");
    await admin2Page.getByRole("button", { name: "Start new broadcast" }).click();
    await expect(admin2Page).toHaveURL(/\/admin\/messages\/broadcast\?broadcast=[0-9a-f-]{36}$/);
    const admin2BroadcastUrl = admin2Page.url();
    const admin2BroadcastId = new URL(admin2BroadcastUrl).searchParams.get("broadcast") ?? "";
    expect(admin2BroadcastId).not.toBe("");
    expect(admin2BroadcastId).not.toBe(broadcastId);
    const admin2OwnCurrent = admin2Page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(admin2OwnCurrent).toContainText("Scanning");
    await expect(admin2OwnCurrent).not.toContainText(
      "Only the admin who started this broadcast can continue or clean it up.",
    );
    const admin2OwnPairs = await metaPairs(admin2OwnCurrent);
    expect(admin2OwnPairs["Explicit audience"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(admin2OwnPairs["Explicit audience"]).not.toBe(audienceId);
    await expect(admin2Page.getByRole("button", { name: "Scan next window" })).toBeVisible();
    await admin2Page.getByRole("button", { name: "Abandon broadcast" }).click();
    await waitForBroadcastStatus(admin2Page, admin2BroadcastUrl, "Abandoned");

    // A's record and audience survived B's start/sweep untouched, and A
    // resumes and sends once.
    await page.goto(broadcastUrl);
    const currentBeforeScan = page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(currentBeforeScan).toContainText("Scanning");
    expect((await metaPairs(currentBeforeScan))["Explicit audience"]).toBe(audienceId);
    const scanResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/admin/messages/broadcast",
    );
    await page.getByRole("button", { name: "Scan next window" }).click();
    await scanResponse;
    await waitForBroadcastStatus(page, broadcastUrl, "Sent");

    await expect(current).toContainText(
      "This broadcast was already sent and cannot send again.",
    );
    await expect(page.getByRole("button", { name: "Scan next window" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Abandon broadcast" })).toHaveCount(0);
    const sentPairs = await metaPairs(current);
    expect(sentPairs["Explicit audience"]).toBeUndefined();
    const eligibleScanned = Number(sentPairs["Eligible users scanned"] ?? "0");
    const audienceEntries = Number(sentPairs["Audience entries"] ?? "0");
    expect(eligibleScanned).toBeGreaterThanOrEqual(3);
    expect(audienceEntries).toBe(eligibleScanned);

    const outboxHref = await current
      .getByRole("link", {
        name: "View outbox message and fan-out progress",
      })
      .getAttribute("href");
    expect(outboxHref).toMatch(/^\/messages\/outbox\/[0-9a-f-]{36}$/);
    const broadcastMessageId = (outboxHref ?? "").split("/").pop() ?? "";
    expect(broadcastMessageId).not.toBe("");

    await page.reload();
    const reloadedSent = page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(reloadedSent).toContainText(
      "This broadcast was already sent and cannot send again.",
    );
    await expect(
      reloadedSent.getByRole("link", {
        name: "View outbox message and fan-out progress",
      }),
    ).toHaveAttribute("href", outboxHref ?? "");
    await expect(
      page.locator('section[aria-labelledby="broadcast-history-heading"]'),
    ).toContainText("Sent");

    // The initiating admin owns the outbox view (message reads stay sender-scoped).
    await page.goto(outboxHref ?? "");
    await expect(
      page.getByRole("heading", { name: "Admin broadcast" }),
    ).toBeVisible();
    const outboxArticle = page.locator("article.message-detail");
    const outboxPairs = await metaPairs(outboxArticle);
    expect(outboxPairs["Group"]).toBeUndefined();
    expect(outboxPairs["Thread"]).toBeUndefined();
    await expect(page.locator('a[href^="/messages/groups/"]')).toHaveCount(0);
    const outboxText = await messageMainText(page);
    expect(outboxText).not.toContain("bc-");
    const outboxFanout = page.locator(
      'section[aria-labelledby="fanout-heading"]',
    );
    await expect(outboxFanout).toContainText("Explicit audience");
    await expect(outboxFanout).not.toContainText("Group snapshot");
    const fanoutText = await waitForFanoutComplete(
      page,
      broadcastMessageId,
      audienceEntries,
    );
    expect(fanoutText).toContain("Complete");
    expect(fanoutText).toContain("Explicit audience");
    const broadcastDeliveries = page.locator(
      'section[aria-labelledby="deliveries-heading"]',
    );
    await expect(broadcastDeliveries).toContainText(peer1.displayName);
    await expect(broadcastDeliveries).toContainText(peer2.displayName);
    await expect(broadcastDeliveries).toContainText(admin2DisplayName);
    const recipientNames = (
      await broadcastDeliveries.locator(".message-sender").allInnerTexts()
    ).map((name) => name.trim());
    expect(recipientNames).not.toContain(admin.name);
    expect(recipientNames).not.toContain("You");
    expect(recipientNames).toContain(peer1.displayName);
    expect(recipientNames).toContain(peer2.displayName);
    expect(recipientNames).toContain(admin2DisplayName);
    const afterFanoutText = await messageMainText(page);
    for (const sub of [admin.sub, admin2Sub, peer1.sub, peer2.sub]) {
      expect(afterFanoutText).not.toContain(sub);
    }
    expect(afterFanoutText).not.toContain("message_broadcasts");

    await peer1Page.goto("/messages");
    const broadcastCard = cardWithSubject(peer1Page, "Admin broadcast");
    await expect(broadcastCard).toBeVisible();
    await broadcastCard.locator(".message-card-link").click();
    await expect(peer1Page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/);
    await expect(
      peer1Page.getByRole("heading", { name: "Admin broadcast" }),
    ).toBeVisible();
    const recipientArticle = peer1Page.locator("article.message-detail");
    await expect(recipientArticle).toContainText(
      "An administrative broadcast was sent to all eligible users.",
    );
    const recipientPairs = await metaPairs(recipientArticle);
    expect(recipientPairs["From"]).toContain(admin.name);
    expect(recipientPairs["Group"]).toBeUndefined();
    await expect(
      recipientArticle.locator('a[href^="/messages/groups/"]'),
    ).toHaveCount(0);
    await expect(
      peer1Page.locator('section[aria-labelledby="start-thread-heading"]'),
    ).toBeVisible();

    await peer2Page.goto("/messages");
    await expect(cardWithSubject(peer2Page, "Admin broadcast")).toBeVisible();
    await admin2Page.goto("/messages");
    await expect(cardWithSubject(admin2Page, "Admin broadcast")).toBeVisible();
    await page.goto("/messages");
    await expect(cardWithSubject(page, "Admin broadcast")).toHaveCount(0);

    await page.goto("/messages/groups");
    await expect(page.getByRole("link", { name: /Admin broadcast/i })).toHaveCount(0);
    expect(await messageMainText(page)).not.toContain("bc-");
    await page.goto("/admin/messages/groups");
    await expect(
      page.getByRole("heading", { name: "Groups", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /Admin broadcast/ })).toHaveCount(0);
    await expect(page.getByText("No failed fan-out jobs.")).toBeVisible();
  } finally {
    await peer1Context.close();
    await peer2Context.close();
    await admin2Context.close();
    if (admin2Created) {
      await page.goto("/admin/users");
      const row = page.locator("tr", { hasText: admin2Username });
      if ((await row.count()) > 0) {
        await row.getByRole("button", { name: "Remove" }).click();
        await expect(page.locator("tr", { hasText: admin2Username })).toHaveCount(0);
      }
    }
    await deleteMessagePeer(peer1.sub);
    await deleteMessagePeer(peer2.sub);
  }
});

test("all-active broadcast with no eligible recipients reports no recipients and cleans up", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  acceptDialogs(page);
  let deactivated: string[] = [];
  try {
    deactivated = await deactivateOtherAuthUsers(admin.sub);
    await page.goto("/admin/messages/broadcast");
    await page.getByRole("button", { name: "Start new broadcast" }).click();
    await expect(page).toHaveURL(/\/admin\/messages\/broadcast\?broadcast=[0-9a-f-]{36}$/);
    const broadcastUrl = page.url();
    const broadcastId = new URL(broadcastUrl).searchParams.get("broadcast") ?? "";
    const current = page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(current).toContainText("Scanning");
    expect((await metaPairs(current))["Explicit audience"]).toBeTruthy();
    const scanResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/admin/messages/broadcast",
    );
    await page.getByRole("button", { name: "Scan next window" }).click();
    await scanResponse;
    await waitForBroadcastStatus(page, broadcastUrl, "No eligible recipients");
    const terminalPairs = await metaPairs(current);
    expect(terminalPairs["Status"]).toBe("No eligible recipients");
    expect(terminalPairs["Audience entries"]).toBe("0");
    expect(terminalPairs["Eligible users scanned"]).toBe("0");
    expect(terminalPairs["Explicit audience"]).toBeUndefined();
    await expect(current).toContainText("This broadcast found no eligible recipients.");
    await expect(
      current.getByRole("link", { name: "View outbox message and fan-out progress" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Scan next window" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Abandon broadcast" })).toHaveCount(0);

    await page.goto("/messages");
    await expect(cardWithSubject(page, "Admin broadcast")).toHaveCount(0);

    // The zero-recipient record's audience was cleaned up, so a new broadcast starts.
    await page.goto("/admin/messages/broadcast");
    await page.getByRole("button", { name: "Start new broadcast" }).click();
    await expect(page).toHaveURL(/\/admin\/messages\/broadcast\?broadcast=[0-9a-f-]{36}$/);
    const nextUrl = page.url();
    expect(new URL(nextUrl).searchParams.get("broadcast")).not.toBe(broadcastId);
    const nextCurrent = page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(nextCurrent).toContainText("Scanning");
    await page.getByRole("button", { name: "Abandon broadcast" }).click();
    await waitForBroadcastStatus(page, nextUrl, "Abandoned");
    await expect(
      page.locator('section[aria-labelledby="current-broadcast-heading"]'),
    ).toContainText("This broadcast was abandoned; start a new broadcast to send again.");
  } finally {
    await reactivateAuthUsers(deactivated);
  }
});

test("all-active broadcast open-audience cap stops cleanly and abandon releases cleanup", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  acceptDialogs(page);
  const capInputSelector =
    'input[name="setting_max_open_audiences_per_principal"]';
  let capChanged = false;
  try {
    await page.goto("/admin/messages");
    const capInput = page.locator(capInputSelector);
    await expect(capInput).toHaveValue("4");
    await capInput.fill("1");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Message settings saved.")).toBeVisible();
    capChanged = true;

    await page.goto("/admin/messages/broadcast");
    await page.getByRole("button", { name: "Start new broadcast" }).click();
    await expect(page).toHaveURL(/\/admin\/messages\/broadcast\?broadcast=[0-9a-f-]{36}$/);
    const firstUrl = page.url();
    const firstId = new URL(firstUrl).searchParams.get("broadcast") ?? "";
    const firstCurrent = page.locator(
      'section[aria-labelledby="current-broadcast-heading"]',
    );
    await expect(firstCurrent).toContainText("Scanning");
    const firstAudience = (await metaPairs(firstCurrent))["Explicit audience"] ?? "";
    expect(firstAudience).not.toBe("");

    await page.goto("/admin/messages/broadcast");
    await page.getByRole("button", { name: "Start new broadcast" }).click();
    const startStatus = page.locator(
      'section[aria-labelledby="start-broadcast-heading"] .message-status',
    );
    await expect(startStatus).toContainText(
      "Too many open explicit audiences are waiting",
    );
    await expect(startStatus).toContainText("Start a new broadcast to send again.");
    await page.reload();
    const history = page.locator(
      'section[aria-labelledby="broadcast-history-heading"]',
    );
    await expect(
      history.locator(".message-card").filter({ hasText: "Stopped" }).first(),
    ).toBeVisible();

    await page.goto(firstUrl);
    await page.getByRole("button", { name: "Abandon broadcast" }).click();
    await waitForBroadcastStatus(page, firstUrl, "Abandoned");
    const abandonedPairs = await metaPairs(
      page.locator('section[aria-labelledby="current-broadcast-heading"]'),
    );
    expect(abandonedPairs["Status"]).toBe("Abandoned");
    expect(abandonedPairs["Explicit audience"]).toBeUndefined();

    await page.goto("/admin/messages/broadcast");
    await page.getByRole("button", { name: "Start new broadcast" }).click();
    await expect(page).toHaveURL(/\/admin\/messages\/broadcast\?broadcast=[0-9a-f-]{36}$/);
    const thirdUrl = page.url();
    const nextId = new URL(thirdUrl).searchParams.get("broadcast") ?? "";
    expect(nextId).not.toBe(firstId);
    await expect(
      page.locator('section[aria-labelledby="current-broadcast-heading"]'),
    ).toContainText("Scanning");
    await page.getByRole("button", { name: "Abandon broadcast" }).click();
    await waitForBroadcastStatus(page, thirdUrl, "Abandoned");
  } finally {
    if (capChanged) {
      await page.goto("/admin/messages");
      const capInput = page.locator(capInputSelector);
      await capInput.fill("4");
      await page.getByRole("button", { name: "Save settings" }).click();
      await expect(page.getByText("Message settings saved.")).toBeVisible();
    }
  }
});

test("outbox pagination keeps cursors in a bounded stack", async ({ page }) => {
  test.setTimeout(300_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  const subjects: string[] = [];
  for (let index = 1; index <= 21; index += 1) {
    const subject = `Outbox page ${runId} ${index}`;
    subjects.push(subject);
    await page.goto("/messages/new");
    await page.getByLabel("To (username)").fill(ADMIN_USERNAME);
    await page.getByLabel("Subject").fill(subject);
    await page
      .getByLabel("Message", { exact: true })
      .fill(`Outbox page body ${index} ${runId}`);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page).toHaveURL(/\/messages\/outbox\/[0-9a-f-]+$/);
  }

  await page.goto("/messages/outbox");
  await expect(page.getByRole("heading", { name: "Outbox" })).toBeVisible();
  await expect(page.locator(".message-card").first()).toBeVisible();
  expect(await page.locator(".message-card").count()).toBeLessThanOrEqual(20);
  await expect(page.getByRole("link", { name: "Next" })).toBeVisible();
  const seenSubjects: string[] = [];
  async function collectOutboxPage(): Promise<void> {
    const pageSubjects = await page
      .locator(".message-card .message-subject")
      .allInnerTexts();
    expect(pageSubjects.length).toBeLessThanOrEqual(20);
    seenSubjects.push(...pageSubjects);
  }
  await collectOutboxPage();
  await page.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/cursor=/);
  assertSealedCursor(page.url());
  await expect(page.getByRole("link", { name: "Previous" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Start over" })).toBeVisible();
  await collectOutboxPage();
  await page.getByRole("link", { name: "Previous" }).click();
  await page.waitForURL(
    (url) => url.pathname === "/messages/outbox" && url.search === "",
  );
  await expect(page.getByRole("link", { name: "Previous" })).toHaveCount(0);
  await page.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/cursor=/);
  assertSealedCursor(page.url());
  let pages = 1;
  while ((await page.getByRole("link", { name: "Next" }).count()) > 0) {
    pages += 1;
    expect(pages).toBeLessThan(20);
    const previousUrl = page.url();
    await page.getByRole("link", { name: "Next" }).click();
    await page.waitForURL((url) => url.toString() !== previousUrl);
    assertSealedCursor(page.url());
    await collectOutboxPage();
  }
  for (const subject of subjects) {
    expect(
      seenSubjects.filter((seen) => seen === subject),
      `${subject} should appear exactly once across outbox pages`,
    ).toHaveLength(1);
  }
  await page.getByRole("link", { name: "Start over" }).click();
  await page.waitForURL(
    (url) => url.pathname === "/messages/outbox" && url.search === "",
  );
  expect(page.url()).not.toContain("cursor=");
});

test("admin message settings and cleanup", async ({ page }) => {
  test.setTimeout(180_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.goto("/admin/messages");
  await expect(page.locator(".admin-main")).toBeVisible();
  const statsSection = page.locator('section[aria-labelledby="message-stats-heading"]');
  await expect(statsSection.getByRole("heading", { name: "Statistics" })).toBeVisible();
  const statCards = statsSection.locator(".stat-card");
  await expect(statCards).toHaveCount(17);
  await expect(statCards.filter({ hasText: "Uptime" })).toHaveCount(1);
  await expect(statCards.filter({ hasText: "Email jobs sent" })).toHaveCount(1);

  const settingInputs = page.locator('.message-setting-field input[name^="setting_"]');
  await expect(settingInputs).toHaveCount(36);
  await expect(
    page.getByLabel("Open explicit audiences per creator (0 = disabled) (audiences)", {
      exact: true,
    }),
  ).toHaveValue("4");
  await expect(
    page.getByLabel("Unreferenced audience retention (days)", { exact: true }),
  ).toHaveValue("90");
  await expect(
    page.getByLabel("Fan-out deliveries inserted per batch (deliveries)", {
      exact: true,
    }),
  ).toHaveValue("1000");
  await expect(
    page.getByLabel("Failed fan-out retry retention (days)", { exact: true }),
  ).toHaveValue("7");
  const tombstone = page.getByLabel("Idempotency tombstone retention (days)", {
    exact: true,
  });
  await expect(tombstone).toHaveValue("30");
  await tombstone.fill("31");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Message settings saved.")).toBeVisible();
  await page.reload();
  await expect(tombstone).toHaveValue("31");

  await tombstone.fill("30");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Message settings saved.")).toBeVisible();
  await page.reload();
  await expect(tombstone).toHaveValue("30");

  acceptDialogs(page);
  await page.getByRole("button", { name: "Run cleanup" }).click();
  const result = page.locator(".message-gc-result");
  await expect(result).toBeVisible();
  for (const label of [
    "Deliveries purged",
    "Messages purged",
    "Email jobs purged",
    "Audiences purged",
    "Tombstones created",
    "Tombstones purged",
    "Verification hashes cleared",
  ]) {
    await expect(
      result.locator(".message-gc-row").filter({ hasText: label }).locator("dd"),
    ).toHaveText("0");
  }
  await expect(page.getByRole("button", { name: /retry/i })).toHaveCount(0);
});

test("message pages fit phone widths", async ({ page }) => {
  test.setTimeout(180_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  expect(seededDeliveryId).not.toBe("");
  expect(adminSentMessageId).not.toBe("");
  expect(generalGroupId).not.toBe("");
  expect(groupThreadId).not.toBe("");
  const routes: Array<{ path: string; expectControls: () => Promise<void> }> = [
    {
      path: "/messages",
      expectControls: async () => {
        await expect(
          page.getByRole("heading", { name: "Inbox", exact: true }),
        ).toBeVisible();
        await expect(page.locator(".message-nav")).toBeVisible();
        await expect(page.locator(".message-card").first()).toBeVisible();
      },
    },
    {
      path: `/messages/${seededDeliveryId}`,
      expectControls: async () => {
        await expect(page.locator(".message-nav")).toBeVisible();
        await expect(page.locator(".message-actions")).toBeVisible();
        await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
      },
    },
    {
      path: "/messages/outbox",
      expectControls: async () => {
        await expect(page.locator(".message-nav")).toBeVisible();
        await expect(page.locator(".message-card").first()).toBeVisible();
      },
    },
    {
      path: `/messages/outbox/${adminSentMessageId}`,
      expectControls: async () => {
        await expect(page.locator(".message-nav")).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Deliveries", exact: true }),
        ).toBeVisible();
      },
    },
    {
      path: "/messages/groups",
      expectControls: async () => {
        await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Create group" })).toBeVisible();
      },
    },
    {
      path: `/messages/groups/${generalGroupId}`,
      expectControls: async () => {
        await expect(page.getByRole("heading", { name: "Send to group" })).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Send group message" }),
        ).toBeVisible();
      },
    },
    {
      path: `/messages/threads/${groupThreadId}`,
      expectControls: async () => {
        await expect(page.getByRole("heading", { name: "Reply", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Send reply" })).toBeVisible();
      },
    },
    {
      path: "/messages/new",
      expectControls: async () => {
        await expect(page.getByLabel("To (username)")).toBeVisible();
        await expect(page.getByLabel("Subject")).toBeVisible();
        await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
      },
    },
    {
      path: "/messages/settings",
      expectControls: async () => {
        await expect(
          page.getByRole("textbox", { name: "Display name" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Save display name" }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Email forwarding", exact: true }),
        ).toBeVisible();
      },
    },
    {
      path: "/messages/settings/confirm?token=x",
      expectControls: async () => {
        await expect(
          page.getByRole("heading", { name: "Confirm email address" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Confirm email address" }),
        ).toBeVisible();
      },
    },
  ];

  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 });
    for (const { path, expectControls } of routes) {
      await page.goto(path);
      await expect(page.locator(".message-container")).toBeVisible();
      await expect(page.locator(".message-nav")).toBeVisible();
      await expectControls();
      await expectNoHorizontalOverflow(page, `${path} at ${width}px`);
    }
  }
});

test("message forms and status regions are accessible", async ({ page }) => {
  test.setTimeout(120_000);
  await signInAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  const seeded = await seedInboxDeliveries(1);
  const detailId = seeded.deliveryIds[0];
  if (!detailId) throw new Error("seeded inbox delivery was not created");

  const navRoutes: Array<[path: string, tab: string]> = [
    ["/messages", "Inbox"],
    ["/messages?state=archived", "Archived"],
    [`/messages/${detailId}`, "Inbox"],
    ["/messages/outbox", "Outbox"],
    ["/messages/groups", "Groups"],
    ["/messages/new", "Send"],
    ["/messages/settings", "Settings"],
  ];
  for (const [path, tab] of navRoutes) {
    await page.goto(path);
    await expect(
      page.locator(".message-nav").getByRole("link", { name: tab, exact: true }),
    ).toHaveAttribute("aria-current", "page");
  }

  await page.goto(`/messages/${detailId}`);
  await expect(page.locator(".message-actions")).toBeVisible();
  await expectStatusesLive(page.locator(".message-status"));

  await page.goto("/messages/new");
  await expect(page.getByLabel("To (username)")).toBeVisible();
  await expect(page.getByLabel("Subject")).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
  await expectStatusesLive(page.locator(".message-status"));

  await page.goto("/messages/settings");
  await expect(page.getByRole("textbox", { name: "Display name" })).toBeVisible();
  await expectStatusesLive(page.locator(".message-status"));

  await page.goto("/admin/messages");
  await expectStatusesLive(page.locator(".message-status"));

  await page.goto("/messages/settings/confirm?token=x");
  await expect(page.getByRole("heading", { name: "Confirm email address" })).toBeVisible();
  await expect(
    page.locator(".message-nav").getByRole("link", { name: "Settings", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expectStatusesLive(page.locator(".message-status"));
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute(
    "content",
    "no-referrer",
  );
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});
