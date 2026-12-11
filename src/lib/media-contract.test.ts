import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEDIA_PURPOSE_READ_ASSET,
  MEDIA_PURPOSE_UPLOAD,
  claimSchemasEqual,
  getMediaCapabilityContract,
  mediaPurposeDrift,
  registerMediaCapabilityContract,
  type MediaCapabilityContract,
  type MediaCapabilityPurpose,
} from "./media-contract";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const assetSchema = {
  required: ["asset_id"],
  properties: { asset_id: { type: "string", pattern: "^[a-f0-9]{64}$" } },
};

const contract: MediaCapabilityContract = {
  version: 1,
  audience: "media",
  purposes: [
    {
      name: MEDIA_PURPOSE_READ_ASSET,
      description: "Read one asset.",
      audience: "media",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: assetSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 6000,
    },
  ],
};

const authPurpose = {
  name: MEDIA_PURPOSE_READ_ASSET,
  audience: "media",
  description: "Read one asset.",
  defaultTtlSeconds: 600,
  maxTtlSeconds: 3600,
  claimSchema: JSON.stringify(assetSchema),
  revocable: false,
  requireIntrospection: false,
  maxMintsPerMinute: 6000,
  enabled: true,
  createdAt: "2026-12-11T00:00:00Z",
  updatedAt: "2026-12-11T00:00:00Z",
  serviceMinters: [],
  sessionMinters: ["app"],
};

beforeEach(() => {
  fetchMock.mockReset();
  process.env.MEDIA_SERVICE_URL = "http://media.test:8081";
  process.env.MEDIA_API_TOKEN = "media-token";
  process.env.AUTH_SERVICE_URL = "http://auth.test:8082";
  process.env.AUTH_API_TOKEN = "service-token";
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MEDIA_SERVICE_URL;
  delete process.env.MEDIA_API_TOKEN;
  delete process.env.AUTH_SERVICE_URL;
  delete process.env.AUTH_API_TOKEN;
  delete process.env.AUTH_VERIFIER_CLIENT_SECRET;
});

