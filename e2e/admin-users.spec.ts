import { test, expect, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } =
  adminCredentials();

async function loginAs(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", username);
  await page.fill("input[name=password]", password);
  await page.getByRole("button", { name: "Sign In" }).click();
}

test("admin creates a guest user, the guest is redirected home from /admin, and the admin removes them", async ({
  page,
  browser,
}) => {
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
  await expect(guest.locator(".user-marker")).toContainText(username);
  await guest.goto("/admin");
  await expect(guest).toHaveURL("/");
  const forbidden = await guest.request.get("/api/admin/users");
  expect(forbidden.status()).toBe(403);
  expect(await forbidden.json()).toEqual({ success: false, error: "forbidden" });
  await guest.close();

  // Removing the user deletes the row (and revokes their tokens server-side).
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);
});

test("a removed username stays reserved until the tombstone is permanently deleted", async ({
  page,
}) => {
  page.on("dialog", (dialog) => dialog.accept());

  const username = `e2eres${Date.now().toString(36)}`;
  const password = "e2e-password-1";

  await loginAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/users");
  await page.fill("#new-user-username", username);
  await page.fill("#new-user-name", "E2E Reserved");
  await page.fill("#new-user-password", password);
  await page.getByRole("button", { name: "Create user" }).click();
  await expect(page.locator("tr", { hasText: username })).toBeVisible();

  await page
    .locator("tr", { hasText: username })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);

  // The username is reserved: creation is refused until it is purged.
  await page.fill("#new-user-username", username);
  await page.fill("#new-user-name", "E2E Reserved Again");
  await page.fill("#new-user-password", password);
  await page.getByRole("button", { name: "Create user" }).click();
  await expect(
    page.getByText("That username belongs to a deleted account."),
  ).toBeVisible();

  // A deliberate permanent delete frees the username for reuse.
  await page.goto("/admin/users/deleted");
  const deletedRow = page.locator("tr", { hasText: username });
  await expect(deletedRow).toBeVisible();
  await deletedRow.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);

  await page.goto("/admin/users");
  await page.fill("#new-user-username", username);
  await page.fill("#new-user-name", "E2E Reserved Again");
  await page.fill("#new-user-password", password);
  await page.getByRole("button", { name: "Create user" }).click();
  await expect(page.locator("tr", { hasText: username })).toBeVisible();

  // Leave the suite clean.
  await page
    .locator("tr", { hasText: username })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);
});
