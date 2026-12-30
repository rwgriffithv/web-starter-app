import { test, expect, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";
import { signIn } from "./support/session";

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = adminCredentials();

const ADMIN_ROUTES = [
  "/admin",
  "/admin/users",
  "/admin/users/deleted",
  "/admin/sessions",
  "/admin/auth",
  "/admin/settings",
  "/admin/speech",
  "/admin/media",
  "/admin/media/library",
  "/admin/messages",
  "/admin/messages/groups",
  "/admin/messages/broadcast",
  "/admin/messages/moderation",
] as const;

async function expectAdminHydrated(page: Page): Promise<void> {
  await expect(page.locator(".admin-layout")).toHaveAttribute("data-hydrated", "true");
}

async function signInAsAdmin(page: Page): Promise<void> {
  await signIn(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/admin$/);
  await expectAdminHydrated(page);
}

async function expectNoHorizontalOverflow(page: Page, context: string): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `${context} scrolls horizontally`).toBeLessThanOrEqual(clientWidth);
}

test.describe("admin at a phone width", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test.beforeEach(async ({ page }) => {
    await signInAsAdmin(page);
  });

  test("every admin page fits the viewport at 320px and 375px", async ({ page }) => {
    test.setTimeout(180_000);
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 812 });
      for (const route of ADMIN_ROUTES) {
        await page.goto(route);
        await expect(page.locator(".admin-main")).toBeVisible();
        await expectNoHorizontalOverflow(page, `${route} at ${width}px`);
      }
    }
  });

  test("admin media picker Browse visibility filter fits the viewport", async ({ page }) => {
    test.setTimeout(120_000);
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("/admin/media");
      await expect(page.locator(".admin-main")).toBeVisible();
      const adminPicker = page
        .getByRole("heading", { name: "Admin Background", exact: true })
        .locator("..")
        .locator(".media-picker");
      await adminPicker.getByRole("tab", { name: "Browse" }).click();
      const visibility = adminPicker.getByLabel("Visibility");
      await expect(visibility).toBeVisible();
      await expectNoHorizontalOverflow(page, `/admin/media admin Browse at ${width}px`);
      const box = await visibility.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
    }
  });

  test("the sidebar is a drawer that closes after navigation", async ({ page }) => {
    await page.goto("/admin");
    await expectAdminHydrated(page);
    const sidebar = page.locator("#admin-sidebar");
    const toggle = page.getByRole("button", { name: "Admin menu", exact: true });

    await expect(sidebar).not.toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await toggle.click();

    await expect(sidebar).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");

    await sidebar.getByRole("link", { name: "Users" }).click();

    await expect(page).toHaveURL(/\/admin\/users$/);
    await expect(sidebar).not.toBeVisible();
  });

  test("a user's sessions page fits the viewport", async ({ page }) => {
    await page.goto("/admin/users");
    await page.getByRole("link", { name: "Sessions" }).first().click();
    await expect(page).toHaveURL(/\/admin\/users\/.+\/sessions$/);
    await expectNoHorizontalOverflow(page, "user sessions");
  });

  test("the username chip sits under the site name", async ({ page }) => {
    await page.goto("/");
    const siteName = page.locator(".site-header .brand-name");
    const marker = page.locator(".user-overlay .user-marker");
    const header = page.locator(".site-header");

    await expect(marker).toContainText(ADMIN_USERNAME);

    const siteNameBox = await siteName.boundingBox();
    const markerBox = await marker.boundingBox();
    const headerBox = await header.boundingBox();
    expect(siteNameBox).not.toBeNull();
    expect(markerBox).not.toBeNull();
    expect(headerBox).not.toBeNull();
    if (!siteNameBox || !markerBox || !headerBox) return;

    // Left-aligned with the site name and immediately below the header.
    expect(Math.abs(markerBox.x - siteNameBox.x)).toBeLessThanOrEqual(1);
    expect(markerBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
    expect(markerBox.x + markerBox.width).toBeLessThanOrEqual(375);
  });
});

test("the sidebar collapses and restores on desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAsAdmin(page);

  const sidebar = page.locator("#admin-sidebar");
  const toggle = page.getByRole("button", { name: "Admin menu", exact: true });

  await expect(sidebar).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  await toggle.click();

  await expect(sidebar).not.toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();

  await expect(sidebar).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});
