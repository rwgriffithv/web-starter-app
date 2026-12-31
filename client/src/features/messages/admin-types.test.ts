import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  ADMIN_CREDENTIALS_MESSAGE,
  AdminPayloadError,
  INVALID_EMAIL_STATE_MESSAGE,
  INVALID_STATE_MESSAGE,
  MESSAGE_STATS_COUNTER_KEYS,
  MESSAGE_UNAVAILABLE_MESSAGE,
  PERMISSION_DENIED_MESSAGE,
  TARGET_NOT_FOUND_MESSAGE,
  adminErrorMessage,
  parseAdminEmailJob,
  parseAdminEmailJobsList,
  parseBroadcastActionOutcome,
  parseGcResult,
  parseGcRun,
  parseGcStatus,
  parseMessageStats,
  parseModerationDirectoryIdentity,
  type AdminEmailJob,
  type GcResult,
  type GcRun,
} from "./admin-types";

function gcResult(overrides: Partial<GcResult> = {}): GcResult {
  return {
    deliveriesPurged: 0,
    messagesPurged: 0,
    emailJobsPurged: 0,
    audiencesPurged: 0,
    tombstonesCreated: 0,
    tombstonesPurged: 0,
    verificationHashesCleared: 0,
    moderationWarningsPurged: 0,
    moderationEventsPurged: 0,
    ...overrides,
  };
}

function gcRun(overrides: Partial<GcRun> = {}): GcRun {
  return {
    runId: "run-1",
    trigger: "manual",
    state: "running",
    startedAt: 100,
    updatedAt: 100,
    finishedAt: null,
    errorCode: null,
    result: gcResult(),
    ...overrides,
  };
}

function statsPayload(): {
  uptimeSeconds: number;
  counters: Record<string, unknown>;
  storage: Record<string, number>;
  emailJobs: Record<string, number>;
} {
  return {
    uptimeSeconds: 123,
    counters: {
      requests: 1,
      rateLimited: 2,
      httpServerErrors: 3,
      emailSent: 4,
      emailRetried: 5,
      emailFailed: 6,
      emailSkipped: 7,
      emailReclaimed: 8,
      fanoutBatches: 9,
      fanoutCompleted: 10,
      fanoutFailed: 11,
      gcStarted: 12,
      gcCompleted: 13,
      gcFailed: 14,
      gcInterrupted: 15,
    },
    storage: {
      messages: 1,
      deliveries: 2,
      unread: 3,
      read: 4,
      archived: 5,
      softDeleted: 6,
      addresses: 7,
      tombstones: 8,
      preferences: 9,
    },
    emailJobs: { pending: 1, sending: 2, sent: 3, failed: 4, skipped: 5 },
  };
}

function emailJob(overrides: Partial<AdminEmailJob> = {}): Record<string, unknown> {
  return {
    id: "job-1",
    purpose: "notification",
    state: "failed",
    attempts: 3,
    nextAttemptAt: 1_700_000_100,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_050,
    skipReason: null,
    lastError: "smtp_unavailable",
    sentAt: null,
    ...overrides,
  };
}

describe("message stats parsing", () => {
  it("parses the exact 15-counter stats shape", () => {
    const parsed = parseMessageStats(statsPayload());
    expect(Object.keys(parsed.counters)).toEqual([...MESSAGE_STATS_COUNTER_KEYS]);
    expect(parsed.counters).toEqual({
      requests: 1,
      rateLimited: 2,
      httpServerErrors: 3,
      emailSent: 4,
      emailRetried: 5,
      emailFailed: 6,
      emailSkipped: 7,
      emailReclaimed: 8,
      fanoutBatches: 9,
      fanoutCompleted: 10,
      fanoutFailed: 11,
      gcStarted: 12,
      gcCompleted: 13,
      gcFailed: 14,
      gcInterrupted: 15,
    });
  });

  it("rejects missing, non-integer, negative, and unknown counters", () => {
    for (const key of MESSAGE_STATS_COUNTER_KEYS) {
      const payload = statsPayload();
      delete payload.counters[key];
      expect(() => parseMessageStats(payload)).toThrow(AdminPayloadError);
    }
    for (const value of [-1, 1.5, "1", null]) {
      const payload = statsPayload();
      payload.counters.gcStarted = value;
      expect(() => parseMessageStats(payload)).toThrow(AdminPayloadError);
    }
    const unknown = statsPayload();
    unknown.counters.legacyCounter = 1;
    expect(() => parseMessageStats(unknown)).toThrow(AdminPayloadError);
  });
});

