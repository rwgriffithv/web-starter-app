import { expect, request, test } from "@playwright/test";
import { signIn } from "./support/session";

test("signed-out speech surfaces show the gate and never load the client", async ({ page }) => {
  const clientRequests: string[] = [];
  page.on("request", (event) => {
    if (event.url().includes("/speech/client/v1/")) clientRequests.push(event.url());
  });

  await page.goto("/demo/speech");
  await expect(page.getByText("Sign in to try speech.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start speech" })).toHaveCount(0);
  expect(clientRequests).toEqual([]);

  await page.goto("/admin/speech");
  await expect(page).toHaveURL(/\/login$/);
});

test("unauthenticated capability requests are rejected with no-store", async () => {
  const port = process.env.E2E_PORT || "3100";
  const api = await request.newContext({ baseURL: `http://127.0.0.1:${port}` });
  try {
    const response = await api.post("/api/speech/capability");
    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.json()).toEqual({ error: "unauthorized" });
  } finally {
    await api.dispose();
  }
});

test("signed-in navigation exposes the demo and admin speech pages", async ({ page }) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  await page.locator(".site-header").getByRole("link", { name: "Speech" }).click();
  await expect(page).toHaveURL(/\/demo\/speech$/);
  await expect(page.getByRole("heading", { name: "Speech demo" })).toBeVisible();

  await page.goto("/admin");
  await expect(
    page.locator(".admin-sidebar").getByRole("link", { name: "Speech" }),
  ).toHaveAttribute("href", "/admin/speech");
  await page.locator(".admin-sidebar").getByRole("link", { name: "Speech" }).click();
  await expect(page).toHaveURL(/\/admin\/speech$/);
  await expect(page.getByRole("heading", { name: "Speech" })).toBeVisible();
});

test("signed-in demo degrades gracefully when the shared client is absent", async ({ page }) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  const audioRequests: string[] = [];
  page.on("request", (event) => {
    if (event.url().includes("/speech/recognition") || event.url().includes("/speech/synthesis")) {
      audioRequests.push(event.url());
    }
  });

  await page.goto("/demo/speech");
  await expect(
    page.getByText(/The speech client could not be loaded/),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Start speech" })).toBeDisabled();
  expect(audioRequests).toEqual([]);
});

function credentials(): { username: string; password: string } {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    throw new Error("E2E admin credentials are not set; run npm run test:e2e");
  }
  return { username, password };
}
