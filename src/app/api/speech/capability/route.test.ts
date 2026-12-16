import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUser } from "@/lib/auth";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
  AuthServiceError: class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  },
  mintCapability: vi.fn(),
}));
vi.mock("@/lib/observability", () => ({
  logOriginRejection: vi.fn(),
}));
vi.mock("@/lib/speech-active-profile", () => ({
  getActiveInterruptProfile: vi.fn(),
}));
vi.mock("@/lib/speech-contract", () => ({
  isSpeechConfigured: vi.fn(),
  isSpeechProfileId: (value: unknown): value is string =>
    typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(value),
  verifySpeechPhraseProfile: vi.fn(),
  SpeechContractError: class SpeechContractError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "SpeechContractError";
      this.status = status;
    }
  },
  SPEECH_PURPOSE_STT: "speech_stt",
  SPEECH_PURPOSE_INTERRUPT: "speech_interrupt",
  SPEECH_PURPOSE_PHRASES: "speech_phrases",
  SPEECH_PURPOSE_TTS: "speech_tts",
}));

import { AuthServiceError, mintCapability } from "@/lib/auth-client";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { getActiveInterruptProfile } from "@/lib/speech-active-profile";
import {
  isSpeechConfigured,
  SpeechContractError,
  SPEECH_PURPOSE_INTERRUPT,
  SPEECH_PURPOSE_PHRASES,
  SPEECH_PURPOSE_STT,
  SPEECH_PURPOSE_TTS,
  verifySpeechPhraseProfile,
} from "@/lib/speech-contract";
import { POST } from "./route";

const user: AppUser = {
  sub: "sub-1",
  username: "u",
  name: "U",
  role: "admin",
  createdAt: "",
  bannedUntil: null,
  banReason: null,
};

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockMint = vi.mocked(mintCapability);
const mockActiveProfile = vi.mocked(getActiveInterruptProfile);
const mockIsConfigured = vi.mocked(isSpeechConfigured);
const mockVerify = vi.mocked(verifySpeechPhraseProfile);