describe("message GC strict parsing", () => {
  it("parses valid running, completed, failed, and interrupted runs", () => {
    const runs = [
      gcRun(),
      gcRun({ state: "completed", finishedAt: 110, updatedAt: 110 }),
      gcRun({ state: "failed", finishedAt: 110, updatedAt: 110, errorCode: "gc_error" }),
      gcRun({ state: "interrupted", finishedAt: 110, updatedAt: 110, errorCode: "interrupted" }),
      gcRun({ trigger: "periodic", result: gcResult({ messagesPurged: 4 }) }),
    ];
    for (const run of runs) {
      expect(parseGcRun(run)).toEqual(run);
      expect(parseGcStatus({ run })).toEqual({ run });
    }
    expect(parseGcStatus({ run: null })).toEqual({ run: null });
  });

  it("rejects missing, wrong, negative, and unknown run fields", () => {
    const valid = gcRun();
    for (const key of Object.keys(valid)) {
      const missing: Record<string, unknown> = { ...valid };
      delete missing[key];
      expect(() => parseGcRun(missing)).toThrow(AdminPayloadError);
    }
    const extra = { ...valid, hasMore: true };
    expect(() => parseGcRun(extra)).toThrow(AdminPayloadError);
    for (const bad of [
      { ...valid, runId: "" },
      { ...valid, runId: 5 },
      { ...valid, trigger: "scheduled" },
      { ...valid, state: "paused" },
      { ...valid, startedAt: -1 },
      { ...valid, startedAt: 1.5 },
      { ...valid, updatedAt: 99 },
      { ...valid, updatedAt: 100.5 },
      { ...valid, result: { ...valid.result, messagesPurged: -1 } },
      { ...valid, result: { ...valid.result, messagesPurged: "1" } },
    ]) {
      expect(() => parseGcRun(bad)).toThrow(AdminPayloadError);
    }
  });

  it("rejects missing, negative, and unknown GC result counters", () => {
    const valid = gcResult();
    for (const key of Object.keys(valid)) {
      const missing: Record<string, unknown> = { ...valid };
      delete missing[key];
      expect(() => parseGcResult(missing)).toThrow(AdminPayloadError);
    }
    expect(() => parseGcResult({ ...valid, extra: 0 })).toThrow(AdminPayloadError);
    expect(() => parseGcResult({ ...valid, deliveriesPurged: -1 })).toThrow(AdminPayloadError);
  });

  it("rejects invalid state, error code, timestamp, and finishedAt combinations", () => {
    for (const bad of [
      { ...gcRun(), finishedAt: 120 },
      { ...gcRun(), errorCode: "gc_error" },
      { ...gcRun(), state: "completed", finishedAt: null },
      { ...gcRun(), state: "completed", finishedAt: 110, errorCode: "gc_error" },
      { ...gcRun(), state: "failed", finishedAt: 110, errorCode: null },
      { ...gcRun(), state: "failed", finishedAt: 110, errorCode: "interrupted" },
      { ...gcRun(), state: "interrupted", finishedAt: 110, errorCode: "gc_error" },
      { ...gcRun(), state: "completed", finishedAt: 90 },
      { ...gcRun(), state: "completed", finishedAt: 110.2 },
    ]) {
      expect(() => parseGcRun(bad)).toThrow(AdminPayloadError);
    }
  });

  it("requires the status envelope and removes the legacy bare result shape", () => {
    expect(() => parseGcStatus(gcRun())).toThrow(AdminPayloadError);
    expect(() => parseGcStatus({ result: gcResult() })).toThrow(AdminPayloadError);
    expect(() => parseGcStatus({ run: gcRun(), extra: 1 })).toThrow(AdminPayloadError);
    expect(() => parseGcStatus({})).toThrow(AdminPayloadError);
    expect(() => parseGcStatus({ run: { ...gcRun(), state: "bogus" } })).toThrow(AdminPayloadError);
  });
});

