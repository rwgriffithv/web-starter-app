import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, DEFAULT_API_TIMEOUT_MS, apiGet, apiRequest } from "@/api/client";
import { fetchMe, logoutRequest, readSessionProbe } from "@/features/auth/api";
import {
  fetchMessagesLayout,
  fetchInboxList,
  fetchMessageGroups,
  fetchOutboxList,
} from "@/features/messages/api";
import { fetchAdminSpeech } from "@/features/speech/api";
import { fetchSiteConfig, fetchSiteSpeech } from "@/features/site/api";

interface RouteFixture {
  method: string;
  path: string;
  response: string;
  envelope?: boolean;
  status?: number;
  admin?: boolean;
  authenticated?: boolean;
}

interface RouteContractFixture {
  version: number;
  envelopes: Record<string, unknown>;
  responses: Record<string, unknown>;
  routes: RouteFixture[];
}

const fixture = JSON.parse(
  readFileSync(
    join(process.cwd(), "server", "internal", "http", "testdata", "route-contracts.json"),
    "utf8",
  ),
) as RouteContractFixture;

function route(method: string, path: string): RouteFixture {
  const found = fixture.routes.find((entry) => entry.method === method && entry.path === path);
  if (!found) {
    throw new Error(`missing route fixture ${method} ${path}`);
  }
  return found;
}

function envelope(routeFixture: RouteFixture): unknown {
  if (routeFixture.envelope) {
    return { success: true, data: fixture.responses[routeFixture.response] };
  }
  return fixture.responses[routeFixture.response];
}

function mockFetch(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("shared route contract fixtures", () => {
  it("declares versioned success and error envelopes", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.envelopes.success).toMatchObject({ success: true, data: {} });
    expect(fixture.envelopes.error).toMatchObject({ success: false });
    expect(typeof (fixture.envelopes.error as { error?: unknown }).error).toBe("string");
    for (const entry of fixture.routes) {
      expect(fixture.responses[entry.response]).toBeDefined();
      expect(entry.path.startsWith("/api/")).toBe(true);
    }
  });

  it("sends the documented request boundary options", async () => {
    const fetchMock = mockFetch(fixture.responses.health);
    await apiRequest("/api/health");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/health");
    expect(init.credentials).toBe("same-origin");
    expect(init.cache).toBe("no-store");
    expect(init.method).toBe("GET");
  });

  it("reads the preserved signed-out session probe", async () => {
    const fetchMock = mockFetch(envelope(route("GET", "/api/auth/session")));
    await expect(readSessionProbe()).resolves.toEqual({
      authenticated: false,
      username: null,
      isAdmin: false,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/session");
  });

  it("unwraps the signed-out viewer identity envelope", async () => {
    mockFetch(envelope(route("GET", "/api/auth/me")));
    await expect(fetchMe()).resolves.toBeNull();
  });

  it("accepts the logout envelope with an empty object response", async () => {
    const fetchMock = mockFetch(envelope(route("POST", "/api/auth/logout")));
    await expect(logoutRequest()).resolves.toBeUndefined();
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/auth/logout");
    expect(init.method).toBe("POST");
    expect(init.cache).toBe("no-store");
  });

  it("parses the site config envelope", async () => {
    mockFetch(envelope(route("GET", "/api/site/config")));
    await expect(fetchSiteConfig()).resolves.toEqual({
      siteName: "ContractApp",
      description:
        "A production-ready starter with media, speech, messages, and agentic development.",
      speech: { configured: false, managementConfigured: false },
    });
  });

  it("maps a preserved spoke route error response to ApiError", async () => {
    mockFetch(envelope(route("GET", "/api/site/speech")), 401);
    await expect(fetchSiteSpeech()).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      code: "unauthorized",
    });
  });

  it("parses the unconfigured admin speech envelope", async () => {
    mockFetch(envelope(route("GET", "/api/admin/speech")));
    await expect(fetchAdminSpeech()).resolves.toEqual({
      managementConfigured: false,
      active: { raw: null, id: null },
      activeAvailable: true,
      settings: null,
      profiles: null,
    });
  });

  it("consumes the unconfigured messages read fixtures", async () => {
    mockFetch(envelope(route("GET", "/api/messages/layout")));
    await expect(fetchMessagesLayout()).resolves.toEqual({
      configured: false,
      moderationStatus: null,
    });

    mockFetch(envelope(route("GET", "/api/messages/inbox")));
    await expect(fetchInboxList()).resolves.toEqual({
      configured: false,
      items: [],
      labels: {},
    });

    mockFetch(envelope(route("GET", "/api/messages/outbox")));
    await expect(fetchOutboxList()).resolves.toEqual({
      configured: false,
      items: [],
    });

    mockFetch(envelope(route("GET", "/api/messages/groups")));
    await expect(fetchMessageGroups()).resolves.toEqual({
      configured: false,
      groups: [],
      labels: {},
      catalog: { groups: [], threads: [] },
    });
  });

  it("surfaces an error envelope through the API boundary", async () => {
    mockFetch({ success: false, error: "invalid_request" });
    await expect(apiGet("/api/example")).rejects.toSatisfy((error: unknown) => {
      return error instanceof ApiError && error.status === 200 && error.code === "invalid_request";
    });
  });

  it("rejects malformed success envelopes at the shared boundary", async () => {
    mockFetch({ success: true });
    await expect(apiGet("/api/example")).rejects.toMatchObject({
      name: "ApiError",
      status: 200,
      code: "invalid_response",
    });
    mockFetch(["not", "an", "object"]);
    await expect(apiGet("/api/example")).rejects.toMatchObject({
      name: "ApiError",
      status: 200,
      code: "invalid_response",
    });
  });

  it("times out hung requests with a bounded default budget", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const outcome = apiRequest("/api/hung").then(
      (value) => ({ status: "resolved" as const, value }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    await vi.advanceTimersByTimeAsync(DEFAULT_API_TIMEOUT_MS);
    const result = await outcome;
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") throw new Error("expected a timeout rejection");
    expect(result.error).toMatchObject({
      name: "ApiError",
      status: 0,
      code: "timeout",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("propagates caller cancellation", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const request = apiRequest("/api/abort", { signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });
});
