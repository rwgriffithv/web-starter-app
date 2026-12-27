import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./observability", () => ({ logServerFailure: vi.fn() }));

import { MediaServiceError } from "./media-client";
import { logServerFailure } from "./observability";
import {
  MEDIA_AMBIGUOUS_TIMEOUT,
  logMediaActionFailure,
  mediaActionFailure,
  mediaServiceErrorMessage,
} from "./media-action-errors";

const mockLog = vi.mocked(logServerFailure);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("media action error mapping", () => {
  it("maps stable expected codes without logging", () => {
    expect(
      mediaActionFailure(
        "op",
        new MediaServiceError(409, '{"error":"tag_name_conflict"}'),
        "fallback",
      ),
    ).toEqual({ success: false, error: "A tag with that name already exists." });
    expect(
      mediaActionFailure(
        "op",
        new MediaServiceError(400, '{"error":"too_many_tags"}'),
        "fallback",
      ),
    ).toEqual({ success: false, error: "A reference can have at most 32 tags." });
    expect(
      mediaActionFailure(
        "op",
        new MediaServiceError(429, '{"error":"rate_limited"}'),
        "fallback",
      ),
    ).toEqual({ success: false, error: "The media service is busy. Try again later." });
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("returns the ambiguous timeout message without logging", () => {
    expect(
      mediaActionFailure(
        "op",
        new MediaServiceError(0, "media service timeout", { timedOut: true }),
        "fallback",
      ),
    ).toEqual({ success: false, error: MEDIA_AMBIGUOUS_TIMEOUT });
    expect(
      mediaActionFailure(
        "op",
        new MediaServiceError(0, "media service timeout", { timedOut: true }),
        "fallback",
        "custom timeout",
      ),
    ).toEqual({ success: false, error: "custom timeout" });
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("logs only safe metadata for unexpected failures without raw bodies", () => {
    expect(
      mediaActionFailure(
        "op",
        new MediaServiceError(500, '{"error":"boom secret-marker"}'),
        "fallback",
      ),
    ).toEqual({ success: false, error: "fallback" });
    expect(mockLog).toHaveBeenCalledWith("op", expect.any(Error));
    expect(JSON.stringify(mockLog.mock.calls)).not.toContain("secret-marker");
    expect(String(mockLog.mock.calls[0]?.[1])).not.toContain("secret-marker");

    mockLog.mockClear();
    expect(
      mediaActionFailure("op", new Error("secret-marker"), "fallback"),
    ).toEqual({ success: false, error: "fallback" });
    expect(String(mockLog.mock.calls[0]?.[1])).not.toContain("secret-marker");
  });

  it("maps unavailable services and common HTTP statuses", () => {
    expect(
      mediaActionFailure("op", new MediaServiceError(0, "unavailable"), "fallback"),
    ).toEqual({
      success: false,
      error: "The media service is unavailable. Try again shortly.",
    });
    expect(mediaServiceErrorMessage(new MediaServiceError(413, "large"), "fallback")).toBe(
      "The file is too large.",
    );
    expect(mediaServiceErrorMessage(new MediaServiceError(507, "full"), "fallback")).toBe(
      "Media storage is full.",
    );
    expect(mediaServiceErrorMessage(new MediaServiceError(500, "oops"), "fallback")).toBe(
      "fallback",
    );
  });

  it("logs a synthesized safe detail for forced failures", () => {
    logMediaActionFailure("op", new MediaServiceError(503, "secret-marker"));
    expect(mockLog).toHaveBeenCalledWith("op", expect.any(Error));
    expect(String(mockLog.mock.calls[0]?.[1])).toContain("503");
    expect(JSON.stringify(mockLog.mock.calls)).not.toContain("secret-marker");
  });
});
