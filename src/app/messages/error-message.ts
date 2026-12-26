import { logMessageFailure, MessageServiceError } from "@/lib/message-client";

export const SESSION_EXPIRED_MESSAGE = "Your session expired. Sign in again.";
export const MESSAGE_UNAVAILABLE_MESSAGE = "The message service is unavailable. Try again shortly.";
export const MESSAGE_UNAVAILABLE_RETRY_MESSAGE =
  "The message service is unavailable right now. Try again shortly.";
export const AUTH_UNAVAILABLE_MESSAGE = "The sign-in service is unavailable. Try again shortly.";
export const AUTH_CONTRACT_MESSAGE =
  "The message service is unavailable right now. Try again shortly.";
export const MESSAGE_NOT_CONFIGURED_MESSAGE = "The message service is not configured.";
export const ADMIN_CREDENTIALS_MESSAGE =
  "The message service rejected the app credentials.";
export const INVALID_VERIFICATION_MESSAGE =
  "This verification link is invalid or has expired. Request a new one in message settings.";
export const INVALID_STATE_MESSAGE =
  "That action is not available for this message's current state.";
export const REQUEST_REJECTED_MESSAGE =
  "The request was rejected. Check the values and try again.";
export const INVALID_SETTING_MESSAGE =
  "Some settings were rejected. Check the values and try again.";
export const IDEMPOTENCY_CONFLICT_MESSAGE =
  "This message request changed. Submit again to send it as a new message.";
export const IDEMPOTENCY_EXPIRED_MESSAGE =
  "This message was already sent and its duplicate window expired. Submit again to create a new message.";
export const EMAIL_DISABLED_MESSAGE =
  "Email notifications are not configured for this deployment.";
export const DISPLAY_NAME_ERROR =
  "Display name must be 1–128 UTF-8 bytes (shorter for non-Latin text).";
export const ADDRESS_ERROR = "Enter a valid email address.";
export const RECIPIENT_GRAMMAR_ERROR = "Enter a valid username.";
export const RECIPIENT_UNAVAILABLE_ERROR = "That username is not available.";
export const SUBJECT_BODY_ERROR =
  "Add a subject (1–200 UTF-8 bytes) and a message (1–16,384 UTF-8 bytes).";
export const FORWARDING_INELIGIBLE_ERROR =
  "Email notifications use recipient preferences and a verified recipient address.";
export const CONTENT_PROTECTION_MISMATCH_MESSAGE =
  "The content protection mode does not match this conversation or thread.";
export const CONTENT_PROTECTION_UNSUPPORTED_MESSAGE =
  "That content protection mode is not supported for this message.";
export const INVALID_CONTENT_ENVELOPE_MESSAGE =
  "The message content could not be validated. Reload and try again.";
export const INVALID_NOTIFICATION_PATH_MESSAGE =
  "The notification link is invalid. Remove query or fragment text and try again.";
export const GROUP_MEMBERS_IMMUTABLE_MESSAGE =
  "Encrypted groups have a fixed membership and cannot add or remove members.";
export const GROUP_NAME_ERROR =
  "Enter a conversation name (1–80 characters, at most 320 UTF-8 bytes).";
export const GROUP_LABEL_TAKEN_MESSAGE = "That group label is already in use.";
export const GROUP_LABEL_REMOVED_MESSAGE =
  "That group label is reserved or no longer available.";
export const VERIFICATION_LINK_ERROR = "Could not build the verification link.";
export const NOT_FOUND_MESSAGE = "The message is no longer available.";
export const INVALID_PAGE_LINK_MESSAGE = "This page link is invalid.";
export const GC_PARTIAL_MESSAGE =
  "The cleanup may have been partially applied. Refresh to check the result.";
export const MUTATION_TIMEOUT_MESSAGE =
  "The message service timed out. The change may have been applied; refresh to check.";
export const SEND_TIMEOUT_MESSAGE =
  `${MUTATION_TIMEOUT_MESSAGE} Retrying the same message is safe because it is deduplicated.`;
