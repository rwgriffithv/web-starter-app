import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkUploadGrantLimit, resetUploadGrantLimits } from "./upload-limits";

beforeEach(() => {
  resetUploadGrantLimits();
  process.env.MEDIA_UPLOAD_GRANTS_PER_USER = "2";
  process.env.MEDIA_UPLOAD_WINDOW_MS = "60000";
});

afterEach(() => {
  delete process.env.MEDIA_UPLOAD_GRANTS_PER_USER;
  delete process.env.MEDIA_UPLOAD_WINDOW_MS;
});

describe("checkUploadGrantLimit", () => {
  it("limits per user and isolates users", () => {
    const now = 1_000_000;
    expect(checkUploadGrantLimit("sub-1", now).allowed).toBe(true);
    expect(checkUploadGrantLimit("sub-1", now).allowed).toBe(true);
    const blocked = checkUploadGrantLimit("sub-1", now);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(checkUploadGrantLimit("sub-2", now).allowed).toBe(true);
  });

  it("resets after the window", () => {
    const now = 1_000_000;
    checkUploadGrantLimit("sub-1", now);
    checkUploadGrantLimit("sub-1", now);
    expect(checkUploadGrantLimit("sub-1", now).allowed).toBe(false);
    expect(checkUploadGrantLimit("sub-1", now + 60_001).allowed).toBe(true);
  });

  it("never evicts the requesting user's window at capacity", () => {
    const now = 2_000_000;
    for (let user = 1; user <= 10_000; user++) {
      checkUploadGrantLimit(`sub-${user}`, now);
    }
    expect(checkUploadGrantLimit("sub-1", now).allowed).toBe(true);
    expect(checkUploadGrantLimit("sub-1", now).allowed).toBe(false);
  });
});
