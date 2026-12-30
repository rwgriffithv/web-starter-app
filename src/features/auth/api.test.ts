import { describe, expect, it } from "vitest";
import { ApiError, describeAuthError, mapUserActionError } from "./api";

describe("auth error mapping", () => {
  it("maps 403 forbidden to permission denied rather than session expiry", () => {
    const error = new ApiError(403, "forbidden");
    expect(describeAuthError(error, "fallback")).toBe(
      "You do not have permission to perform this action.",
    );
    expect(mapUserActionError(error, "fallback")).toBe(
      "You do not have permission to perform this action.",
    );
  });

  it("maps 403 forbidden status with another code to permission denied", () => {
    expect(describeAuthError(new ApiError(403, "request_failed_403"), "fallback")).toBe(
      "You do not have permission to perform this action.",
    );
  });

  it("maps machine-style 403 codes to permission denied", () => {
    expect(describeAuthError(new ApiError(403, "cross_origin_request"), "fallback")).toBe(
      "You do not have permission to perform this action.",
    );
  });

  it("preserves explicit 403 login messages such as banned or disabled accounts", () => {
    expect(describeAuthError(new ApiError(403, "This account is disabled."), "fallback")).toBe(
      "This account is disabled.",
    );
  });

  it("maps 401 and unauthorized codes to session expiry", () => {
    expect(describeAuthError(new ApiError(401, "unauthorized"), "fallback")).toBe(
      "Your session expired. Sign in again.",
    );
    expect(describeAuthError(new ApiError(200, "unauthorized"), "fallback")).toBe(
      "Your session expired. Sign in again.",
    );
    expect(mapUserActionError(new ApiError(401, "unauthorized"), "fallback")).toBe(
      "Your session expired. Sign in again.",
    );
  });

  it("maps auth_unavailable to the auth unavailable message", () => {
    expect(describeAuthError(new ApiError(503, "auth_unavailable"), "fallback")).toBe(
      "Authentication is temporarily unavailable. Please try again shortly.",
    );
  });

  it("preserves fallbacks for network and malformed response errors", () => {
    expect(describeAuthError(new ApiError(0, "network_error"), "fallback")).toBe("fallback");
    expect(describeAuthError(new ApiError(200, "invalid_response"), "fallback")).toBe("fallback");
  });
});
