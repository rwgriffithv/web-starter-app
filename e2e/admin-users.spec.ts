import { test, expect, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = adminCredentials();

async function loginAs(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", username);
  await page.fill("input[name=password]", password);
  await page.getByRole("button", { name: "Sign In" }).click();
}

test("admin creates a guest user, the guest cannot access /admin, and the admin removes them", async ({ page, browser }) => {
  page.on("dialog", (dialog) => dialog.accept());

  const username = `e2euser${Date.now().toString(36)}`;
  const password = "e2e-password-1";

  await loginAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/users");
  await page.fill("#new-user-username", username);
  await page.fill("#new-user-name", "E2E User");
  await page.fill("#new-user-password", password);
  // Role defaults to Guest; leave the select untouched.
  await page.getByRole("button", { name: "Create user" }).click();

  const row = page.locator("tr", { hasText: username });
  await expect(row).toBeVisible();
  await expect(row).toContainText("guest");

  // Your own row cannot be removed.
  const adminRow = page.locator("tr", { hasText: ADMIN_USERNAME }).first();
  await expect(adminRow.getByRole("button", { name: "Remove" })).toBeDisabled();

  // The new guest can sign in (landing back on the site with their account in
  // the header) but is redirected away from /admin.
  const guest = await browser.newPage();
  await loginAs(guest, username, password);
  await expect(guest).toHaveURL("/");
  await expect(guest.locator(".site-header")).toContainText(username);
  await guest.goto("/admin");
  await expect(guest).toHaveURL(/\/login$/);
  await guest.close();

  // Removing the user deletes the row (and revokes their tokens server-side).
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);
});
