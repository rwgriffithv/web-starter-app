import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  isSpeechCapabilityContract,
  isSpeechPhraseProfile,
  isSpeechSettings,
} from "@/lib/speech-contract";

const TOKEN = "parity-token";
let child: ReturnType<typeof spawn> | null = null;
let base = "";

beforeAll(async () => {
  const proc = spawn(process.execPath, ["e2e/support/fake-speech.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, SPEECH_PORT: "0", SPEECH_API_TOKEN: TOKEN },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child = proc;
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fake speech did not start")), 5000);
    let output = "";
    proc.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const match = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`fake speech exited early (${code ?? "signal"})`));
    });
  });
});

afterAll(() => {
  child?.kill("SIGTERM");
});

function headers(): Record<string, string> {
  return { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
}

describe("fake speech fixture parity", () => {
  it("serves a contract accepted by the app's strict guard", async () => {
    const response = await fetch(`${base}/speech/api/v1/capability-contract`, {
      headers: headers(),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const payload: unknown = await response.json();
    expect(isSpeechCapabilityContract(payload)).toBe(true);
  });

  it("serves settings accepted by the app's guard", async () => {
    const response = await fetch(`${base}/speech/api/v1/settings`, { headers: headers() });
    expect(response.status).toBe(200);
    const payload: unknown = await response.json();
    expect(isSpeechSettings(payload)).toBe(true);
    if (isSpeechSettings(payload)) {
      expect(payload.definitions).toHaveLength(16);
      expect(payload.definitions.some((definition) => definition.unit === undefined)).toBe(true);
    }
  });

  it("normalizes profile phrases and supports list/read/delete", async () => {
    const put = await fetch(`${base}/speech/api/v1/phrase-profiles/interrupt`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ label: "Interrupt", enabled: true, phrases: ["stop-now"] }),
    });
    expect(put.status).toBe(200);
    const profile: unknown = await put.json();
    expect(isSpeechPhraseProfile(profile)).toBe(true);
    if (isSpeechPhraseProfile(profile)) expect(profile.phrases).toEqual(["stop now"]);

    const list = await fetch(`${base}/speech/api/v1/phrase-profiles`, { headers: headers() });
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ profiles: [{ id: "interrupt" }] });

    const remove = await fetch(`${base}/speech/api/v1/phrase-profiles/interrupt`, {
      method: "DELETE",
      headers: headers(),
    });
    expect(remove.status).toBe(200);
    expect(await remove.json()).toEqual({ deleted: true });
  });

  it("allows zero phrases for a disabled draft but not an enabled profile", async () => {
    const disabled = await fetch(`${base}/speech/api/v1/phrase-profiles/draft`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ label: "Draft", enabled: false, phrases: [] }),
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ id: "draft", enabled: false, phrases: [] });

    const enabled = await fetch(`${base}/speech/api/v1/phrase-profiles/empty`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ label: "Empty", enabled: true, phrases: [] }),
    });
    expect(enabled.status).toBe(400);

    const remove = await fetch(`${base}/speech/api/v1/phrase-profiles/draft`, {
      method: "DELETE",
      headers: headers(),
    });
    expect(remove.status).toBe(200);
  });

  it("rejects missing management credentials", async () => {
    const response = await fetch(`${base}/speech/api/v1/settings`);
    expect(response.status).toBe(401);
  });
});
