import { test, expect, type Locator, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";
import {
  acceptDialogs,
  appOrigin,
  clearMail,
  createMessagePeer,
  decodeCapturedMail,
  deleteMessagePeer,
  getAdminIdentity,
  getMessageServiceStats,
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

test.beforeAll(async () => {
  admin = await getAdminIdentity();
});

function cardWithSubject(page: Page, subject: string) {
  return page
    .locator(".message-card")
    .filter({ has: page.getByText(subject, { exact: true }) });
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
    expect(await page.locator("main").innerText()).not.toMatch(/thread/i);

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
    await expect(page.locator("main")).not.toContainText(peer.displayName);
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
  const seeded = await seedInboxDeliveries(21);
  seededDeliveryId = seeded.deliveryIds[0] ?? "";
  seededSubjects = seeded.subjects;
  expect(seededDeliveryId).not.toBe("");
  expect(seededSubjects).toHaveLength(21);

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
  let pages = 1;
  while ((await page.getByRole("link", { name: "Next" }).count()) > 0) {
    pages += 1;
    expect(pages).toBeLessThan(10);
    const previousUrl = page.url();
    await page.getByRole("link", { name: "Next" }).click();
    await page.waitForURL((url) => url.toString() !== previousUrl);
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
    expect(await confirmPage.locator("main").innerText()).not.toContain(confirm.token);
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
  const outboxDetailText = await page.locator("main").innerText();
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
  await expect(settingInputs).toHaveCount(19);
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
