import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SPEECH_PURPOSE_KWS,
  SPEECH_PURPOSE_STT,
  getSpeechCapabilityContract,
  registerSpeechCapabilityContract,
  speechClaimSchemasEqual,
  speechPurposeDrift,
  verifySpeechKeywordProfile,
  type SpeechCapabilityContract,
  type SpeechCapabilityPurpose,
  type SpeechKeywordProfile,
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

const kwsSchema = {
  required: ["kws_profile", "max_session_seconds"],
  properties: {
    kws_profile: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,31}$" },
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
      name: SPEECH_PURPOSE_KWS,
      description: "Detect keywords.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: kwsSchema,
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

const profile: SpeechKeywordProfile = {
  id: "interrupt",
  label: "Interrupt",
  purpose: "interrupt",
  match: "standalone",
  confirm: "asr",
  enabled: true,
  keywords: ["stop", "cancel"],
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
      keywordProfile: null,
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
      keywordProfile: null,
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
        keywordProfile: "interrupt",
      }),
    ).resolves.toEqual({
      skipped: true,
      created: [],
      existing: [],
      keywordProfile: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("verifies an existing enabled keyword profile", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse(authPurpose))
      .mockResolvedValueOnce(jsonResponse(authPurpose))
      .mockResolvedValueOnce(jsonResponse(profile));

    const result = await registerSpeechCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      keywordProfile: "interrupt",
      retry: { attempts: 1 },
    });
    expect(result.keywordProfile).toBe("interrupt");

    const [url, init] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(url).toBe("http://speech.test:8083/speech/api/v1/keyword-profiles/interrupt");
    expect(init.headers).toMatchObject({ authorization: "Bearer speech-token" });
    expect(init.cache).toBe("no-store");
  });

  it("rejects a missing keyword profile", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404));

    await expect(verifySpeechKeywordProfile("interrupt")).rejects.toMatchObject({
      name: "SpeechContractError",
      status: 404,
      message: 'speech keyword profile "interrupt" does not exist',
    });
  });

  it("rejects a disabled keyword profile", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...profile, enabled: false }));

    await expect(verifySpeechKeywordProfile("interrupt")).rejects.toMatchObject({
      name: "SpeechContractError",
      message: 'speech keyword profile "interrupt" is disabled',
    });
  });

  it("rejects a malformed keyword profile response", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...profile, purpose: "unknown" }));

    await expect(verifySpeechKeywordProfile("interrupt")).rejects.toMatchObject({
      name: "SpeechContractError",
      message: "invalid speech keyword profile response",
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
