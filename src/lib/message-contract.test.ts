import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MESSAGE_PURPOSE_BOX,
  MESSAGE_PURPOSE_GROUP_MANAGE,
  MESSAGE_PURPOSE_MODERATION,
  MESSAGE_PURPOSE_NOTIFICATIONS,
  MESSAGE_PURPOSE_SEND,
  getMessageCapabilityContract,
  messageClaimSchemasEqual,
  messagePurposeDrift,
  registerMessageCapabilityContract,
  type MessageCapabilityContract,
  type MessageCapabilityPurpose,
} from "./message-contract";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const readSchema = {
  required: ["box"],
  properties: {
    box: { type: "string", enum: ["inbox", "outbox", "both", "none"] },
    group_scope: { type: "string", enum: ["member", "all"] },
  },
};

const sendSchema = {
  required: ["max_recipients"],
  properties: { max_recipients: { type: "integer", minimum: 1, maximum: 1_000_000 } },
};

const notificationsSchema = {
  required: ["action"],
  properties: { action: { type: "string", enum: ["manage"] } },
};

const groupManageSchema = {
  required: ["scope", "max_members"],
  properties: {
    scope: { type: "string", enum: ["owned"] },
    max_members: { type: "integer", minimum: 1, maximum: 1_000_000 },
  },
};

const moderationSchema = {
  required: ["action"],
  properties: { action: { type: "string", enum: ["status", "acknowledge"] } },
};

const moderationPurpose = {
  name: MESSAGE_PURPOSE_MODERATION,
  description: "Read the subject's own moderation status and acknowledge the subject's own warnings.",
  audience: "message",
  defaultTtlSeconds: 600,
  maxTtlSeconds: 3600,
  claimSchema: moderationSchema,
  revocable: false,
  requireIntrospection: false,
  maxMintsPerMinute: 600,
};

const contract: MessageCapabilityContract = {
  version: 3,
  audience: "message",
  purposes: [
    {
      name: MESSAGE_PURPOSE_BOX,
      description: "Read and manage the subject's inbox and outbox.",
      audience: "message",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: readSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 6000,
    },
    {
      name: MESSAGE_PURPOSE_SEND,
      description: "Send messages as the subject.",
      audience: "message",
      defaultTtlSeconds: 900,
      maxTtlSeconds: 3600,
      claimSchema: sendSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 600,
    },
    {
      name: MESSAGE_PURPOSE_NOTIFICATIONS,
      description: "Manage the subject's notification address and preferences.",
      audience: "message",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: notificationsSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 600,
    },
    {
      name: MESSAGE_PURPOSE_GROUP_MANAGE,
      description: "Manage durable groups and memberships.",
      audience: "message",
      defaultTtlSeconds: 900,
      maxTtlSeconds: 3600,
      claimSchema: groupManageSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 600,
    },
    moderationPurpose,
  ],
};

const readPurpose = contract.purposes[0] as MessageCapabilityPurpose;

function singlePurposeContract(): MessageCapabilityContract {
  return { ...contract, purposes: [readPurpose] };
}

function authPurposeFor(purpose: MessageCapabilityPurpose) {
  return {
    name: purpose.name,
    audience: purpose.audience,
    description: purpose.description ?? "",
    defaultTtlSeconds: purpose.defaultTtlSeconds,
    maxTtlSeconds: purpose.maxTtlSeconds,
    claimSchema: JSON.stringify(purpose.claimSchema),
    revocable: purpose.revocable,
    requireIntrospection: purpose.requireIntrospection,
    maxMintsPerMinute: purpose.maxMintsPerMinute,
    enabled: true,
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
    serviceMinters: [],
    sessionMinters: ["app"],
  };
}

const readAuthPurpose = authPurposeFor(readPurpose);

beforeEach(() => {
  fetchMock.mockReset();
  process.env.MESSAGE_SERVICE_URL = "http://message.test:8084";
  process.env.MESSAGE_API_TOKEN = "message-token";
  process.env.AUTH_SERVICE_URL = "http://auth.test:8082";
  process.env.AUTH_API_TOKEN = "service-token";
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MESSAGE_SERVICE_URL;
  delete process.env.MESSAGE_API_TOKEN;
  delete process.env.AUTH_SERVICE_URL;
  delete process.env.AUTH_API_TOKEN;
});