export const UNRECOGNIZED_MESSAGE = "The message action could not be completed.";
export const GROUP_DIRECTORY_FORBIDDEN_MESSAGE = "This group's member directory is hidden.";
export const GROUP_OWNER_REQUIRED_MESSAGE = "A group must keep at least one owner.";
export const GROUP_MEMBER_LIMIT_MESSAGE = "The group member limit would be exceeded.";
export const GROUP_POST_FORBIDDEN_MESSAGE = "Only group owners can post in this group.";
export const RECIPIENT_NOT_MEMBER_MESSAGE = "All selected recipients must be current group members.";
export const RECIPIENT_LIMIT_MESSAGE = "Too many recipients for this message.";
export const NO_RECIPIENTS_MESSAGE = "There are no recipients available for this message.";
export const THREAD_EXISTS_MESSAGE = "This message already has a thread.";
export const THREAD_PARTICIPANT_LIMIT_MESSAGE = "There are too many participants in this thread.";
export const FANOUT_NOT_RETRYABLE_MESSAGE = "This fan-out job cannot be retried.";
export const FANOUT_BACKLOG_FULL_MESSAGE = "The message queue is busy. Try again shortly.";
export const FANOUT_CAPACITY_EXHAUSTED_MESSAGE =
  "The message service is at shared delivery capacity. Try again shortly.";
export const CONTENT_BLOCKED_MESSAGE =
  "This message contains content blocked by the messaging moderation rules. Edit it and try again.";
export const MESSAGING_BANNED_MESSAGE =
  "Messaging is restricted for your account while the ban is active. You can still read messages and manage notification settings.";
export const INVALID_LEXICON_MESSAGE =
  "The moderation lexicon is invalid. Check each term and action and try again.";
export const LEXICON_CONFLICT_MESSAGE =
  "The moderation lexicon changed since it was loaded. Reload and review before saving.";
export const INVALID_MODERATION_REASON_MESSAGE =
  "Enter a moderation reason of 1–256 bytes with no control characters.";
export const INVALID_BAN_DURATION_MESSAGE = "Choose a valid messaging-ban duration.";
export const WARNING_NOT_ACTIVE_MESSAGE = "That warning is no longer active.";
export const USER_NOT_BANNED_MESSAGE = "That user does not have an active messaging ban.";
export const AUDIENCE_LIMIT_MESSAGE =
  "Too many open explicit audiences are waiting. Finish or clean up an existing broadcast, then try again.";

export type MessageErrorContext = "default" | "send" | "settings" | "confirm" | "gc" | "admin";

function rateLimitedMessage(retryAfterSeconds: number | undefined): string {
  if (retryAfterSeconds !== undefined) {
    return `Too many requests. Try again in ${retryAfterSeconds} seconds.`;
  }
  return "Too many requests. Try again shortly.";
}

function mutationTimeoutMessage(context: MessageErrorContext): string {
  return context === "send" ? SEND_TIMEOUT_MESSAGE : MUTATION_TIMEOUT_MESSAGE;
}

