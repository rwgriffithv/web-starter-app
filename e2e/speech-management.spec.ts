import { expect, request, test, type Page } from "@playwright/test";
import { signIn } from "./support/session";

test.describe.configure({ mode: "serial" });

interface CapabilityPayload {
  stt?: { token: string; expiresAt: number; maxSessionSeconds: number };
  interrupt?: {
    token: string;
    expiresAt: number;
    phraseProfile: string;
    maxSessionSeconds: number;
  };
  phrases?: {
    token: string;
    expiresAt: number;
    phraseProfile: string;
    maxSessionSeconds: number;
  };
  tts?: {
    token: string;
    expiresAt: number;
    maxChars: number;
    maxRequests: number;
  };
  modes: string[];
}

interface CapabilityResponse {
  status: number;
  cacheControl: string | null;
  body: CapabilityPayload;
  raw: unknown;
}

interface CapabilityRequest {
  body?: string;
  contentType?: string;
}

interface SpeechProfile {
  id: string;
  label: string;
  enabled: boolean;
  phrases: string[];
}

const ACTIVE_PROFILE = "interrupt";
const ACTIVE_PHRASES = ["stop"];
const COMMANDS_PROFILE = "commands";
const COMMANDS_PHRASES = ["next step", "go back"];
let activeSelectionDirty = false;

function credentials(): { username: string; password: string } {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    throw new Error("E2E admin credentials are not set; run npm run test:e2e");
  }
  return { username, password };
}

function speechBase(): string {
  return `http://127.0.0.1:${process.env.E2E_SPEECH_PORT || "3183"}`;
}

function managementToken(): string {
  const token = process.env.SPEECH_API_TOKEN;
  if (!token)
    throw new Error("SPEECH_API_TOKEN is not set; run npm run test:e2e");
  return token;
}

async function service<T>(
  pathname: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${managementToken()}`,
  };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${speechBase()}${pathname}`, init);
  if (!response.ok) {
    throw new Error(
      `speech fixture ${method} ${pathname} failed (HTTP ${response.status})`,
    );
  }
  return (await response.json()) as T;
}

async function readProfile(id: string): Promise<SpeechProfile> {
  return service<SpeechProfile>(`/speech/api/v1/phrase-profiles/${id}`);
}

async function putProfile(
  id: string,
  label: string,
  phrases: string[],
): Promise<void> {
  await service<SpeechProfile>(`/speech/api/v1/phrase-profiles/${id}`, "PUT", {
    label,
    enabled: true,
    phrases,
  });
}

async function restoreSpeechState(): Promise<void> {
  await service("/speech/api/v1/settings", "PATCH", {
    tts_speed: 1,
    idle_timeout_seconds: 120,
    max_session_seconds: 3600,
  });
  const list = await service<{ profiles: SpeechProfile[] }>(
    "/speech/api/v1/phrase-profiles",
  );
  for (const profile of list.profiles) {
    if (profile.id.startsWith("e2e")) {
      await service(`/speech/api/v1/phrase-profiles/${profile.id}`, "DELETE");
    }
  }
  await putProfile(ACTIVE_PROFILE, "Interrupt", ACTIVE_PHRASES);
  await putProfile(COMMANDS_PROFILE, "Commands", COMMANDS_PHRASES);
}

function editor(page: Page, id: string) {
  return page.locator(`[data-profile-id="${id}"]`);
}

async function openSpeechAdmin(page: Page): Promise<void> {
  const { username, password } = credentials();
  await page.goto("/admin/speech");
  if (page.url().includes("/login")) {
    await signIn(page, username, password);
    await expect(page).toHaveURL(/\/admin$/);
    await page.goto("/admin/speech");
  }
  await expect(page.getByRole("heading", { name: "Speech" })).toBeVisible();
}

async function chooseActive(page: Page, id: string): Promise<void> {
  activeSelectionDirty = true;
  await openSpeechAdmin(page);
  await page.locator("#active-profile").selectOption(id);
  const response = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "PUT" &&
      new URL(candidate.url()).pathname === "/api/admin/speech/active-profile",
  );
  await page.getByRole("button", { name: "Save active profile" }).click();
  expect((await response).ok()).toBe(true);
  await expect(page.locator("#active-profile")).toHaveValue(id);
  activeSelectionDirty = false;
}