function request(headers: Record<string, string> = {}, body?: string) {
  return new Request("http://localhost/api/speech/capability", {
    method: "POST",
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

function jsonRequest(body: unknown, headers: Record<string, string> = {}) {
  return request(
    { "content-type": "application/json", ...headers },
    typeof body === "string" ? body : JSON.stringify(body),
  );
}

function capability(purpose: string) {
  return {
    token: `${purpose}-token`,
    jti: `${purpose}-jti`,
    expiresAt: 1_760_000_000,
    purpose,
    audience: "speech",
    sub: "user:1",
  };
}

function profile(id: string) {
  return { id, label: `Profile ${id}`, enabled: true, phrases: ["stop", "cancel"] };
}

function mockMints() {
  mockMint.mockImplementation((_token, purpose) => Promise.resolve(capability(purpose)));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("POST /api/speech/capability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser.mockResolvedValue(user);
    mockToken.mockResolvedValue("session-token");
    mockIsConfigured.mockReturnValue(true);
    mockActiveProfile.mockReturnValue({ raw: "interrupt", id: "interrupt" });
    mockVerify.mockImplementation((id) => Promise.resolve(profile(id)));
    mockMints();
  });

  it("requires a session before reading the body", async () => {
    mockToken.mockResolvedValue(null);
    const response = await POST(request({ "content-type": "application/json" }, "{"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("rejects a revoked session before configuration and body branches", async () => {
    mockUser.mockResolvedValue(null);
    mockIsConfigured.mockReturnValue(false);
    const response = await POST(request({ "content-type": "application/json" }, "{"));
    expect(response.status).toBe(401);
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin request before reading the body", async () => {
    const response = await POST(
      request({ origin: "https://evil.example", "content-type": "application/json" }, "{"),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "cross_origin_request" });
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("rejects an invalid body even when speech is unconfigured", async () => {
    mockIsConfigured.mockReturnValue(false);
    const response = await POST(jsonRequest({ phrasesProfile: "commands", extra: true }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_request" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("returns an empty mode list for a valid request when speech is unconfigured", async () => {
    mockIsConfigured.mockReturnValue(false);
    const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ modes: [] });
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("treats an absent body or an empty object as no phrases request", async () => {
    let response = await POST(request());
    expect(response.status).toBe(200);
    let body = (await response.json()) as Record<string, unknown>;
    expect(body.phrases).toBeUndefined();
    expect(body.modes).toEqual(["stt", "interrupt"]);
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledWith("interrupt", 2000);
    expect(mockMint).not.toHaveBeenCalledWith(
      "session-token",
      SPEECH_PURPOSE_PHRASES,
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );

    response = await POST(jsonRequest({}));
    expect(response.status).toBe(200);
    body = (await response.json()) as Record<string, unknown>;
    expect(body.phrases).toBeUndefined();
    expect(body.modes).toEqual(["stt", "interrupt"]);
  });

  it("returns STT, interrupt, and TTS with recognition-only modes", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body: unknown = await response.json();
    expect(body).toEqual({
      stt: { token: "speech_stt-token", expiresAt: 1_760_000_000, maxSessionSeconds: 600 },
      interrupt: {
        token: "speech_interrupt-token",
        expiresAt: 1_760_000_000,
        phraseProfile: "interrupt",
        maxSessionSeconds: 600,
      },
      tts: {
        token: "speech_tts-token",
        expiresAt: 1_760_000_000,
        maxChars: 1000,
        maxRequests: 100,
      },
      modes: ["stt", "interrupt"],
    });
    expect(JSON.stringify(body)).not.toContain("speech-token");
    expect(mockVerify).toHaveBeenCalledWith("interrupt", 2000);
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      SPEECH_PURPOSE_STT,
      { max_session_seconds: 600 },
      600,
      { timeoutMs: 8000 },
    );
  });

  it("verifies and mints a requested phrases profile independently of interrupt", async () => {
    const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      stt: { token: "speech_stt-token", expiresAt: 1_760_000_000, maxSessionSeconds: 600 },
      interrupt: {
        token: "speech_interrupt-token",
        expiresAt: 1_760_000_000,
        phraseProfile: "interrupt",
        maxSessionSeconds: 600,
      },
      phrases: {
        token: "speech_phrases-token",
        expiresAt: 1_760_000_000,
        phraseProfile: "commands",
        maxSessionSeconds: 600,
      },
      tts: {
        token: "speech_tts-token",
        expiresAt: 1_760_000_000,
        maxChars: 1000,
        maxRequests: 100,
      },
      modes: ["stt", "interrupt", "phrases"],
    });
    expect(mockVerify).toHaveBeenCalledWith("interrupt", 2000);
    expect(mockVerify).toHaveBeenCalledWith("commands", 2000);
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      SPEECH_PURPOSE_PHRASES,
      { phrase_profile: "commands", max_session_seconds: 600 },
      600,
      { timeoutMs: 8000 },
    );
    expect(JSON.stringify(body)).not.toContain("stop");
    expect(JSON.stringify(body)).not.toContain("session-token");
  });

  it("accepts a case-insensitive JSON media type with parameters", async () => {
    const response = await POST(
      request(
        { "content-type": "Application/JSON; charset=utf-8" },
        JSON.stringify({ phrasesProfile: "commands" }),
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "interrupt", "phrases"]);
  });

  it("accepts a body of exactly 1024 bytes", async () => {
    const base = JSON.stringify({ phrasesProfile: "commands" });
    const padded = base + " ".repeat(1024 - base.length);
    const response = await POST(
      request({ "content-type": "application/json" }, padded),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "interrupt", "phrases"]);
  });

  it("mints phrases without an active interrupt profile", async () => {
    mockActiveProfile.mockReturnValue({ raw: null, id: null });
    const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "phrases"]);
    expect(body.interrupt).toBeUndefined();
    expect(body.phrases).toBeDefined();
    expect(mockVerify).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledWith("commands", 2000);
  });

  it("keeps phrases when interrupt verification fails", async () => {
    mockVerify.mockImplementation((id) =>
      id === "interrupt"
        ? Promise.reject(new SpeechContractError(404, "not found"))
        : Promise.resolve(profile(id)),
    );
    const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "phrases"]);
    expect(body.interrupt).toBeUndefined();
    expect(body.phrases).toBeDefined();
    expect(body.stt).toBeDefined();
    expect(body.tts).toBeDefined();
  });

  it("keeps STT/TTS/interrupt when the requested phrases profile cannot be verified", async () => {
    const failures = [
      new SpeechContractError(404, "not found"),
      new SpeechContractError(0, "timeout"),
      new SpeechContractError(503, "unavailable"),
      new SpeechContractError(0, "invalid speech phrase profile response"),
    ];
    for (const failure of failures) {
      mockVerify.mockImplementation((id) =>
        id === "interrupt"
          ? Promise.resolve(profile(id))
          : Promise.reject(failure),
      );
      const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.modes).toEqual(["stt", "interrupt"]);
      expect(body.phrases).toBeUndefined();
      expect(body.stt).toBeDefined();
      expect(body.tts).toBeDefined();
      expect(body.interrupt).toBeDefined();
      expect(mockVerify).toHaveBeenCalledWith("commands", 2000);
    }
    expect(mockMint).not.toHaveBeenCalledWith(
      "session-token",
      SPEECH_PURPOSE_PHRASES,
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("keeps other capabilities when the phrases mint fails", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === SPEECH_PURPOSE_PHRASES) {
        return Promise.reject(new AuthServiceError(503, "busy"));
      }
      return Promise.resolve(capability(purpose));
    });
    const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "interrupt"]);
    expect(body.phrases).toBeUndefined();
    expect(body.stt).toBeDefined();
    expect(body.tts).toBeDefined();
    expect(body.interrupt).toBeDefined();
  });

  it("keeps phrases when only the interrupt mint fails", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === SPEECH_PURPOSE_INTERRUPT) {
        return Promise.reject(new AuthServiceError(503, "busy"));
      }
      return Promise.resolve(capability(purpose));
    });
    const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "phrases"]);
    expect(body.interrupt).toBeUndefined();
    expect(body.phrases).toBeDefined();
    expect(body.stt).toBeDefined();
    expect(body.tts).toBeDefined();
  });

  it("omits interrupt when the active profile is unset or invalid", async () => {
    mockActiveProfile.mockReturnValue({ raw: null, id: null });
    let response = await POST(request());
    expect((await response.json()) as Record<string, unknown>).toMatchObject({ modes: ["stt"] });
    mockActiveProfile.mockReturnValue({ raw: "Invalid", id: null });
    response = await POST(request());
    expect((await response.json()) as Record<string, unknown>).toMatchObject({ modes: ["stt"] });
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("keeps phrases when the interrupt active-profile read fails", async () => {
    mockActiveProfile.mockImplementation(() => {
      throw new Error("db unavailable");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await POST(jsonRequest({ phrasesProfile: "commands" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "phrases"]);
    expect(body.interrupt).toBeUndefined();
    expect(body.phrases).toBeDefined();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("db unavailable");
    warn.mockRestore();
  });

  it("fails closed when a required mint fails", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === SPEECH_PURPOSE_STT) return Promise.reject(new AuthServiceError(503, "down"));
      return Promise.resolve(capability(purpose));
    });
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "speech_capability_failed" });
  });

  it("uses status precedence for mixed required failures", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === SPEECH_PURPOSE_STT) return Promise.reject(new AuthServiceError(429, "slow down"));
      if (purpose === SPEECH_PURPOSE_TTS) return Promise.reject(new AuthServiceError(503, "down"));
      return Promise.resolve(capability(purpose));
    });
    expect((await POST(request())).status).toBe(429);
  });

  it("maps a 401 mint failure to 401", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === SPEECH_PURPOSE_STT) return Promise.reject(new AuthServiceError(401, "expired"));
      return Promise.resolve(capability(purpose));
    });
    expect((await POST(request())).status).toBe(401);
  });

  it("rejects every invalid request shape without minting or verifying", async () => {
    const cases: Array<{ name: string; request: Request }> = [
      { name: "array", request: jsonRequest([]) },
      { name: "string", request: jsonRequest("commands") },
      { name: "number", request: jsonRequest(1) },
      { name: "null", request: jsonRequest("null") },
      { name: "whitespace only", request: jsonRequest("   ") },
      { name: "unknown field", request: jsonRequest({ unknown: "commands" }) },
      {
        name: "duplicate key",
        request: request(
          { "content-type": "application/json" },
          '{"phrasesProfile":"commands","phrasesProfile":"other"}',
        ),
      },
      { name: "non-string profile", request: jsonRequest({ phrasesProfile: 1 }) },
      { name: "empty profile", request: jsonRequest({ phrasesProfile: "" }) },
      { name: "padded profile", request: jsonRequest({ phrasesProfile: " commands " }) },
      { name: "bad profile grammar", request: jsonRequest({ phrasesProfile: "Bad" }) },
      { name: "extra field", request: jsonRequest({ phrasesProfile: "commands", extra: true }) },
      { name: "invalid JSON", request: jsonRequest("{") },
      {
        name: "oversize body",
        request: request({ "content-type": "application/json" }, "a".repeat(1025)),
      },
      {
        name: "missing content type",
        request: request({}, '{"phrasesProfile":"commands"}'),
      },
      {
        name: "wrong content type",
        request: request(
          { "content-type": "text/plain" },
          '{"phrasesProfile":"commands"}',
        ),
      },
      {
        name: "non-json subtype",
        request: request(
          { "content-type": "application/jsonp" },
          '{"phrasesProfile":"commands"}',
        ),
      },
    ];
    for (const item of cases) {
      const response = await POST(item.request);
      expect(response.status, item.name).toBe(400);
      expect(await response.json(), item.name).toEqual({ error: "invalid_request" });
      expect(response.headers.get("cache-control"), item.name).toBe("no-store");
    }
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it("launches required mints and optional profile work concurrently", async () => {
    const stt = deferred<ReturnType<typeof capability>>();
    const tts = deferred<ReturnType<typeof capability>>();
    const interruptMint = deferred<ReturnType<typeof capability>>();
    const phrasesMint = deferred<ReturnType<typeof capability>>();
    const interruptVerify = deferred<ReturnType<typeof profile>>();
    const phrasesVerify = deferred<ReturnType<typeof profile>>();

    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === SPEECH_PURPOSE_STT) return stt.promise;
      if (purpose === SPEECH_PURPOSE_TTS) return tts.promise;
      if (purpose === SPEECH_PURPOSE_INTERRUPT) return interruptMint.promise;
      return phrasesMint.promise;
    });
    mockVerify.mockImplementation((id) =>
      id === "interrupt" ? interruptVerify.promise : phrasesVerify.promise,
    );

    const pending = POST(jsonRequest({ phrasesProfile: "commands" }));
    await settle();
    expect(mockVerify).toHaveBeenCalledWith("interrupt", 2000);
    expect(mockVerify).toHaveBeenCalledWith("commands", 2000);
    expect(mockMint.mock.calls.map((call) => call[1]).sort()).toEqual([
      SPEECH_PURPOSE_STT,
      SPEECH_PURPOSE_TTS,
    ]);

    interruptVerify.resolve(profile("interrupt"));
    phrasesVerify.resolve(profile("commands"));
    await settle();
    expect(mockMint.mock.calls.map((call) => call[1]).sort()).toEqual([
      SPEECH_PURPOSE_INTERRUPT,
      SPEECH_PURPOSE_PHRASES,
      SPEECH_PURPOSE_STT,
      SPEECH_PURPOSE_TTS,
    ]);

    stt.resolve(capability(SPEECH_PURPOSE_STT));
    tts.resolve(capability(SPEECH_PURPOSE_TTS));
    interruptMint.resolve(capability(SPEECH_PURPOSE_INTERRUPT));
    phrasesMint.resolve(capability(SPEECH_PURPOSE_PHRASES));
    const response = await pending;
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt", "interrupt", "phrases"]);
  });
});
