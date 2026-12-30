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

test("creating a user with a taken username shows an error and adds no row", async ({
  page,
}) => {
  await loginAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/users");
  // Password policy hint comes from the auth service config endpoint; assert
  // the form exposes the configured value instead of a baked-in default.
  const passwordInput = page.locator("#new-user-password");
  await expect(passwordInput).toHaveAttribute("minlength", /^[0-9]+$/);
  const configuredMinimum = await passwordInput.getAttribute("minlength");
  expect(configuredMinimum).toBeTruthy();
  await expect(
    page.getByText(`Minimum ${configuredMinimum} characters.`),
  ).toBeVisible();

  await page.fill("#new-user-username", ADMIN_USERNAME);
  await page.fill("#new-user-name", "Duplicate Admin");
  await page.fill("#new-user-password", "password123");
  await page.getByRole("button", { name: "Create user" }).click();

  await expect(
    page.getByText("That username is already in use."),
  ).toBeVisible();
  await expect(page.locator("tr", { hasText: "Duplicate Admin" })).toHaveCount(
    0,
  );
});

test("a guest account is redirected from the users page to home", async ({
  page,
  browser,
}) => {
  page.on("dialog", (dialog) => dialog.accept());
  const username = `edgeguest${Date.now().toString(36)}`;
  const password = "edge-password-1";

  await loginAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto("/admin/users");
  await page.fill("#new-user-username", username);
  await page.fill("#new-user-name", "Edge Guest");
  await page.fill("#new-user-password", password);
  await page.getByRole("button", { name: "Create user" }).click();
  const row = page.locator("tr", { hasText: username });
  await expect(row).toBeVisible();

  // The new guest can sign in but is bounced from the admin area.
  const guest = await browser.newPage();
  await loginAs(guest, username, password);
  await expect(guest).toHaveURL("/");
  await guest.goto("/admin/users");
  await expect(guest).toHaveURL("/");
  await expect(guest.getByRole("button", { name: "Create user" })).toHaveCount(
    0,
  );
  await guest.close();

  // Cleanup.
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);
});
