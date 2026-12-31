// @vitest-environment node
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
    if (!isSpeechCapabilityContract(payload)) throw new Error("capability contract was malformed");
    expect(payload.purposes.map((purpose) => purpose.name)).toEqual([
      "speech_stt",
      "speech_interrupt",
      "speech_phrases",
      "speech_tts",
    ]);
  });

  it("serves settings accepted by the app's guard", async () => {
    const response = await fetch(`${base}/speech/api/v1/settings`, { headers: headers() });
    expect(response.status).toBe(200);
    const payload: unknown = await response.json();
    expect(isSpeechSettings(payload)).toBe(true);
    if (!isSpeechSettings(payload)) throw new Error("speech settings were malformed");
    expect(payload.definitions).toHaveLength(22);
    expect(payload.definitions.some((definition) => definition.unit === undefined)).toBe(true);
    const keys = payload.definitions.map((definition) => definition.key);
    expect(keys).toContain("tts_max_requests");
    expect(keys).toContain("tts_requests_per_minute_per_subject");
    expect(keys).toContain("rate_limit_assets_per_ip");
    expect(keys).toContain("rate_limit_recognition_per_ip");
    expect(keys).toContain("rate_limit_synthesis_per_ip");
    expect(keys).toContain("rate_limit_window_seconds");
    expect(keys).toContain("rate_limit_max_entries");
    expect(keys).not.toContain("tts_requests_per_minute");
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
    if (!isSpeechPhraseProfile(profile)) throw new Error("phrase profile was malformed");
    expect(profile.phrases).toEqual(["stop now"]);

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

  it("rejects unknown phrase-profile fields and a trailing body", async () => {
    const unknown = await fetch(`${base}/speech/api/v1/phrase-profiles/commands`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({
        label: "Commands",
        enabled: true,
        phrases: ["next step"],
        extra: true,
      }),
    });
    expect(unknown.status).toBe(400);

    const trailing = await fetch(`${base}/speech/api/v1/phrase-profiles/commands`, {
      method: "PUT",
      headers: headers(),
      body: '{"label":"Commands","enabled":true,"phrases":["next step"]} {}',
    });
    expect(trailing.status).toBe(400);
  });

  it("serves scripted phrases-mode final then phrase events", async () => {
    const put = await fetch(`${base}/speech/api/v1/phrase-profiles/commands`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({
        label: "Commands",
        enabled: true,
        phrases: ["next step", "go back"],
      }),
    });
    expect(put.status).toBe(200);

    const payload = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = `${payload({ alg: "EdDSA", kid: "fixture", typ: "JWT" })}.${payload({
      purpose: "speech_phrases",
      claims: { phrase_profile: "commands", max_session_seconds: 600 },
      sid: "sid-1",
      sub: "user:1",
      jti: "jti-phrases",
    })}.fixture`;

    const events = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const ws = new WebSocket(`${base.replace("http", "ws")}/speech/recognition`, [
        "speech.v1",
        `bearer.${token}`,
      ]);
      const collected: Array<Record<string, unknown>> = [];
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("timed out waiting for phrase event"));
      }, 5000);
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
        const message = JSON.parse(String(event.data)) as Record<string, unknown>;
        collected.push(message);
        if (message.type === "ready") {
          ws.send(new Uint8Array([1, 2, 3]));
        }
        if (message.type === "phrase") {
          clearTimeout(timer);
          ws.close();
          resolve(collected);
        }
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("websocket error"));
      });
    });

    expect(events.map((event) => event.type)).toEqual(["ready", "partial", "final", "phrase"]);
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

    const remove = await fetch(`${base}/speech/api/v1/phrase-profiles/commands`, {
      method: "DELETE",
      headers: headers(),
    });
    expect(remove.status).toBe(200);
  });

  it("requires phraseProfile only for active phrase-bearing modes", async () => {
    const payload = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = `${payload({ alg: "EdDSA", kid: "fixture", typ: "JWT" })}.${payload({
      purpose: "speech_stt",
      claims: { max_session_seconds: 600 },
      sid: "sid-1",
      sub: "user:1",
      jti: "jti-stt",
    })}.fixture`;

    const ready = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const ws = new WebSocket(`${base.replace("http", "ws")}/speech/recognition`, [
        "speech.v1",
        `bearer.${token}`,
      ]);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("timed out waiting for ready event"));
      }, 5000);
      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            v: 1,
            type: "start",
            mode: "stt",
            phraseProfile: null,
            codec: "opus",
            sampleRate: 48000,
            frameMs: 20,
          }),
        );
      });
      ws.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as Record<string, unknown>;
        if (message.type === "ready") {
          clearTimeout(timer);
          ws.close();
          resolve(message);
        } else if (message.type === "error") {
          clearTimeout(timer);
          ws.close();
          reject(new Error(String(message.code)));
        }
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("websocket error"));
      });
    });
    expect(ready).toMatchObject({ mode: "stt", modes: ["stt"] });
    expect(ready).not.toHaveProperty("phraseProfile");
  });

  it("rejects missing management credentials", async () => {
    const response = await fetch(`${base}/speech/api/v1/settings`);
    expect(response.status).toBe(401);
  });
});