async function capability(
  page: Page,
  request: CapabilityRequest = {},
): Promise<CapabilityResponse> {
  return page.evaluate(async (request) => {
    const headers: Record<string, string> = {};
    if (request.contentType) headers["content-type"] = request.contentType;
    const init: RequestInit = {
      method: "POST",
      credentials: "same-origin",
      headers,
    };
    if (request.body !== undefined) init.body = request.body;
    const response = await fetch("/api/speech/capability", init);
    const raw: unknown = await response.json();
    return {
      status: response.status,
      cacheControl: response.headers.get("cache-control"),
      body: raw as CapabilityPayload,
      raw,
    };
  }, request);
}

function phrasesRequest(profile: string): CapabilityRequest {
  return {
    body: JSON.stringify({ phrasesProfile: profile }),
    contentType: "application/json",
  };
}

async function submitProfile(
  page: Page,
  target: ReturnType<typeof editor>,
  name = "Save profile",
): Promise<void> {
  const response = page.waitForResponse((candidate) => {
    const pathname = new URL(candidate.url()).pathname;
    const method = candidate.request().method();
    return (
      (method === "PUT" &&
        pathname.startsWith("/api/admin/speech/profiles/")) ||
      (method === "DELETE" &&
        pathname.startsWith("/api/admin/speech/profiles/"))
    );
  });
  await target.getByRole("button", { name }).click();
  expect((await response).ok()).toBe(true);
}

test.beforeAll(async () => {
  await restoreSpeechState();
});

test.afterEach(async ({ page }) => {
  await restoreSpeechState();
  if (!activeSelectionDirty) return;
  try {
    await chooseActive(page, ACTIVE_PROFILE);
  } catch {
    // The next test reopens the admin page; do not mask the original failure.
  }
});

test.afterAll(async () => {
  await restoreSpeechState();
});

test("capability BFF issues bounded capabilities and rejects a foreign origin", async ({
  page,
  context,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  const result = await capability(page);
  expect(result.status).toBe(200);
  expect(result.cacheControl).toBe("no-store");
  expect(result.body.modes).toEqual(["stt", "interrupt"]);
  expect(result.body.phrases).toBeUndefined();
  expect(result.body.stt).toMatchObject({ maxSessionSeconds: 600 });
  expect(result.body.tts).toMatchObject({ maxChars: 1000, maxRequests: 100 });
  expect(result.body.interrupt).toMatchObject({
    phraseProfile: ACTIVE_PROFILE,
    maxSessionSeconds: 600,
  });
  for (const capabilityValue of [
    result.body.stt,
    result.body.interrupt,
    result.body.tts,
  ]) {
    expect(capabilityValue?.token).toEqual(expect.any(String));
    expect(Number.isInteger(capabilityValue?.expiresAt)).toBe(true);
    expect(capabilityValue?.expiresAt ?? 0).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    );
  }

  const serialized = JSON.stringify(result.body);
  expect(serialized).not.toContain(managementToken());
  expect(serialized).not.toContain("phrase-profiles");

  const withPhrases = await capability(page, phrasesRequest(COMMANDS_PROFILE));
  expect(withPhrases.status).toBe(200);
  expect(withPhrases.cacheControl).toBe("no-store");
  expect(withPhrases.body.modes).toEqual(["stt", "interrupt", "phrases"]);
  expect(withPhrases.body.interrupt?.phraseProfile).toBe(ACTIVE_PROFILE);
  expect(withPhrases.body.phrases).toMatchObject({
    phraseProfile: COMMANDS_PROFILE,
    maxSessionSeconds: 600,
  });
  expect(withPhrases.body.stt?.token).toEqual(expect.any(String));
  expect(withPhrases.body.tts?.token).toEqual(expect.any(String));
  expect(withPhrases.body.phrases?.token).toEqual(expect.any(String));
  const phrasesSerialized = JSON.stringify(withPhrases.body);
  expect(phrasesSerialized).not.toContain(managementToken());
  expect(phrasesSerialized).not.toContain("next step");
  expect(phrasesSerialized).not.toContain("go back");

  const session = (await context.cookies()).find(
    (cookie) => cookie.name === "__Host-app_session",
  );
  if (!session) throw new Error("the signed-in browser has no session cookie");
  const api = await request.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const response = await api.post("/api/speech/capability", {
      headers: {
        cookie: `__Host-app_session=${session.value}`,
        origin: "https://evil.example",
      },
    });
    expect(response.status()).toBe(403);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.json()).toEqual({
      success: false,
      error: "cross_origin_request",
    });
  } finally {
    await api.dispose();
  }
});