describe("message capability contract", () => {
  it("fetches and validates the contract through the management API", async () => {
    fetchMock.mockResolvedValue(jsonResponse(contract));
    await expect(getMessageCapabilityContract()).resolves.toEqual(contract);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://message.test:8084/message/api/v1/capability-contract");
    expect(init.headers).toMatchObject({ authorization: "Bearer message-token" });
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails before any request when MESSAGE_API_TOKEN is missing", async () => {
    delete process.env.MESSAGE_API_TOKEN;
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({
      name: "MessageContractError",
      status: 0,
      retryable: false,
      message: "MESSAGE_API_TOKEN is not configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails before any request when MESSAGE_SERVICE_URL is missing", async () => {
    delete process.env.MESSAGE_SERVICE_URL;
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({
      name: "MessageContractError",
      status: 0,
      retryable: false,
      message: "MESSAGE_SERVICE_URL is not configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports an unsupported contract version", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...contract, version: 4 }));
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({
      name: "MessageContractError",
      message: "unsupported message capability contract version 4; this app supports version 3",
    });
  });

  it("rejects a contract for another audience", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...contract, audience: "media" }));
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({
      name: "MessageContractError",
      message: 'message capability contract audience "media" is not "message"',
    });
  });

  it("rejects malformed purposes and unsupported schema keywords", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...contract,
        purposes: [
          {
            ...readPurpose,
            claimSchema: { ...readSchema, additionalProperties: false },
          },
        ],
      }),
    );
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({
      name: "MessageContractError",
      message: "invalid message capability contract response",
    });
  });

  it("marks network and 5xx failures retryable but not 4xx failures", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({ retryable: true });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503));
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({ retryable: true });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));
    await expect(getMessageCapabilityContract()).rejects.toMatchObject({ retryable: false });
  });

  it("compares claim schemas structurally, ignoring object key order", () => {
    expect(
      messageClaimSchemasEqual(
        { required: ["box"], properties: { box: { type: "string", enum: ["inbox", "both"] } } },
        { properties: { box: { enum: ["inbox", "both"], type: "string" } }, required: ["box"] },
      ),
    ).toBe(true);
    expect(
      messageClaimSchemasEqual(
        { required: ["box"], properties: { box: { type: "string" } } },
        { required: ["box"], properties: { box: { type: "integer" } } },
      ),
    ).toBe(false);
  });

  it("reports message-owned drift with expected and actual values", () => {
    const drift = messagePurposeDrift(readPurpose, {
      audience: "other",
      enabled: false,
      defaultTtlSeconds: 60,
      maxTtlSeconds: 120,
      claimSchema: JSON.stringify({ ...readSchema, properties: {} }),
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
    expect(drift[0]).toEqual({ field: "audience", expected: '"message"', actual: '"other"' });
  });

  it("creates every absent purpose with the app as a session minter", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(contract));
    for (const purpose of contract.purposes) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404));
      fetchMock.mockResolvedValueOnce(jsonResponse(authPurposeFor(purpose)));
    }

    const result = await registerMessageCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      requiredPurposes: [
        MESSAGE_PURPOSE_BOX,
        MESSAGE_PURPOSE_SEND,
        MESSAGE_PURPOSE_NOTIFICATIONS,
        MESSAGE_PURPOSE_GROUP_MANAGE,
        MESSAGE_PURPOSE_MODERATION,
      ],
      retry: { attempts: 1 },
    });
    expect(result).toEqual({
      skipped: false,
      created: [
        MESSAGE_PURPOSE_BOX,
        MESSAGE_PURPOSE_SEND,
        MESSAGE_PURPOSE_NOTIFICATIONS,
        MESSAGE_PURPOSE_GROUP_MANAGE,
        MESSAGE_PURPOSE_MODERATION,
      ],
      existing: [],
    });

    const [contractUrl, contractInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(contractUrl).toBe(
      "http://message.test:8084/message/api/v1/capability-contract",
    );
    expect(contractInit.headers).toMatchObject({ authorization: "Bearer message-token" });

    const putCalls = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit).method === "PUT",
    ) as [string, RequestInit][];
    expect(putCalls).toHaveLength(5);
    expect(putCalls.map(([url]) => url)).toEqual(
      contract.purposes.map(
        (purpose) =>
          `http://auth.test:8082/auth/api/v1/admin/capability-purposes/${purpose.name}`,
      ),
    );
    expect(putCalls.map(([, init]) => JSON.parse(String(init.body)))).toEqual(
      contract.purposes.map((purpose) => ({
        audience: "message",
        description: purpose.description,
        defaultTtlSeconds: purpose.defaultTtlSeconds,
        maxTtlSeconds: purpose.maxTtlSeconds,
        claimSchema: purpose.claimSchema,
        revocable: false,
        requireIntrospection: false,
        maxMintsPerMinute: purpose.maxMintsPerMinute,
        enabled: true,
        serviceMinters: [],
        sessionMinters: ["app"],
      })),
    );
  });

  it("unions the app into an existing compatible purpose's session minters", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(
        jsonResponse({
          ...readAuthPurpose,
          sessionMinters: ["reports"],
          serviceMinters: ["worker"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...readAuthPurpose,
          sessionMinters: ["reports"],
          serviceMinters: ["worker"],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ...readAuthPurpose,
          sessionMinters: ["reports", "app"],
          serviceMinters: ["worker"],
        }),
      );

    const result = await registerMessageCapabilityContract({
      appClientId: "app",
      appClientKind: "first_party",
      retry: { attempts: 1 },
    });
    expect(result).toEqual({
      skipped: false,
      created: [],
      existing: [MESSAGE_PURPOSE_BOX],
    });

    const [putUrl, putInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(putUrl).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/message_box/minters",
    );
    expect(JSON.parse(String(putInit.body))).toEqual({
      sessionMinters: ["reports", "app"],
      serviceMinters: ["worker"],
    });
  });

  it("fails closed on message-owned drift without rewriting the purpose", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse({ ...readAuthPurpose, audience: "other" }));

    await expect(
      registerMessageCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 1 },
      }),
    ).rejects.toThrow(
      'message purpose "message_box" drifts from the message contract: ' +
        'audience expected "message", got "other"',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails before registration when a required purpose is absent", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(singlePurposeContract()));
    await expect(
      registerMessageCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        requiredPurposes: [
          MESSAGE_PURPOSE_BOX,
          MESSAGE_PURPOSE_SEND,
          MESSAGE_PURPOSE_NOTIFICATIONS,
          MESSAGE_PURPOSE_GROUP_MANAGE,
          MESSAGE_PURPOSE_MODERATION,
        ],
        retry: { attempts: 1 },
      }),
    ).rejects.toThrow(
      "message contract is missing required purpose(s): message_send, message_notifications, message_group_manage, message_moderation",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("adds a service client to service minters", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(
        jsonResponse({ ...readAuthPurpose, serviceMinters: ["worker"], sessionMinters: [] }),
      );

    await registerMessageCapabilityContract({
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

  it("skips cleanly when MESSAGE_SERVICE_URL is unset", async () => {
    delete process.env.MESSAGE_SERVICE_URL;
    await expect(
      registerMessageCapabilityContract({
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

  it("retries transient failures and then registers", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "starting" }, 503))
      .mockResolvedValueOnce(jsonResponse(singlePurposeContract()))
      .mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404))
      .mockResolvedValueOnce(jsonResponse(readAuthPurpose));

    const sleep = vi.fn(async () => {});
    await expect(
      registerMessageCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 2, delayMs: 5, sleep },
      }),
    ).resolves.toMatchObject({ created: [MESSAGE_PURPOSE_BOX] });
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
              ...readPurpose,
              defaultTtlSeconds: 1,
              maxTtlSeconds: 2,
              maxMintsPerMinute: 1,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse(readAuthPurpose));
    await expect(
      registerMessageCapabilityContract({
        appClientId: "app",
        appClientKind: "first_party",
        retry: { attempts: 5, delayMs: 1, sleep: async () => {} },
      }),
    ).rejects.toThrow("maxTtlSeconds");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
