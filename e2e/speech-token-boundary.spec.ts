import { expect, test } from "@playwright/test";
import { signIn } from "./support/session";

interface CapabilityBody {
  stt?: { token: string };
  interrupt?: { token: string; phraseProfile: string };
  phrases?: { token: string; phraseProfile: string };
  tts?: { token: string };
  modes: string[];
}

function credentials(): { username: string; password: string } {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    throw new Error("E2E admin credentials are not set; run npm run test:e2e");
  }
  return { username, password };
}

function managementToken(): string {
  const token = process.env.SPEECH_API_TOKEN;
  if (!token) throw new Error("SPEECH_API_TOKEN is not set; run npm run test:e2e");
  return token;
}

function collectJwtLikeStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectJwtLikeStrings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectJwtLikeStrings(item, out);
  }
  return out;
}

test("the management token never reaches browser HTML or capability responses", async ({
  page,
}) => {
  const { username, password } = credentials();
  const token = managementToken();
  await signIn(page, username, password);
  await expect(page).toHaveURL(/\/admin$/);

  for (const pathname of ["/features/speech", "/admin/speech"]) {
    await page.goto(pathname);
    const html = await page.content();
    expect(html).not.toContain(token);
    expect(html).not.toContain("SPEECH_API_TOKEN");
  }

  const body = await page.evaluate(async (): Promise<CapabilityBody> => {
    const response = await fetch("/api/speech/capability", {
      method: "POST",
      credentials: "same-origin",
    });
    return (await response.json()) as CapabilityBody;
  });

  expect(Object.keys(body).sort()).toEqual(
    ["modes", "stt", "tts", ...(body.interrupt ? ["interrupt"] : [])].sort(),
  );
  expect(body.modes[0]).toBe("stt");
  expect(body.modes).not.toContain("phrases");
  expect(body.phrases).toBeUndefined();
  expect(body.stt?.token).toEqual(expect.any(String));
  expect(body.tts?.token).toEqual(expect.any(String));
  if (body.interrupt) expect(body.interrupt.token).toEqual(expect.any(String));

  const serialized = JSON.stringify(body);
  expect(serialized).not.toContain(token);

  const capabilityTokens = [body.stt?.token, body.interrupt?.token, body.tts?.token]
    .filter((value): value is string => typeof value === "string")
    .sort();
  expect(collectJwtLikeStrings(body).sort()).toEqual(capabilityTokens);

  const withPhrases = await page.evaluate(async (): Promise<CapabilityBody> => {
    const response = await fetch("/api/speech/capability", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phrasesProfile: "commands" }),
    });
    if (!response.ok) throw new Error(`capability request failed (HTTP ${response.status})`);
    return (await response.json()) as CapabilityBody;
  });

  expect(Object.keys(withPhrases).sort()).toEqual(
    [
      "modes",
      "stt",
      "tts",
      "phrases",
      ...(withPhrases.interrupt ? ["interrupt"] : []),
    ].sort(),
  );
  expect(withPhrases.modes[0]).toBe("stt");
  expect(withPhrases.modes).toContain("phrases");
  expect(withPhrases.phrases).toMatchObject({ phraseProfile: "commands" });
  expect(withPhrases.phrases?.token).toEqual(expect.any(String));
  if (withPhrases.interrupt) {
    // Another speech spec may switch the active profile concurrently; this
    // test owns token boundaries, not which profile is currently selected.
    expect(withPhrases.interrupt.phraseProfile).toEqual(expect.any(String));
    expect(withPhrases.interrupt.phraseProfile.length).toBeGreaterThan(0);
  }

  const phrasesSerialized = JSON.stringify(withPhrases);
  expect(phrasesSerialized).not.toContain(token);
  expect(phrasesSerialized).not.toContain("next step");
  expect(phrasesSerialized).not.toContain("go back");

  const allTokens = [
    withPhrases.stt?.token,
    withPhrases.interrupt?.token,
    withPhrases.phrases?.token,
    withPhrases.tts?.token,
  ]
    .filter((value): value is string => typeof value === "string")
    .sort();
  expect(collectJwtLikeStrings(withPhrases).sort()).toEqual(allTokens);
});