describe("admin email job strict parsing", () => {
  it("parses jobs with required nullable fields and list pagination", () => {
    const job = emailJob();
    expect(parseAdminEmailJob(job)).toEqual(job);
    expect(parseAdminEmailJobsList({ jobs: [job], nextCursor: "cursor-2" })).toEqual({
      jobs: [job],
      nextCursor: "cursor-2",
    });
    expect(parseAdminEmailJobsList({ jobs: [], nextCursor: null })).toEqual({
      jobs: [],
      nextCursor: null,
    });
  });

  it("rejects missing, unknown, wrong, and negative email job fields", () => {
    const valid = emailJob();
    for (const key of Object.keys(valid)) {
      const missing: Record<string, unknown> = { ...valid };
      delete missing[key];
      expect(() => parseAdminEmailJob(missing)).toThrow(AdminPayloadError);
    }
    for (const bad of [
      { ...valid, extra: "authSub" },
      { ...valid, id: "" },
      { ...valid, state: "all" },
      { ...valid, attempts: -1 },
      { ...valid, attempts: 1.2 },
      { ...valid, nextAttemptAt: undefined },
      { ...valid, nextAttemptAt: "123" },
      { ...valid, createdAt: -1 },
      { ...valid, updatedAt: null },
      { ...valid, skipReason: 1 },
      { ...valid, lastError: undefined },
      { ...valid, sentAt: -1 },
    ]) {
      expect(() => parseAdminEmailJob(bad)).toThrow(AdminPayloadError);
    }
  });

  it("requires the list envelope and rejects unknown list fields", () => {
    expect(() => parseAdminEmailJobsList({ jobs: [] })).toThrow(AdminPayloadError);
    expect(() => parseAdminEmailJobsList({ jobs: [], nextCursor: 1 })).toThrow(AdminPayloadError);
    expect(() => parseAdminEmailJobsList({ jobs: "none", nextCursor: null })).toThrow(
      AdminPayloadError,
    );
    expect(() => parseAdminEmailJobsList({ jobs: [], nextCursor: null, total: 0 })).toThrow(
      AdminPayloadError,
    );
  });
});

describe("admin error mapping", () => {
  it("maps forbidden 403 distinctly from 401 credentials", () => {
    expect(adminErrorMessage(new ApiError(403, "forbidden"), "admin")).toBe(
      PERMISSION_DENIED_MESSAGE,
    );
    expect(adminErrorMessage(new ApiError(403, "request_failed_403"), "gc")).toBe(
      PERMISSION_DENIED_MESSAGE,
    );
    expect(adminErrorMessage(new ApiError(401, "unauthorized"), "admin")).toBe(
      ADMIN_CREDENTIALS_MESSAGE,
    );
    expect(PERMISSION_DENIED_MESSAGE).not.toBe(ADMIN_CREDENTIALS_MESSAGE);
  });

  it("maps email job, unavailable, rate-limit, and not-found failures safely", () => {
    expect(adminErrorMessage(new ApiError(409, "invalid_email_state"), "admin")).toBe(
      INVALID_EMAIL_STATE_MESSAGE,
    );
    expect(adminErrorMessage(new ApiError(400, "invalid_state"), "admin")).toBe(
      INVALID_STATE_MESSAGE,
    );
    expect(adminErrorMessage(new ApiError(429, "rate_limited"), "admin")).toContain("Too many");
    expect(adminErrorMessage(new ApiError(404, "not_found"), "admin")).toBe(
      TARGET_NOT_FOUND_MESSAGE,
    );
    expect(adminErrorMessage(new ApiError(503, "unavailable"), "admin")).toBe(
      MESSAGE_UNAVAILABLE_MESSAGE,
    );
  });
});

describe("strict broadcast and moderation identity parsing", () => {
  it("requires server-returned broadcast id and status on success", () => {
    expect(() =>
      parseBroadcastActionOutcome({ success: true, continue: false, status: "sent" }),
    ).toThrow(AdminPayloadError);
    expect(() =>
      parseBroadcastActionOutcome({
        success: true,
        continue: false,
        broadcastId: "00000000-0000-1000-8000-000000000001",
      }),
    ).toThrow(AdminPayloadError);
    expect(
      parseBroadcastActionOutcome({
        success: true,
        continue: false,
        broadcastId: "00000000-0000-1000-8000-000000000001",
        status: "sent",
      }),
    ).toMatchObject({
      success: true,
      broadcastId: "00000000-0000-1000-8000-000000000001",
      status: "sent",
    });
  });

  it("requires resolved identities to carry a username and rejects them otherwise", () => {
    expect(
      parseModerationDirectoryIdentity({
        sub: "sub-1",
        state: "resolved",
        username: "user",
        name: "User",
      }),
    ).toEqual({ sub: "sub-1", state: "resolved", username: "user", name: "User" });
    expect(() => parseModerationDirectoryIdentity({ sub: "sub-1", state: "resolved" })).toThrow(
      AdminPayloadError,
    );
    expect(() =>
      parseModerationDirectoryIdentity({ sub: "sub-1", state: "missing", username: "user" }),
    ).toThrow(AdminPayloadError);
    expect(parseModerationDirectoryIdentity({ sub: "sub-1", state: "unavailable" })).toEqual({
      sub: "sub-1",
      state: "unavailable",
    });
  });
});
