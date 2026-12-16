import type { Page } from "@playwright/test";

/** Sign in through the real form so the browser owns the session cookie. */
export async function signIn(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", username);
  await page.fill("input[name=password]", password);
  await page.getByRole("button", { name: "Sign In" }).click();
}
