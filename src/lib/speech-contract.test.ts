import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SPEECH_PURPOSE_INTERRUPT,
  SPEECH_PURPOSE_PHRASES,
  SPEECH_PURPOSE_STT,
  deleteSpeechPhraseProfile,
  getSpeechCapabilityContract,
  getSpeechSettings,
  isSpeechConfigured,
  isSpeechDeleted,
  isSpeechManagementConfigured,
  isSpeechPhraseProfileList,
  isSpeechProfileId,
  isSpeechSettingDefinition,
  isSpeechSettings,
  isSpeechSettingsValues,
  listSpeechPhraseProfiles,
  putSpeechPhraseProfile,
  registerSpeechCapabilityContract,
  speechClaimSchemasEqual,
  speechPurposeDrift,
  updateSpeechSettings,
  verifySpeechPhraseProfile,
  type SpeechCapabilityContract,
  type SpeechCapabilityPurpose,
  type SpeechPhraseProfile,
} from "./speech-contract";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const sttSchema = {
  required: ["max_session_seconds"],
  properties: {
    max_session_seconds: { type: "integer", minimum: 60, maximum: 3600 },
  },
};

const phraseProfileSchema = {
  required: ["phrase_profile", "max_session_seconds"],
  properties: {
    phrase_profile: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,31}$" },
    max_session_seconds: { type: "integer", minimum: 60, maximum: 3600 },
  },
};

const contract: SpeechCapabilityContract = {
  version: 1,
  audience: "speech",
  purposes: [
    {
      name: SPEECH_PURPOSE_STT,
      description: "Transcribe audio.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: sttSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
    },
    {
      name: SPEECH_PURPOSE_INTERRUPT,
      description: "Detect interrupt phrases.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: phraseProfileSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
    },
    {
      name: SPEECH_PURPOSE_PHRASES,
      description: "Detect phrases over finalized speech.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: phraseProfileSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
    },
  ],
};

const sttPurpose = contract.purposes[0] as SpeechCapabilityPurpose;

const authPurpose = {
  name: SPEECH_PURPOSE_STT,
  audience: "speech",
  description: "Transcribe audio.",
  defaultTtlSeconds: 600,
  maxTtlSeconds: 3600,
  claimSchema: JSON.stringify(sttSchema),
  revocable: false,
  requireIntrospection: false,
  maxMintsPerMinute: 120,
  enabled: true,
  createdAt: "2026-12-14T00:00:00Z",
  updatedAt: "2026-12-14T00:00:00Z",
  serviceMinters: [],
  sessionMinters: ["app"],
};

const profile: SpeechPhraseProfile = {
  id: "interrupt",
  label: "Interrupt",
  enabled: true,
  phrases: ["stop", "cancel"],
};

function singlePurposeContract(): SpeechCapabilityContract {
  return { ...contract, purposes: [sttPurpose] };
}

beforeEach(() => {
  fetchMock.mockReset();
  process.env.SPEECH_SERVICE_URL = "http://speech.test:8083";
  process.env.SPEECH_API_TOKEN = "speech-token";
  process.env.AUTH_SERVICE_URL = "http://auth.test:8082";
  process.env.AUTH_API_TOKEN = "service-token";
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SPEECH_SERVICE_URL;
  delete process.env.SPEECH_API_TOKEN;
  delete process.env.AUTH_SERVICE_URL;
  delete process.env.AUTH_API_TOKEN;
});

