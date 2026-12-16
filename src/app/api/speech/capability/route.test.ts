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
  SPEECH_PURPOSE_TTS: "speech_tts",
}));

import { AuthServiceError, mintCapability } from "@/lib/auth-client";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { getActiveInterruptProfile } from "@/lib/speech-active-profile";
import {
  isSpeechConfigured,
  SpeechContractError,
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

function mockMints() {
  mockMint.mockImplementation((_token, purpose) => Promise.resolve(capability(purpose)));
}

describe("POST /api/speech/capability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser.mockResolvedValue(user);
    mockToken.mockResolvedValue("session-token");
    mockIsConfigured.mockReturnValue(true);
    mockActiveProfile.mockReturnValue({ raw: "interrupt", id: "interrupt" });
    mockVerify.mockResolvedValue({
      id: "interrupt",
      label: "Interrupt",
      enabled: true,
      phrases: ["stop"],
    });
    mockMints();
  });

  it("requires a session", async () => {
    mockToken.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("rejects a revoked session before configuration branches", async () => {
    mockUser.mockResolvedValue(null);
    mockIsConfigured.mockReturnValue(false);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin request after authenticating", async () => {
    const response = await POST(request({ origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "cross_origin_request" });
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("returns an empty mode list when speech is unconfigured", async () => {
    mockIsConfigured.mockReturnValue(false);
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ modes: [] });
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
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
      "speech_stt",
      { max_session_seconds: 600 },
      600,
      { timeoutMs: 8000 },
    );
  });

  it("ignores any client-supplied body or claims", async () => {
    const response = await POST(
      request(
        { "content-type": "application/json" },
        JSON.stringify({
          purpose: "speech_interrupt",
          claims: { phrase_profile: "attacker", max_session_seconds: 99999 },
        }),
      ),
    );
    expect(response.status).toBe(200);
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      "speech_interrupt",
      { phrase_profile: "interrupt", max_session_seconds: 600 },
      600,
      { timeoutMs: 8000 },
    );
    expect(mockMint).not.toHaveBeenCalledWith(
      "session-token",
      "speech_interrupt",
      { phrase_profile: "attacker", max_session_seconds: 99999 },
      600,
      { timeoutMs: 8000 },
    );
  });

  it("omits interrupt when the profile is disabled or cannot be verified", async () => {
    mockVerify.mockRejectedValue(new SpeechContractError(404, "not found"));
    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt"]);
    expect(body.interrupt).toBeUndefined();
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

  it("omits interrupt when the app selection cannot be read", async () => {
    mockActiveProfile.mockImplementation(() => {
      throw new Error("db unavailable");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt"]);
    expect(body.interrupt).toBeUndefined();
    expect(body.stt).toBeDefined();
    expect(body.tts).toBeDefined();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("db unavailable");
    warn.mockRestore();
  });

  it("keeps STT/TTS when only interrupt minting fails", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === "speech_interrupt") {
        return Promise.reject(new AuthServiceError(503, "busy"));
      }
      return Promise.resolve(capability(purpose));
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.modes).toEqual(["stt"]);
    expect(body.interrupt).toBeUndefined();
    expect(body.tts).toBeDefined();
  });

  it("fails closed when a required mint fails", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === "speech_stt") return Promise.reject(new AuthServiceError(503, "down"));
      return Promise.resolve(capability(purpose));
    });
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "speech_capability_failed" });
  });

  it("uses status precedence for mixed required failures", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === "speech_stt") return Promise.reject(new AuthServiceError(429, "slow down"));
      if (purpose === "speech_tts") return Promise.reject(new AuthServiceError(503, "down"));
      return Promise.resolve(capability(purpose));
    });
    expect((await POST(request())).status).toBe(429);
  });

  it("maps a 401 mint failure to 401", async () => {
    mockMint.mockImplementation((_token, purpose) => {
      if (purpose === "speech_stt") return Promise.reject(new AuthServiceError(401, "expired"));
      return Promise.resolve(capability(purpose));
    });
    expect((await POST(request())).status).toBe(401);
  });
});
