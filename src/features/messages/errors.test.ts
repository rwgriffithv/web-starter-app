import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  ADMIN_CREDENTIALS_MESSAGE,
  GROUP_DIRECTORY_FORBIDDEN_MESSAGE,
  GROUP_POST_FORBIDDEN_MESSAGE,
  INVALID_EMAIL_STATE_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  NOT_FOUND_MESSAGE,
  PERMISSION_DENIED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  messageActionErrorMessage,
} from "./errors";

describe("message action error mapping", () => {
  it("maps 403 forbidden to permission denied distinct from a 401 session expiry", () => {
    expect(messageActionErrorMessage(new ApiError(403, "forbidden"), "admin")).toBe(
      PERMISSION_DENIED_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(403, "request_failed_403"), "default")).toBe(
      PERMISSION_DENIED_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(403, "forbidden"), "gc")).toBe(
      PERMISSION_DENIED_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(403, "forbidden"), "default")).toBe(
      PERMISSION_DENIED_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(401, "unauthorized"), "default")).toBe(
      SESSION_EXPIRED_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(401, "request_failed_401"), "default")).toBe(
      SESSION_EXPIRED_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(401, "unauthorized"), "admin")).toBe(
      ADMIN_CREDENTIALS_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(401, "request_failed_401"), "admin")).toBe(
      ADMIN_CREDENTIALS_MESSAGE,
    );
    expect(PERMISSION_DENIED_MESSAGE).not.toBe(SESSION_EXPIRED_MESSAGE);
    expect(PERMISSION_DENIED_MESSAGE).not.toBe(ADMIN_CREDENTIALS_MESSAGE);
  });

  it("preserves specific group permission messages over the generic 403 copy", () => {
    expect(
      messageActionErrorMessage(new ApiError(403, "group_directory_forbidden"), "default"),
    ).toBe(GROUP_DIRECTORY_FORBIDDEN_MESSAGE);
    expect(messageActionErrorMessage(new ApiError(403, "group_post_forbidden"), "default")).toBe(
      GROUP_POST_FORBIDDEN_MESSAGE,
    );
  });

  it("maps email retry state, missing job, unavailable, and rate-limit failures", () => {
    expect(messageActionErrorMessage(new ApiError(409, "invalid_email_state"), "admin")).toBe(
      INVALID_EMAIL_STATE_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(404, "not_found"), "admin")).toBe(
      NOT_FOUND_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(503, "unavailable"), "admin")).toBe(
      MESSAGE_UNAVAILABLE_MESSAGE,
    );
    expect(messageActionErrorMessage(new ApiError(429, "rate_limited"), "admin")).toContain(
      "Too many requests",
    );
  });
});
