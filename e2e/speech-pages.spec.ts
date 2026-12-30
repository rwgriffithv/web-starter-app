import { expect, request, test } from "@playwright/test";
import { signIn } from "./support/session";

test("signed-out speech surfaces show the gate and never load the client", async ({
  page,
}) => {
  const clientRequests: string[] = [];
  page.on("request", (event) => {
    if (event.url().includes("/speech/client/v1/"))
      clientRequests.push(event.url());
  });

  await page.goto("/features/speech");
  await expect(page.getByText("Sign in to try speech.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start speech" })).toHaveCount(
    0,
  );
  expect(clientRequests).toEqual([]);

  await page.goto("/admin/speech");
  await expect(page).toHaveURL("/login?redirect=/admin/speech");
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

test("signed-in navigation exposes the speech feature and admin pages", async ({
  page,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/features");
  await page.getByRole("link", { name: /Self-Hosted Speech/ }).click();
  await expect(page).toHaveURL(/\/features\/speech$/);
  await expect(
    page.getByRole("heading", { name: "Speech demo" }),
  ).toBeVisible();

  await page.goto("/admin");
  await expect(
    page.locator(".admin-sidebar").getByRole("link", { name: "Speech" }),
  ).toHaveAttribute("href", "/admin/speech");
  await page
    .locator(".admin-sidebar")
    .getByRole("link", { name: "Speech" })
    .click();
  await expect(page).toHaveURL(/\/admin\/speech$/);
  await expect(page.getByRole("heading", { name: "Speech" })).toBeVisible();
});

test("signed-in demo degrades gracefully when the shared client is absent", async ({
  page,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  const audioRequests: string[] = [];
  page.on("request", (event) => {
    if (
      event.url().includes("/speech/recognition") ||
      event.url().includes("/speech/synthesis")
    ) {
      audioRequests.push(event.url());
    }
  });

  await page.goto("/features/speech");
  await expect(
    page.getByText(/The speech client could not be loaded/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start speech" }),
  ).toBeDisabled();
  const selector = page.getByLabel("Phrase profile");
  await expect(selector).toHaveValue("");
  await expect(
    selector.locator("option", { hasText: "None (disable phrase detection)" }),
  ).toBeAttached();
  await expect(
    selector.locator("option", { hasText: "Commands (commands)" }),
  ).toBeAttached();
  const html = await page.content();
  expect(html).not.toContain("next step");
  expect(html).not.toContain("go back");
  expect(audioRequests).toEqual([]);
});

test("a requested phrases capability yields final then phrase from the speech fixture", async ({
  page,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  const capability = await page.evaluate(async () => {
    const response = await fetch("/api/speech/capability", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phrasesProfile: "commands" }),
    });
    if (!response.ok)
      throw new Error(`capability request failed (HTTP ${response.status})`);
    return (await response.json()) as {
      phrases?: { token: string; phraseProfile: string };
    };
  });
  expect(capability.phrases?.phraseProfile).toBe("commands");
  const token = capability.phrases?.token;
  if (!token) throw new Error("capability response omitted phrases");

  const speechPort = process.env.E2E_SPEECH_PORT || "3183";
  const events = await new Promise<Array<Record<string, unknown>>>(
    (resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${speechPort}/speech/recognition`,
        ["speech.v1", `bearer.${token}`],
      );
      const collected: Array<Record<string, unknown>> = [];
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("timed out waiting for phrase event"));
      }, 10_000);
      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            v: 1,
            type: "start",
            mode: "phrases",
            phraseProfile: "commands",
            codec: "opus",
            sampleRate: 48000,
            frameMs: 20,
          }),
        );
      });
      ws.addEventListener("message", (event) => {
        const text =
          typeof event.data === "string"
            ? event.data
            : Buffer.from(event.data as ArrayBuffer).toString("utf8");
        const message = JSON.parse(text) as Record<string, unknown>;
        collected.push(message);
        if (message.type === "ready") {
          ws.send(new Uint8Array([1, 2, 3]));
        }
        if (message.type === "phrase") {
          clearTimeout(timer);
          ws.close();
          resolve(collected);
        }
        if (message.type === "error") {
          clearTimeout(timer);
          ws.close();
          reject(
            new Error(
              `speech fixture rejected the session: ${String(message.code)}`,
            ),
          );
        }
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("websocket error"));
      });
    },
  );

  expect(events.map((event) => event.type)).toEqual([
    "ready",
    "partial",
    "final",
    "phrase",
  ]);
  expect(events[0]).toMatchObject({
    mode: "phrases",
    modes: ["phrases"],
    phraseProfile: "commands",
  });
  const final = events.find((event) => event.type === "final");
  const phrase = events.find((event) => event.type === "phrase");
  expect(final).toMatchObject({ text: "please next step now", audioMs: 40 });
  expect(phrase).toMatchObject({
    profile: "commands",
    id: "next_step",
    phrase: "next step",
    audioMs: final?.audioMs,
  });
});

function credentials(): { username: string; password: string } {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    throw new Error("E2E admin credentials are not set; run npm run test:e2e");
  }
  return { username, password };
}
