import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AdminPayloadError,
  INVALID_EMAIL_STATE_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  MUTATION_TIMEOUT_MESSAGE,
  PERMISSION_DENIED_MESSAGE,
  type GcRun,
} from "./admin-types";
import {
  fetchAdminEmailJobs,
  fetchAdminMessageGcStatus,
  retryAdminEmailJob,
  runAdminMessageGc,
} from "./admin-api";

function gcRun(overrides: Partial<GcRun> = {}): GcRun {
  return {
    runId: "run-1",
    trigger: "manual",
    state: "running",
    startedAt: 100,
    updatedAt: 100,
    finishedAt: null,
    errorCode: null,
    result: {
      deliveriesPurged: 0,
      messagesPurged: 0,
      emailJobsPurged: 0,
      audiencesPurged: 0,
      tombstonesCreated: 0,
      tombstonesPurged: 0,
      verificationHashesCleared: 0,
      moderationWarningsPurged: 0,
      moderationEventsPurged: 0,
    },
    ...overrides,
  };
}

function mockFetch(payload: unknown, status = 200): ReturnType<typeof vi.fn<typeof fetch>> {
  const mock = vi.fn<typeof fetch>(async () => {
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function mockEnvelope(data: unknown, status = 200): ReturnType<typeof vi.fn<typeof fetch>> {
  return mockFetch({ success: true, data }, status);
}

function requestCall(mock: ReturnType<typeof vi.fn<typeof fetch>>): [string, RequestInit] {
  const call = mock.mock.calls[0];
  if (call === undefined) throw new Error("fetch was not called");
  return call as unknown as [string, RequestInit];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("admin GC API", () => {
  it("triggers POST GC and strictly parses the run envelope", async () => {
    const run = gcRun({ state: "completed", finishedAt: 110, updatedAt: 110 });
    const fetchMock = mockEnvelope({ run });

    const outcome = await runAdminMessageGc();

    expect(outcome).toEqual({ success: true, run });
    const [path, init] = requestCall(fetchMock);
    expect(path).toBe("/api/admin/messages/gc");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
  });

  it("rejects the legacy bare result payload without falling back", async () => {
    mockEnvelope({
      result: gcRun().result,
    });
    await expect(runAdminMessageGc()).resolves.toMatchObject({
      success: false,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
  });

  it("flags timeout and unavailable POST failures for a status probe", async () => {
    mockFetch({ success: false, error: "timeout" }, 504);
    await expect(runAdminMessageGc()).resolves.toEqual({
      success: false,
      error: MUTATION_TIMEOUT_MESSAGE,
      probeStatus: true,
    });

    mockFetch({ success: false, error: "unavailable" }, 503);
    await expect(runAdminMessageGc()).resolves.toEqual({
      success: false,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
      probeStatus: true,
    });
  });

  it("does not probe non-transient failures and maps 403 to permission denied", async () => {
    mockFetch({ success: false, error: "forbidden" }, 403);
    const outcome = await runAdminMessageGc();
    expect(outcome).toEqual({
      success: false,
      error: PERMISSION_DENIED_MESSAGE,
      probeStatus: false,
    });
  });

  it("GETs nullable GC status strictly", async () => {
    const run = gcRun();
    const fetchMock = mockEnvelope({ run });
    await expect(fetchAdminMessageGcStatus()).resolves.toEqual(run);
    const [path, init] = requestCall(fetchMock);
    expect(path).toBe("/api/admin/messages/gc");
    expect(init.method).toBe("GET");

    mockEnvelope({ run: null });
    await expect(fetchAdminMessageGcStatus()).resolves.toBeNull();

    mockEnvelope({ run: { ...run, state: "failed", finishedAt: 110, errorCode: null } });
    await expect(fetchAdminMessageGcStatus()).rejects.toBeInstanceOf(AdminPayloadError);
  });
});

describe("admin email jobs API", () => {
  it("fetches the strict list envelope with state, limit, and cursor query", async () => {
    const job = {
      id: "job-1",
      purpose: "notification",
      state: "failed",
      attempts: 2,
      nextAttemptAt: null,
      createdAt: 100,
      updatedAt: 200,
      skipReason: null,
      lastError: "smtp_unavailable",
      sentAt: null,
    };
    const fetchMock = mockEnvelope({ jobs: [job], nextCursor: "next-1" });

    const result = await fetchAdminEmailJobs({ state: "failed", limit: 10, cursor: "abc" });

    expect(result).toEqual({ jobs: [job], nextCursor: "next-1" });
    const [path, init] = requestCall(fetchMock);
    expect(path).toBe("/api/admin/messages/email-jobs?state=failed&limit=10&cursor=abc");
    expect(init.method).toBe("GET");

    mockEnvelope({ jobs: [], nextCursor: null });
    await expect(fetchAdminEmailJobs()).resolves.toEqual({ jobs: [], nextCursor: null });
  });

  it("rejects email job rows that leak unknown fields", async () => {
    mockEnvelope({
      jobs: [
        {
          id: "job-1",
          purpose: "notification",
          state: "failed",
          attempts: 1,
          nextAttemptAt: null,
          createdAt: 1,
          updatedAt: 2,
          skipReason: null,
          lastError: null,
          sentAt: null,
          authSub: "user-1",
        },
      ],
      nextCursor: null,
    });
    await expect(fetchAdminEmailJobs()).rejects.toBeInstanceOf(AdminPayloadError);
  });

  it("retries a job with an empty success payload and maps failures", async () => {
    const fetchMock = mockEnvelope({});
    await expect(retryAdminEmailJob("job/1")).resolves.toEqual({ success: true });
    const [path, init] = requestCall(fetchMock);
    expect(path).toBe("/api/admin/messages/email-jobs/job%2F1/retry");
    expect(init.method).toBe("POST");

    mockEnvelope({ job: { id: "job-1" } });
    await expect(retryAdminEmailJob("job-1")).resolves.toEqual({
      success: false,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });

    mockFetch({ success: false, error: "invalid_email_state" }, 409);
    await expect(retryAdminEmailJob("job-1")).resolves.toEqual({
      success: false,
      error: INVALID_EMAIL_STATE_MESSAGE,
    });
  });
});