/** Map a normalized message/auth failure to one of the reviewed safe messages. */
export function messageActionErrorMessage(
  error: unknown,
  context: MessageErrorContext = "default",
): string {
  if (!(error instanceof MessageServiceError)) return UNRECOGNIZED_MESSAGE;

  if (error.source === "config") return MESSAGE_NOT_CONFIGURED_MESSAGE;

  if (error.source === "auth") {
    switch (error.code) {
      case "session_invalid":
        return SESSION_EXPIRED_MESSAGE;
      case "auth_contract_error":
        return AUTH_CONTRACT_MESSAGE;
      case "rate_limited":
        return rateLimitedMessage(error.retryAfterSeconds);
      case "auth_unavailable":
        return AUTH_UNAVAILABLE_MESSAGE;
      case "name_required":
      case "name_too_long":
      case "no_fields_provided":
        return DISPLAY_NAME_ERROR;
      case "not_found":
        return NOT_FOUND_MESSAGE;
      default:
        return UNRECOGNIZED_MESSAGE;
    }
  }

  if (error.code === "fanout_capacity_exhausted") return FANOUT_CAPACITY_EXHAUSTED_MESSAGE;
  if (error.code === "audience_limit") return AUDIENCE_LIMIT_MESSAGE;
  if (error.code === "fanout_backlog_full") return FANOUT_BACKLOG_FULL_MESSAGE;
  if (error.code === "content_blocked") return CONTENT_BLOCKED_MESSAGE;
  if (error.code === "messaging_banned") return MESSAGING_BANNED_MESSAGE;
  if (error.code === "invalid_lexicon") return INVALID_LEXICON_MESSAGE;
  if (error.code === "lexicon_conflict") return LEXICON_CONFLICT_MESSAGE;
  if (error.code === "invalid_reason") return INVALID_MODERATION_REASON_MESSAGE;
  if (error.code === "invalid_duration") return INVALID_BAN_DURATION_MESSAGE;
  if (error.code === "warning_not_active") return WARNING_NOT_ACTIVE_MESSAGE;
  if (error.code === "user_not_banned") return USER_NOT_BANNED_MESSAGE;
  if (error.code === "rate_limited" || error.status === 429) {
    return rateLimitedMessage(error.retryAfterSeconds);
  }
  if (
    error.code === "unauthorized" ||
    ((context === "admin" || context === "gc") &&
      (error.status === 401 || error.status === 403))
  ) {
    return ADMIN_CREDENTIALS_MESSAGE;
  }
  if (error.code === "content_protection_mismatch") return CONTENT_PROTECTION_MISMATCH_MESSAGE;
  if (error.code === "content_protection_unsupported") return CONTENT_PROTECTION_UNSUPPORTED_MESSAGE;
  if (error.code === "group_members_immutable") return GROUP_MEMBERS_IMMUTABLE_MESSAGE;
  if (error.code === "invalid_content_envelope") return INVALID_CONTENT_ENVELOPE_MESSAGE;
  if (error.code === "invalid_envelope") return INVALID_CONTENT_ENVELOPE_MESSAGE;
  if (error.code === "invalid_notification_path") return INVALID_NOTIFICATION_PATH_MESSAGE;
  if (error.code === "group_label_taken") return GROUP_LABEL_TAKEN_MESSAGE;
  if (error.code === "group_directory_forbidden") return GROUP_DIRECTORY_FORBIDDEN_MESSAGE;
  if (error.code === "group_owner_required") return GROUP_OWNER_REQUIRED_MESSAGE;
  if (error.code === "group_member_limit") return GROUP_MEMBER_LIMIT_MESSAGE;
  if (error.code === "group_post_forbidden") return GROUP_POST_FORBIDDEN_MESSAGE;
  if (error.code === "recipient_not_member") return RECIPIENT_NOT_MEMBER_MESSAGE;
  if (error.code === "recipient_limit") return RECIPIENT_LIMIT_MESSAGE;
  if (error.code === "no_recipients") return NO_RECIPIENTS_MESSAGE;
  if (error.code === "thread_exists") return THREAD_EXISTS_MESSAGE;
  if (error.code === "thread_participant_limit") return THREAD_PARTICIPANT_LIMIT_MESSAGE;
  if (error.code === "fanout_not_retryable") return FANOUT_NOT_RETRYABLE_MESSAGE;
  if (error.code === "email_disabled") return EMAIL_DISABLED_MESSAGE;
  if (error.code === "invalid_verification") return INVALID_VERIFICATION_MESSAGE;
  if (error.code === "invalid_state") return INVALID_STATE_MESSAGE;
  if (
    error.code === "invalid_request" ||
    error.code === "invalid_json_body" ||
    error.code === "payload_too_large"
  ) {
    return REQUEST_REJECTED_MESSAGE;
  }
  if (error.code === "invalid_setting") return INVALID_SETTING_MESSAGE;
  if (error.code === "idempotency_conflict") return IDEMPOTENCY_CONFLICT_MESSAGE;
  if (error.code === "idempotency_expired") return IDEMPOTENCY_EXPIRED_MESSAGE;
  if (error.code === "not_found") return NOT_FOUND_MESSAGE;
  if (error.code === "invalid_cursor") return INVALID_PAGE_LINK_MESSAGE;
  if (
    error.code === "capability_required" ||
    error.code === "invalid_capability" ||
    error.code === "capability_scope" ||
    (error.status === 401 || error.status === 403) ||
    error.code === "auth_unavailable"
  ) {
    return MESSAGE_UNAVAILABLE_RETRY_MESSAGE;
  }

  if (
    context === "gc" &&
    (error.code === "gc_partial" || error.timedOut || error.status === 0)
  ) {
    return GC_PARTIAL_MESSAGE;
  }
  if (error.timedOut || error.code === "timeout") {
    return mutationTimeoutMessage(context);
  }
  if (
    error.code === "invalid_response" ||
    error.status === 0 ||
    error.status >= 500
  ) {
    return MESSAGE_UNAVAILABLE_MESSAGE;
  }
  return UNRECOGNIZED_MESSAGE;
}

export function actionFailure(
  operation: string,
  error: unknown,
  context: MessageErrorContext = "default",
): { success: false; error: string; regenerateKey?: boolean } {
  const message = messageActionErrorMessage(error, context);
  logMessageFailure(operation, error);
  if (
    context === "send" &&
    error instanceof MessageServiceError &&
    (error.code === "idempotency_conflict" || error.code === "idempotency_expired")
  ) {
    return { success: false, error: message, regenerateKey: true };
  }
  return { success: false, error: message };
}
