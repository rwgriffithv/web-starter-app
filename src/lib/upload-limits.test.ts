import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { checkUploadCapabilityLimit as CheckUploadCapabilityLimit } from "./upload-limits";

let checkUploadCapabilityLimit: typeof CheckUploadCapabilityLimit;

beforeEach(async () => {
  vi.resetModules();
  ({ checkUploadCapabilityLimit } = await import("./upload-limits"));
  process.env.MEDIA_UPLOAD_CAPABILITIES_PER_USER = "2";
  process.env.MEDIA_UPLOAD_WINDOW_MS = "60000";
});

afterEach(() => {
  delete process.env.MEDIA_UPLOAD_CAPABILITIES_PER_USER;
  delete process.env.MEDIA_UPLOAD_WINDOW_MS;
});

describe("checkUploadCapabilityLimit", () => {
  it("limits per user and isolates users", () => {
    const now = 1_000_000;
    expect(checkUploadCapabilityLimit("sub-1", now).allowed).toBe(true);
    expect(checkUploadCapabilityLimit("sub-1", now).allowed).toBe(true);
    const blocked = checkUploadCapabilityLimit("sub-1", now);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(checkUploadCapabilityLimit("sub-2", now).allowed).toBe(true);
  });

  it("resets after the window", () => {
    const now = 1_000_000;
    checkUploadCapabilityLimit("sub-1", now);
    checkUploadCapabilityLimit("sub-1", now);
    expect(checkUploadCapabilityLimit("sub-1", now).allowed).toBe(false);
    expect(checkUploadCapabilityLimit("sub-1", now + 60_001).allowed).toBe(true);
  });

  it("never evicts the requesting user's window at capacity", () => {
    const now = 2_000_000;
    for (let user = 1; user <= 10_000; user++) {
      checkUploadCapabilityLimit(`sub-${user}`, now);
    }
    expect(checkUploadCapabilityLimit("sub-1", now).allowed).toBe(true);
    expect(checkUploadCapabilityLimit("sub-1", now).allowed).toBe(false);
  });
});
