import { test, expect, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = adminCredentials();

async function loginAs(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", username);
  await page.fill("input[name=password]", password);
  await page.getByRole("button", { name: "Sign In" }).click();
}

test("admin bans a user (timed), the user cannot sign in, and unban restores access", async ({
  page,
  browser,
}) => {
  page.on("dialog", (dialog) => dialog.accept());

  const username = `banme${Date.now().toString(36)}`;
  const password = "ban-password-1";

  await loginAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/users");
  await page.fill("#new-user-username", username);
  await page.fill("#new-user-name", "Ban Me");
  await page.fill("#new-user-password", password);
  await page.getByRole("button", { name: "Create user" }).click();

  const row = page.locator("tr", { hasText: username });
  await expect(row).toBeVisible();

  // Timed ban (1 hour) via the row's duration select.
  await row.locator("select[name=durationSeconds]").selectOption("3600");
  await row.getByRole("button", { name: "Ban", exact: true }).click();
  await expect(row).toContainText("Banned until");

  // The banned user gets the banned message at sign-in.
  const banned = await browser.newPage();
  await loginAs(banned, username, password);
  await expect(banned.getByText(/This account is banned/)).toBeVisible();
  await banned.close();

  // Unban restores sign-in (guest lands back on the login form, no error).
  await row.getByRole("button", { name: "Unban", exact: true }).click();
  await expect(row).not.toContainText("Banned until");

  const unbanned = await browser.newPage();
  await loginAs(unbanned, username, password);
  await expect(
    unbanned.getByText("This account is banned. Please contact an administrator."),
  ).toHaveCount(0);
  await unbanned.close();

  // Cleanup: remove the user entirely.
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);
});