describe("speech capability contract", () => {
  it("fetches and validates the contract through the management API", async () => {
    fetchMock.mockResolvedValue(jsonResponse(contract));
    await expect(getSpeechCapabilityContract()).resolves.toEqual(contract);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://speech.test:8083/speech/api/v1/capability-contract");
    expect(init.headers).toMatchObject({ authorization: "Bearer speech-token" });
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("accepts a contract fixture containing speech_phrases", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...contract, purposes: contract.purposes }));
    await expect(getSpeechCapabilityContract()).resolves.toMatchObject({
      version: 1,
      audience: "speech",
      purposes: [
        { name: SPEECH_PURPOSE_STT },
        { name: SPEECH_PURPOSE_INTERRUPT },
        { name: SPEECH_PURPOSE_PHRASES },
      ],
    });
  });

  it("fails before any request when SPEECH_API_TOKEN is missing", async () => {
    delete process.env.SPEECH_API_TOKEN;
    await expect(getSpeechCapabilityContract()).rejects.toMatchObject({
      name: "SpeechContractError",
      status: 0,
      retryable: false,
      message: "SPEECH_API_TOKEN is not configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports an unsupported contract version", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...contract, version: 2 }));
    await expect(getSpeechCapabilityContract()).rejects.toMatchObject({
      name: "SpeechContractError",
      message: "unsupported speech capability contract version 2; this app supports version 1",
    });
  });

  it("rejects a contract for another audience", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...contract, audience: "media" }));
    await expect(getSpeechCapabilityContract()).rejects.toMatchObject({
      name: "SpeechContractError",
      message: 'speech capability contract audience "media" is not "speech"',
    });
  });

  it("rejects malformed purposes and unsupported schema keywords", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...contract,
        purposes: [
          {
            ...sttPurpose,
            claimSchema: { ...sttSchema, additionalProperties: false },
          },
        ],
      }),
    );
    await expect(getSpeechCapabilityContract()).rejects.toMatchObject({
      name: "SpeechContractError",
      message: "invalid speech capability contract response",
    });
  });

  it("marks network and 5xx failures retryable but not 4xx failures", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(getSpeechCapabilityContract()).rejects.toMatchObject({ retryable: true });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503));
    await expect(getSpeechCapabilityContract()).rejects.toMatchObject({ retryable: true });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));
    await expect(getSpeechCapabilityContract()).rejects.toMatchObject({ retryable: false });
  });

  it("compares claim schemas structurally, ignoring object key order", () => {
    expect(
      speechClaimSchemasEqual(
        { required: ["max_session_seconds"], properties: { max_session_seconds: { type: "integer" } } },
        { properties: { max_session_seconds: { type: "integer" } }, required: ["max_session_seconds"] },
      ),
    ).toBe(true);
    expect(
      speechClaimSchemasEqual(
        { required: ["max_session_seconds"], properties: { max_session_seconds: { type: "integer" } } },
        { required: ["max_session_seconds"], properties: { max_session_seconds: { type: "string" } } },
      ),
    ).toBe(false);
  });

  it("reports speech-owned drift with expected and actual values", () => {
    const drift = speechPurposeDrift(sttPurpose, {
      audience: "other",
      enabled: false,
      defaultTtlSeconds: 60,
      maxTtlSeconds: 120,
      claimSchema: JSON.stringify({ ...sttSchema, properties: {} }),
      revocable: true,
      requireIntrospection: true,
      maxMintsPerMinute: 1,
    });
    expect(drift.map((item) => item.field)).toEqual([
      "audience",
      "enabled",
      "defaultTtlSeconds",
      "maxTtlSeconds",
      "revocable",
      "requireIntrospection",
      "maxMintsPerMinute",
      "claimSchema",
    ]);
    expect(drift[0]).toEqual({ field: "audience", expected: '"speech"', actual: '"other"' });
  });

  it("creates an absent purpose with the app as a session minter", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse(authPurpose));

    const result = await registerSpeechCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      retry: { attempts: 1 },
    });
    expect(result).toEqual({
      skipped: false,
      created: [SPEECH_PURPOSE_STT],
      existing: [],
    });

    const [putUrl, putInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(putUrl).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/speech_stt",
    );
    expect(putInit.method).toBe("PUT");
    expect(JSON.parse(String(putInit.body))).toEqual({
      audience: "speech",
      description: "Transcribe audio.",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: sttSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
      enabled: true,
      serviceMinters: [],
      sessionMinters: ["app"],
    });
  });

  it("unions the app into an existing compatible purpose's session minters", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(
        jsonResponse({
          ...authPurpose,
          sessionMinters: ["reports"],
          serviceMinters: ["worker"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...authPurpose,
          sessionMinters: ["reports"],
          serviceMinters: ["worker"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...authPurpose,
          sessionMinters: ["reports", "app"],
          serviceMinters: ["worker"],
        }),
      );

    const result = await registerSpeechCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      retry: { attempts: 1 },
    });
    expect(result).toEqual({
      skipped: false,
      created: [],
      existing: [SPEECH_PURPOSE_STT],
    });

    const [putUrl, putInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(putUrl).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/speech_stt/minters",
    );
    expect(JSON.parse(String(putInit.body))).toEqual({
      sessionMinters: ["reports", "app"],
      serviceMinters: ["worker"],
    });
  });

  it("fails closed on speech-owned drift without rewriting the purpose", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse({ ...authPurpose, audience: "other" }));

    await expect(
      registerSpeechCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 1 },
      }),
    ).rejects.toThrow(
      'speech purpose "speech_stt" drifts from the speech contract: ' +
        'audience expected "speech", got "other"',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("adds a service client to service minters", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ ...authPurpose, sessionMinters: [] }));

    await registerSpeechCapabilityContract({
      appClientId: "worker",
      appClientKind: "service",
      retry: { attempts: 1 },
    });
    const [, putInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(JSON.parse(String(putInit.body))).toMatchObject({
      serviceMinters: ["worker"],
      sessionMinters: [],
    });
  });

  it("skips cleanly when SPEECH_SERVICE_URL is unset", async () => {
    delete process.env.SPEECH_SERVICE_URL;
    await expect(
      registerSpeechCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
      }),
    ).resolves.toEqual({
      skipped: true,
      created: [],
      existing: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a missing phrase profile", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404));

    await expect(verifySpeechPhraseProfile("interrupt")).rejects.toMatchObject({
      name: "SpeechContractError",
      status: 404,
      message: 'speech phrase profile "interrupt" does not exist',
    });
  });

  it("rejects a disabled phrase profile", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...profile, enabled: false }));

    await expect(verifySpeechPhraseProfile("interrupt")).rejects.toMatchObject({
      name: "SpeechContractError",
      message: 'speech phrase profile "interrupt" is disabled',
    });
  });

  it("rejects a malformed phrase profile response", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...profile, phrases: "stop" }));

    await expect(verifySpeechPhraseProfile("interrupt")).rejects.toMatchObject({
      name: "SpeechContractError",
      message: "invalid speech phrase profile response",
    });
  });

  it("retries transient failures and then registers", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "starting" }, 503))
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse(authPurpose));

    const sleep = vi.fn(async () => {});
    await expect(
      registerSpeechCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 2, delayMs: 5, sleep },
      }),
    ).resolves.toMatchObject({ created: [SPEECH_PURPOSE_STT] });
    expect(sleep).toHaveBeenCalledWith(5);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not retry a deterministic contract failure", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          ...singlePurposeContract(),
          purposes: [
            {
              ...sttPurpose,
              defaultTtlSeconds: 1,
              maxTtlSeconds: 2,
              maxMintsPerMinute: 1,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse(authPurpose));
    await expect(
      registerSpeechCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 5, delayMs: 1, sleep: async () => {} },
      }),
    ).rejects.toThrow("maxTtlSeconds");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("speech management helpers", () => {
  const settingsPayload = {
    settings: { tts_speed: 1, max_sessions: 4 },
    definitions: [
      { key: "tts_speed", label: "Speed", type: "float", default: 1, min: 0.5, max: 2 },
      { key: "max_sessions", label: "Sessions", type: "int", default: 4, min: 1, max: 64 },
    ],
  };

  it("accepts a definition with an omitted unit and rejects bad ranges/types", () => {
    expect(isSpeechSettingDefinition(settingsPayload.definitions[0])).toBe(true);
    expect(
      isSpeechSettingDefinition({ ...settingsPayload.definitions[0], min: 3, default: 1 }),
    ).toBe(false);
    expect(
      isSpeechSettingDefinition({ ...settingsPayload.definitions[0], type: "string" }),
    ).toBe(false);
    expect(
      isSpeechSettingDefinition({ ...settingsPayload.definitions[1], default: 4.5 }),
    ).toBe(false);
    expect(
      isSpeechSettingDefinition({ ...settingsPayload.definitions[0], unit: "" }),
    ).toBe(false);
  });

  it("requires every definition key and allows extra numeric values", () => {
    expect(isSpeechSettings(settingsPayload)).toBe(true);
    expect(
      isSpeechSettings({ ...settingsPayload, settings: { ...settingsPayload.settings, extra: 3 } }),
    ).toBe(true);
    expect(
      isSpeechSettings({ ...settingsPayload, settings: { tts_speed: 1 } }),
    ).toBe(false);
    expect(
      isSpeechSettings({ ...settingsPayload, settings: { ...settingsPayload.settings, tts_speed: "fast" } }),
    ).toBe(false);
    expect(isSpeechSettingsValues({ settings: { tts_speed: 1 } })).toBe(true);
    expect(isSpeechSettingsValues({ settings: { tts_speed: null } })).toBe(false);
  });

  it("rejects duplicate profile IDs and non-exact delete bodies", () => {
    const profile = { id: "stop", label: "Stop", enabled: true, phrases: ["stop"] };
    expect(isSpeechPhraseProfileList({ profiles: [profile] })).toBe(true);
    expect(isSpeechPhraseProfileList({ profiles: [profile, profile] })).toBe(false);
    expect(isSpeechDeleted({ deleted: true })).toBe(true);
    expect(isSpeechDeleted({ deleted: false })).toBe(false);
    expect(isSpeechDeleted({ deleted: true, extra: 1 })).toBe(false);
    expect(isSpeechProfileId("stop")).toBe(true);
    expect(isSpeechProfileId("Stop")).toBe(false);
    expect(isSpeechProfileId("1stop")).toBe(false);
  });

  it("reads settings through the management API", async () => {
    fetchMock.mockResolvedValue(jsonResponse(settingsPayload));
    await expect(getSpeechSettings()).resolves.toEqual(settingsPayload);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://speech.test:8083/speech/api/v1/settings");
    expect(init.headers).toMatchObject({ authorization: "Bearer speech-token" });
    expect(init.method ?? "GET").toBe("GET");
  });

  it("patches settings with JSON and validates the response", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ settings: { ...settingsPayload.settings, tts_speed: 1.1 } }));
    await expect(updateSpeechSettings({ tts_speed: 1.1 })).resolves.toMatchObject({
      settings: { tts_speed: 1.1 },
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://speech.test:8083/speech/api/v1/settings");
    expect(init.method).toBe("PATCH");
    expect(init.headers).toMatchObject({
      authorization: "Bearer speech-token",
      "content-type": "application/json",
    });
    expect(init.body).toBe(JSON.stringify({ tts_speed: 1.1 }));
  });

  it("lists, puts, and deletes phrase profiles", async () => {
    const profile = { id: "stop", label: "Stop", enabled: true, phrases: ["stop"] };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ profiles: [profile] }))
      .mockResolvedValueOnce(jsonResponse(profile))
      .mockResolvedValueOnce(jsonResponse({ deleted: true }));

    await expect(listSpeechPhraseProfiles()).resolves.toEqual([profile]);
    await expect(
      putSpeechPhraseProfile("stop", { label: "Stop", enabled: true, phrases: ["stop"] }),
    ).resolves.toEqual(profile);
    await expect(deleteSpeechPhraseProfile("stop")).resolves.toBeUndefined();

    const putCall = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(putCall[1].method).toBe("PUT");
    expect(putCall[1].body).toBe(
      JSON.stringify({ label: "Stop", enabled: true, phrases: ["stop"] }),
    );
    const deleteCall = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(deleteCall[1].method).toBe("DELETE");
    expect(deleteCall[1].body).toBeUndefined();
  });

  it("rejects a malformed put ID and a mismatched response ID", async () => {
    await expect(
      putSpeechPhraseProfile("Bad ID", { label: "Stop", enabled: true, phrases: ["stop"] }),
    ).rejects.toMatchObject({ name: "SpeechContractError", status: 0 });
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "other", label: "Stop", enabled: true, phrases: ["stop"] }),
    );
    await expect(
      putSpeechPhraseProfile("stop", { label: "Stop", enabled: true, phrases: ["stop"] }),
    ).rejects.toMatchObject({ message: /does not match/ });
  });

  it("rejects a malformed delete response and an empty ID", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ deleted: false }));
    await expect(deleteSpeechPhraseProfile("stop")).rejects.toMatchObject({
      message: "invalid speech phrase profile delete response",
    });
    await expect(deleteSpeechPhraseProfile("  ")).rejects.toMatchObject({
      message: "the speech phrase profile id is required",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("derives the configuration flags", () => {
    expect(isSpeechConfigured()).toBe(true);
    expect(isSpeechManagementConfigured()).toBe(true);
    delete process.env.SPEECH_API_TOKEN;
    expect(isSpeechManagementConfigured()).toBe(false);
  });
});