describe("media capability contract", () => {
  it("fetches and validates the contract through the management API", async () => {
    fetchMock.mockResolvedValue(jsonResponse(contract));
    await expect(getMediaCapabilityContract()).resolves.toEqual(contract);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://media.test:8081/media/api/v1/capability-contract");
    expect(init.headers).toMatchObject({ authorization: "Bearer media-token" });
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails before any request when MEDIA_API_TOKEN is missing", async () => {
    delete process.env.MEDIA_API_TOKEN;
    await expect(getMediaCapabilityContract()).rejects.toMatchObject({
      name: "MediaContractError",
      status: 0,
      retryable: false,
      message: "MEDIA_API_TOKEN is not configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports an unsupported contract version", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...contract, version: 2 }));
    await expect(getMediaCapabilityContract()).rejects.toMatchObject({
      name: "MediaContractError",
      message: "unsupported media capability contract version 2; this app supports version 1",
    });
  });

  it("rejects malformed purposes and unsupported schema keywords", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...contract,
        purposes: [
          {
            ...contract.purposes[0],
            claimSchema: { ...assetSchema, additionalProperties: false },
          },
        ],
      }),
    );
    await expect(getMediaCapabilityContract()).rejects.toMatchObject({
      name: "MediaContractError",
      message: "invalid media capability contract response",
    });
  });

  it("marks network and 5xx failures retryable but not 4xx failures", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(getMediaCapabilityContract()).rejects.toMatchObject({ retryable: true });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503));
    await expect(getMediaCapabilityContract()).rejects.toMatchObject({ retryable: true });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));
    await expect(getMediaCapabilityContract()).rejects.toMatchObject({ retryable: false });
  });

  it("compares claim schemas structurally, ignoring object key order", () => {
    expect(
      claimSchemasEqual(
        { required: ["asset_id"], properties: { asset_id: { type: "string" } } },
        { properties: { asset_id: { type: "string" } }, required: ["asset_id"] },
      ),
    ).toBe(true);
    expect(
      claimSchemasEqual(
        { required: ["asset_id"], properties: { asset_id: { type: "string" } } },
        { required: ["asset_id"], properties: { asset_id: { type: "integer" } } },
      ),
    ).toBe(false);
  });

  it("reports media-owned drift with expected and actual values", () => {
    const expected = contract.purposes[0] as MediaCapabilityPurpose;
    const drift = mediaPurposeDrift(expected, {
      audience: "other",
      enabled: false,
      defaultTtlSeconds: 60,
      maxTtlSeconds: 120,
      claimSchema: JSON.stringify({ ...assetSchema, properties: {} }),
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
    expect(drift[0]).toEqual({ field: "audience", expected: '"media"', actual: '"other"' });
  });

  it("creates an absent purpose with the app as a session minter", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(contract))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse(authPurpose));

    const result = await registerMediaCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      additionalSessionMinters: ["partner"],
      retry: { attempts: 1 },
    });
    expect(result).toEqual({ created: [MEDIA_PURPOSE_READ_ASSET], existing: [] });

    const [putUrl, putInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(putUrl).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/media_read_asset",
    );
    expect(putInit.method).toBe("PUT");
    expect(JSON.parse(String(putInit.body))).toEqual({
      audience: "media",
      description: "Read one asset.",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: assetSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 6000,
      enabled: true,
      serviceMinters: [],
      sessionMinters: ["partner", "app"],
    });
  });

  it("unions minters into an existing compatible purpose", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(contract))
      .mockResolvedValueOnce(
        jsonResponse({
          ...authPurpose,
          sessionMinters: ["app", "reports"],
          serviceMinters: ["worker"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...authPurpose,
          sessionMinters: ["app", "reports"],
          serviceMinters: ["worker"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...authPurpose,
          sessionMinters: ["app", "reports", "partner"],
          serviceMinters: ["worker"],
        }),
      );

    const result = await registerMediaCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      additionalSessionMinters: ["partner"],
      retry: { attempts: 1 },
    });
    expect(result).toEqual({ created: [], existing: [MEDIA_PURPOSE_READ_ASSET] });

    const [putUrl, putInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(putUrl).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/media_read_asset/minters",
    );
    expect(JSON.parse(String(putInit.body))).toEqual({
      sessionMinters: ["app", "reports", "partner"],
      serviceMinters: ["worker"],
    });
  });

  it("fails closed on media-owned drift without rewriting the purpose", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(contract))
      .mockResolvedValueOnce(jsonResponse({ ...authPurpose, audience: "other" }));

    await expect(
      registerMediaCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 1 },
      }),
    ).rejects.toThrow(
      'media purpose "media_read_asset" drifts from the media contract: ' +
        'audience expected "media", got "other"',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("requires a verifier secret when the contract opts into introspection", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...contract,
        purposes: [{ ...contract.purposes[0], requireIntrospection: true }],
      }),
    );
    await expect(
      registerMediaCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 1 },
      }),
    ).rejects.toThrow("AUTH_VERIFIER_CLIENT_SECRET");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails before registration when a required purpose is absent", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(contract));
    await expect(
      registerMediaCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        requiredPurposes: [MEDIA_PURPOSE_READ_ASSET, MEDIA_PURPOSE_UPLOAD],
        retry: { attempts: 1 },
      }),
    ).rejects.toThrow("media contract is missing required purpose(s): media_upload");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails before registration when the contract audience is unexpected", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...contract, audience: "other" }));
    await expect(
      registerMediaCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        expectedAudience: "media",
        retry: { attempts: 1 },
      }),
    ).rejects.toThrow('media contract audience "other" does not match expected "media"');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("adds a service client to service minters", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(contract))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ ...authPurpose, sessionMinters: [] }));

    await registerMediaCapabilityContract({
      appClientId: "worker",
      appClientKind: "service",
      additionalServiceMinters: ["cleanup"],
      retry: { attempts: 1 },
    });
    const [, putInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(JSON.parse(String(putInit.body))).toMatchObject({
      serviceMinters: ["cleanup", "worker"],
      sessionMinters: [],
    });
  });

  it("retries transient failures and then registers", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "starting" }, 503))
      .mockResolvedValueOnce(jsonResponse(contract))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse(authPurpose));

    const sleep = vi.fn(async () => {});
    await expect(
      registerMediaCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 2, delayMs: 5, sleep },
      }),
    ).resolves.toEqual({ created: [MEDIA_PURPOSE_READ_ASSET], existing: [] });
    expect(sleep).toHaveBeenCalledWith(5);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not retry a deterministic contract failure", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          ...contract,
          purposes: [
            {
              ...contract.purposes[0],
              defaultTtlSeconds: 1,
              maxTtlSeconds: 2,
              maxMintsPerMinute: 1,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse(authPurpose));
    await expect(
      registerMediaCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 5, delayMs: 1, sleep: async () => {} },
      }),
    ).rejects.toThrow("maxTtlSeconds");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("covers every purpose in the contract, including upload", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          ...contract,
          purposes: [
            contract.purposes[0],
            {
              name: MEDIA_PURPOSE_UPLOAD,
              audience: "media",
              defaultTtlSeconds: 900,
              maxTtlSeconds: 3600,
              claimSchema: {
                required: ["max_bytes", "visibility"],
                properties: {
                  max_bytes: { type: "integer", minimum: 1 },
                  visibility: { type: "string", enum: ["public", "private"] },
                },
              },
              revocable: false,
              requireIntrospection: false,
              maxMintsPerMinute: 600,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse(authPurpose))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ ...authPurpose, name: MEDIA_PURPOSE_UPLOAD }));

    const result = await registerMediaCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      retry: { attempts: 1 },
    });
    expect(result.created).toEqual([MEDIA_PURPOSE_READ_ASSET, MEDIA_PURPOSE_UPLOAD]);
  });
});