test("the admin selector switches profiles and None without a restart", async ({
  page,
}) => {
  const alternate = "e2ealt";
  await service(`/speech/api/v1/phrase-profiles/${alternate}`, "PUT", {
    label: "E2E Alternate",
    enabled: true,
    phrases: ["stop the music", "never mind"],
  });

  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  await chooseActive(page, alternate);
  let result = await capability(page);
  expect(result.body.modes).toEqual(["stt", "interrupt"]);
  expect(result.body.interrupt?.phraseProfile).toBe(alternate);

  await chooseActive(page, ACTIVE_PROFILE);
  result = await capability(page);
  expect(result.body.modes).toEqual(["stt", "interrupt"]);
  expect(result.body.interrupt?.phraseProfile).toBe(ACTIVE_PROFILE);

  await chooseActive(page, "");
  await expect(
    page.getByText(/No active interrupt profile is selected/),
  ).toBeVisible();
  result = await capability(page);
  expect(result.body.modes).toEqual(["stt"]);
  expect(result.body.interrupt).toBeUndefined();
  expect(result.body.stt).toBeDefined();
  expect(result.body.tts).toBeDefined();
  result = await capability(page, phrasesRequest(COMMANDS_PROFILE));
  expect(result.body.modes).toEqual(["stt", "phrases"]);
  expect(result.body.interrupt).toBeUndefined();
  expect(result.body.phrases?.phraseProfile).toBe(COMMANDS_PROFILE);

  await chooseActive(page, ACTIVE_PROFILE);
  result = await capability(page);
  expect(result.body.modes).toEqual(["stt", "interrupt"]);
});

