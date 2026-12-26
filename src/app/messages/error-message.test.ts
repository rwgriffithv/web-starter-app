import { describe, expect, it } from "vitest";
import { MessageServiceError } from "@/lib/message-client";
import {
  ADMIN_CREDENTIALS_MESSAGE,
  CONTENT_BLOCKED_MESSAGE,
  FANOUT_BACKLOG_FULL_MESSAGE,
  FANOUT_CAPACITY_EXHAUSTED_MESSAGE,
  FANOUT_NOT_RETRYABLE_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  GROUP_DIRECTORY_FORBIDDEN_MESSAGE,
  GROUP_LABEL_TAKEN_MESSAGE,
  GROUP_MEMBER_LIMIT_MESSAGE,
  GROUP_OWNER_REQUIRED_MESSAGE,
  GROUP_POST_FORBIDDEN_MESSAGE,
  INVALID_BAN_DURATION_MESSAGE,
  INVALID_LEXICON_MESSAGE,
  INVALID_MODERATION_REASON_MESSAGE,
  LEXICON_CONFLICT_MESSAGE,
  MESSAGING_BANNED_MESSAGE,
  NO_RECIPIENTS_MESSAGE,
  RECIPIENT_LIMIT_MESSAGE,
  RECIPIENT_NOT_MEMBER_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  THREAD_EXISTS_MESSAGE,
  THREAD_PARTICIPANT_LIMIT_MESSAGE,
  USER_NOT_BANNED_MESSAGE,
  WARNING_NOT_ACTIVE_MESSAGE,
  actionFailure,
  messageActionErrorMessage,
} from "./error-message";

function serviceError(
  code: string,
  overrides: { status?: number; retryAfterSeconds?: number; source?: "message" | "auth" | "config" } = {},
): MessageServiceError {
  return new MessageServiceError({
    source: overrides.source ?? "message",
    status: overrides.status ?? 400,
    code,
    ...(overrides.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: overrides.retryAfterSeconds }),
  });
}

describe("message error messages", () => {
  it("maps every new group/thread/fanout service error code", () => {
    const cases: Array<[string, string, number]> = [
      ["group_label_taken", GROUP_LABEL_TAKEN_MESSAGE, 409],
      ["group_directory_forbidden", GROUP_DIRECTORY_FORBIDDEN_MESSAGE, 403],
      ["group_owner_required", GROUP_OWNER_REQUIRED_MESSAGE, 409],
      ["group_member_limit", GROUP_MEMBER_LIMIT_MESSAGE, 409],
      ["group_post_forbidden", GROUP_POST_FORBIDDEN_MESSAGE, 403],
      ["recipient_not_member", RECIPIENT_NOT_MEMBER_MESSAGE, 403],
      ["recipient_limit", RECIPIENT_LIMIT_MESSAGE, 400],
      ["no_recipients", NO_RECIPIENTS_MESSAGE, 400],
      ["thread_exists", THREAD_EXISTS_MESSAGE, 409],
      ["thread_participant_limit", THREAD_PARTICIPANT_LIMIT_MESSAGE, 409],
      ["fanout_not_retryable", FANOUT_NOT_RETRYABLE_MESSAGE, 409],
    ];
    for (const [code, expected, status] of cases) {
      expect(messageActionErrorMessage(serviceError(code, { status })), code).toBe(expected);
    }
  });

  it("maps messaging moderation blocks and bans ahead of generic 403/admin fallbacks", () => {
    for (const context of ["default", "send", "admin"] as const) {
      expect(
        messageActionErrorMessage(serviceError("content_blocked", { status: 403 }), context),
      ).toBe(CONTENT_BLOCKED_MESSAGE);
      expect(
        messageActionErrorMessage(serviceError("messaging_banned", { status: 403 }), context),
      ).toBe(MESSAGING_BANNED_MESSAGE);
    }
    expect(messageActionErrorMessage(serviceError("forbidden", { status: 403 }), "admin")).toBe(
      ADMIN_CREDENTIALS_MESSAGE,
    );
  });

  it("maps moderation admin validation and conflict errors", () => {
    const cases: Array<[string, string, number]> = [
      ["invalid_lexicon", INVALID_LEXICON_MESSAGE, 400],
      ["lexicon_conflict", LEXICON_CONFLICT_MESSAGE, 409],
      ["invalid_reason", INVALID_MODERATION_REASON_MESSAGE, 400],
      ["invalid_duration", INVALID_BAN_DURATION_MESSAGE, 400],
      ["warning_not_active", WARNING_NOT_ACTIVE_MESSAGE, 409],
      ["user_not_banned", USER_NOT_BANNED_MESSAGE, 409],
    ];
    for (const [code, expected, status] of cases) {
      expect(
        messageActionErrorMessage(serviceError(code, { status }), "admin"),
        code,
      ).toBe(expected);
    }
  });

  it("maps fanout_backlog_full ahead of generic 429 rate limiting", () => {
    expect(
      messageActionErrorMessage(
        serviceError("fanout_backlog_full", { status: 429, retryAfterSeconds: 5 }),
      ),
    ).toBe(FANOUT_BACKLOG_FULL_MESSAGE);
    expect(
      messageActionErrorMessage(serviceError("rate_limited", { status: 429, retryAfterSeconds: 5 })),
    ).toBe("Too many requests. Try again in 5 seconds.");
    expect(
      messageActionErrorMessage(
        serviceError("fanout_backlog_full", { source: "message", status: 429 }),
      ),
    ).toBe(FANOUT_BACKLOG_FULL_MESSAGE);
  });

  it("maps fanout_capacity_exhausted ahead of generic 5xx handling", () => {
    expect(
      messageActionErrorMessage(serviceError("fanout_capacity_exhausted", { status: 503 })),
    ).toBe(FANOUT_CAPACITY_EXHAUSTED_MESSAGE);
    expect(messageActionErrorMessage(serviceError("unavailable", { status: 503 }))).toBe(
      MESSAGE_UNAVAILABLE_MESSAGE,
    );
    expect(
      actionFailure("send", serviceError("fanout_capacity_exhausted", { status: 503 }), "send"),
    ).toEqual({ success: false, error: FANOUT_CAPACITY_EXHAUSTED_MESSAGE });
  });

  it("maps invalid payload errors and prioritizes credential/admin context", () => {
    for (const code of ["invalid_request", "invalid_json_body", "payload_too_large"]) {
      expect(messageActionErrorMessage(serviceError(code))).toBe(REQUEST_REJECTED_MESSAGE);
    }
    expect(messageActionErrorMessage(serviceError("forbidden", { status: 403 }), "admin")).toBe(
      "The message service rejected the app credentials.",
    );
    expect(messageActionErrorMessage(new Error("raw"), "send")).toBe(
      "The message action could not be completed.",
    );
  });

  it("regenerates idempotency keys for send idempotency failures only", () => {
    expect(actionFailure("send", serviceError("idempotency_conflict"), "send")).toEqual({
      success: false,
      error:
        "This message request changed. Submit again to send it as a new message.",
      regenerateKey: true,
    });
    expect(actionFailure("reply", serviceError("idempotency_expired"), "send")).toMatchObject({
      regenerateKey: true,
    });
    expect(actionFailure("update", serviceError("idempotency_conflict"), "default")).toEqual({
      success: false,
      error:
        "This message request changed. Submit again to send it as a new message.",
    });
  });
});