test("disabling, deleting, and restoring the active profile changes the capability", async ({
  page,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/speech");
  const active = editor(page, ACTIVE_PROFILE);
  await expect(active).toBeVisible();
  await active.getByRole("checkbox").uncheck();
  await submitProfile(page, active);
  await expect(
    page.getByText(/Active interrupt profile "interrupt" is disabled/),
  ).toBeVisible();
  const selector = page.locator("#active-profile");
  await expect(selector).toHaveValue(ACTIVE_PROFILE);
  await expect(selector.locator("option:checked")).toContainText("disabled");

  expect((await readProfile(ACTIVE_PROFILE)).enabled).toBe(false);
  let result = await capability(page);
  expect(result.status).toBe(200);
  expect(result.body.modes).toEqual(["stt"]);
  expect(result.body.interrupt).toBeUndefined();
  expect(result.body.stt).toBeDefined();
  expect(result.body.tts).toBeDefined();

  const disabled = editor(page, ACTIVE_PROFILE);
  await disabled.getByRole("checkbox").check();
  await submitProfile(page, disabled);
  await expect(
    page.getByText(/Active interrupt profile "interrupt" is enabled/),
  ).toBeVisible();
  result = await capability(page);
  expect(result.body.modes).toEqual(["stt", "interrupt"]);
  expect(result.body.interrupt?.phraseProfile).toBe(ACTIVE_PROFILE);

  await service(`/speech/api/v1/phrase-profiles/${ACTIVE_PROFILE}`, "DELETE");
  await page.reload();
  await expect(
    page.getByText(/Active interrupt profile "interrupt" is missing/),
  ).toBeVisible();
  await expect(page.locator("#active-profile")).toHaveValue(ACTIVE_PROFILE);
  await expect(page.locator("#active-profile option:checked")).toContainText(
    "missing",
  );
  result = await capability(page);
  expect(result.body.modes).toEqual(["stt"]);
  expect(result.body.interrupt).toBeUndefined();
  expect(result.body.stt).toBeDefined();
  expect(result.body.tts).toBeDefined();
});

test("phrases requests are validated, request-scoped, and soft-fail independently", async ({
  page,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  const invalidShape = await capability(page, {
    body: JSON.stringify({ phrasesProfile: COMMANDS_PROFILE, extra: true }),
    contentType: "application/json",
  });
  expect(invalidShape.status).toBe(400);
  expect(invalidShape.cacheControl).toBe("no-store");
  expect(invalidShape.raw).toEqual({ error: "invalid_request" });

  const duplicateKey = await capability(page, {
    body: `{"phrasesProfile":"${COMMANDS_PROFILE}","phrasesProfile":"${COMMANDS_PROFILE}"}`,
    contentType: "application/json",
  });
  expect(duplicateKey.status).toBe(400);
  expect(duplicateKey.raw).toEqual({ error: "invalid_request" });

  const paddedId = await capability(page, {
    body: JSON.stringify({ phrasesProfile: ` ${COMMANDS_PROFILE} ` }),
    contentType: "application/json",
  });
  expect(paddedId.status).toBe(400);
  expect(paddedId.raw).toEqual({ error: "invalid_request" });

  const wrongType = await capability(page, {
    body: JSON.stringify({ phrasesProfile: COMMANDS_PROFILE }),
    contentType: "text/plain",
  });
  expect(wrongType.status).toBe(400);
  expect(wrongType.raw).toEqual({ error: "invalid_request" });

  const oversize = await capability(page, {
    body: `{"phrasesProfile":"${COMMANDS_PROFILE}"}${" ".repeat(1025)}`,
    contentType: "application/json",
  });
  expect(oversize.status).toBe(400);
  expect(oversize.raw).toEqual({ error: "invalid_request" });

  const emptyObject = await capability(page, {
    body: "{}",
    contentType: "application/json",
  });
  expect(emptyObject.status).toBe(200);
  expect(emptyObject.body.modes).toEqual(["stt", "interrupt"]);
  expect(emptyObject.body.phrases).toBeUndefined();

  const missing = await capability(page, phrasesRequest("missing"));
  expect(missing.status).toBe(200);
  expect(missing.cacheControl).toBe("no-store");
  expect(missing.body.modes).toEqual(["stt", "interrupt"]);
  expect(missing.body.phrases).toBeUndefined();
  expect(missing.body.interrupt?.phraseProfile).toBe(ACTIVE_PROFILE);
  expect(missing.body.stt).toBeDefined();
  expect(missing.body.tts).toBeDefined();

  const disabledId = `e2edisabled${Date.now().toString(36)}`;
  await service(`/speech/api/v1/phrase-profiles/${disabledId}`, "PUT", {
    label: "E2E Disabled",
    enabled: false,
    phrases: ["halt"],
  });
  const disabled = await capability(page, phrasesRequest(disabledId));
  expect(disabled.status).toBe(200);
  expect(disabled.cacheControl).toBe("no-store");
  expect(disabled.body.modes).toEqual(["stt", "interrupt"]);
  expect(disabled.body.phrases).toBeUndefined();
  expect(disabled.body.interrupt?.phraseProfile).toBe(ACTIVE_PROFILE);
  expect(disabled.body.stt).toBeDefined();
  expect(disabled.body.tts).toBeDefined();
  expect(JSON.stringify(disabled.body)).not.toContain("halt");
});

test("admin settings save persists and cross-field validation is surfaced", async ({
  page,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/speech");
  await expect(
    page.locator("legend", { hasText: "Text to speech" }),
  ).toBeVisible();
  await expect(page.getByText(/tts_speed · 0\.5–2 · default 1/)).toBeVisible();
  await expect(page.locator("#setting_tts_speed")).toHaveValue("1");

  await page.locator("#setting_tts_speed").fill("1.1");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(
    page.getByText("Saved. New sessions use these values."),
  ).toBeVisible();

  await page.reload();
  await expect(page.locator("#setting_tts_speed")).toHaveValue("1.1");

  await page.locator("#setting_idle_timeout_seconds").fill("3600");
  await page.locator("#setting_max_session_seconds").fill("1200");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(
    page.getByText("The service rejected these values. Check the ranges."),
  ).toBeVisible();

  await page.reload();
  await expect(page.locator("#setting_tts_speed")).toHaveValue("1.1");
  await expect(page.locator("#setting_idle_timeout_seconds")).toHaveValue(
    "120",
  );
  await expect(page.locator("#setting_max_session_seconds")).toHaveValue(
    "3600",
  );
});

test("admin edits phrase rows, order, presets, and disabled drafts", async ({
  page,
}) => {
  const { username, password } = credentials();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  const id = `e2e${Date.now().toString(36)}`;
  await page.goto("/admin/speech");

  const create = editor(page, "new");
  await create.locator("#profile-id-new").fill(id);
  await create.locator("#profile-label-new").fill("E2E Profile");
  await create.getByLabel("Phrase 1", { exact: true }).fill("stop now");
  await create.getByRole("button", { name: "Add phrase" }).click();
  await create.getByLabel("Phrase 2", { exact: true }).fill("halt");
  await create.locator("summary", { hasText: "Suggested phrases" }).click();
  await create
    .getByRole("button", { name: 'Add suggested phrase "stop the music"' })
    .click();

  await submitProfile(page, create);

  await expect(page.locator(`#profile-id-${id}`)).toBeVisible();
  const fresh = editor(page, "new");
  await expect(fresh.locator("#profile-id-new")).toHaveValue("");
  await expect(fresh.getByLabel("Phrase 1", { exact: true })).toHaveValue("");
  let profileEditor = editor(page, id);
  await expect(
    profileEditor.getByLabel("Phrase 1", { exact: true }),
  ).toHaveValue("stop now");
  await expect(
    profileEditor.getByLabel("Phrase 2", { exact: true }),
  ).toHaveValue("halt");
  await expect(
    profileEditor.getByLabel("Phrase 3", { exact: true }),
  ).toHaveValue("stop the music");
  await expect(profileEditor.getByText("Phrases (3/32)")).toBeVisible();
  await expect(profileEditor.getByLabel("Phrase 1 character count")).toHaveText(
    "8/64",
  );
  expect((await readProfile(id)).phrases).toEqual([
    "stop now",
    "halt",
    "stop the music",
  ]);

  await profileEditor.getByRole("button", { name: "Move phrase 3 up" }).click();
  await submitProfile(page, profileEditor);
  await page.reload();
  profileEditor = editor(page, id);
  await expect(
    profileEditor.getByLabel("Phrase 1", { exact: true }),
  ).toHaveValue("stop now");
  await expect(
    profileEditor.getByLabel("Phrase 2", { exact: true }),
  ).toHaveValue("stop the music");
  await expect(
    profileEditor.getByLabel("Phrase 3", { exact: true }),
  ).toHaveValue("halt");
  expect((await readProfile(id)).phrases).toEqual([
    "stop now",
    "stop the music",
    "halt",
  ]);

  await profileEditor.getByRole("button", { name: "Remove phrase 2" }).click();
  await submitProfile(page, profileEditor);
  await page.reload();
  profileEditor = editor(page, id);
  await expect(
    profileEditor.getByLabel("Phrase 1", { exact: true }),
  ).toHaveValue("stop now");
  await expect(
    profileEditor.getByLabel("Phrase 2", { exact: true }),
  ).toHaveValue("halt");

  await profileEditor.getByRole("checkbox").uncheck();
  await profileEditor.getByRole("button", { name: "Remove phrase 2" }).click();
  await profileEditor.getByRole("button", { name: "Remove phrase 1" }).click();
  await submitProfile(page, profileEditor);
  await page.reload();
  profileEditor = editor(page, id);
  await expect(profileEditor.getByRole("checkbox")).not.toBeChecked();
  await expect(
    profileEditor.getByLabel("Phrase 1", { exact: true }),
  ).toHaveValue("");
  expect((await readProfile(id)).phrases).toEqual([]);

  await profileEditor.getByRole("checkbox").check();
  await profileEditor.getByRole("button", { name: "Save profile" }).click();
  await expect(
    page.getByText("Enabled profiles need at least one phrase."),
  ).toBeVisible();

  profileEditor = editor(page, id);
  await profileEditor.getByLabel("Phrase 1", { exact: true }).fill("stop-now");
  await profileEditor.getByRole("checkbox").check();
  await submitProfile(page, profileEditor);
  await page.reload();
  profileEditor = editor(page, id);
  await expect(profileEditor.getByRole("checkbox")).toBeChecked();
  await expect(
    profileEditor.getByLabel("Phrase 1", { exact: true }),
  ).toHaveValue("stop now");
  expect((await readProfile(id)).phrases).toEqual(["stop now"]);

  page.once("dialog", (dialog) => dialog.accept());
  await submitProfile(page, editor(page, id), "Delete profile");
  await expect(page.locator(`#profile-id-${id}`)).toHaveCount(0);
  await expect
    .poll(async () => {
      const list = await service<{ profiles: SpeechProfile[] }>(
        "/speech/api/v1/phrase-profiles",
      );
      return list.profiles.some((profile) => profile.id === id);
    })
    .toBe(false);
});

test("a guest is redirected away from speech administration", async ({
  page,
  browser,
}) => {
  const { username, password } = credentials();
  page.on("dialog", (dialog) => dialog.accept());

  const guestName = `e2espeech${Date.now().toString(36)}`;
  const guestPassword = "e2e-password-1";

  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto("/admin/users");
  await page.fill("#new-user-username", guestName);
  await page.fill("#new-user-name", "E2E Speech Guest");
  await page.fill("#new-user-password", guestPassword);
  await page.getByRole("button", { name: "Create user" }).click();
  await expect(page.locator("tr", { hasText: guestName })).toBeVisible();

  const guest = await browser.newPage();
  await signIn(guest, guestName, guestPassword);
  await expect(guest).toHaveURL("/");
  await guest.goto("/admin/speech");
  await expect(guest).toHaveURL("/");
  await guest.close();

  await page
    .locator("tr", { hasText: guestName })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.locator("tr", { hasText: guestName })).toHaveCount(0);
});
