export const SESSION_EXPIRED_MESSAGE = "Your session expired. Sign in again.";
export const PERMISSION_DENIED_MESSAGE = "You do not have permission to perform this action.";
export const MESSAGE_UNAVAILABLE_MESSAGE = "The message service is unavailable. Try again shortly.";
export const MESSAGE_UNAVAILABLE_RETRY_MESSAGE =
  "The message service is unavailable right now. Try again shortly.";
export const AUTH_UNAVAILABLE_MESSAGE = "The sign-in service is unavailable. Try again shortly.";
export const AUTH_CONTRACT_MESSAGE =
  "The message service is unavailable right now. Try again shortly.";
export const MESSAGE_NOT_CONFIGURED_MESSAGE = "The message service is not configured.";
export const ADMIN_CREDENTIALS_MESSAGE = "The message service rejected the app credentials.";
export const INVALID_VERIFICATION_MESSAGE =
  "This verification link is invalid or has expired. Request a new one in message settings.";
export const INVALID_STATE_MESSAGE =
  "That action is not available for this message's current state.";
export const INVALID_EMAIL_STATE_MESSAGE = "That email job cannot be retried in its current state.";
export const REQUEST_REJECTED_MESSAGE = "The request was rejected. Check the values and try again.";
export const INVALID_SETTING_MESSAGE =
  "Some settings were rejected. Check the values and try again.";
export const IDEMPOTENCY_CONFLICT_MESSAGE =
  "This message request changed. Submit again to send it as a new message.";
export const IDEMPOTENCY_EXPIRED_MESSAGE =
  "This message was already sent and its duplicate window expired. Submit again to create a new message.";
export const EMAIL_DISABLED_MESSAGE = "Email notifications are not configured for this deployment.";
export const DISPLAY_NAME_ERROR =
  "Display name must be 1–128 UTF-8 bytes (shorter for non-Latin text).";
export const ADDRESS_ERROR = "Enter a valid email address.";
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
export const GROUP_LABEL_TAKEN_MESSAGE = "That group label is already in use.";
export const VERIFICATION_LINK_ERROR = "Could not build the verification link.";
export const NOT_FOUND_MESSAGE = "The message is no longer available.";
export const INVALID_PAGE_LINK_MESSAGE = "This page link is invalid.";
export const MUTATION_TIMEOUT_MESSAGE =
  "The message service timed out. The change may have been applied; refresh to check.";
export const SEND_TIMEOUT_MESSAGE = `${MUTATION_TIMEOUT_MESSAGE} Retrying the same message is safe because it is deduplicated.`;
export const UNRECOGNIZED_MESSAGE = "The message action could not be completed.";
export const GROUP_DIRECTORY_FORBIDDEN_MESSAGE = "This group's member directory is hidden.";
export const GROUP_OWNER_REQUIRED_MESSAGE = "A group must keep at least one owner.";
export const GROUP_MEMBER_LIMIT_MESSAGE = "The group member limit would be exceeded.";
export const GROUP_POST_FORBIDDEN_MESSAGE = "Only group owners can post in this group.";
export const RECIPIENT_NOT_MEMBER_MESSAGE =
  "All selected recipients must be current group members.";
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
  "The blocked-word list is invalid. Check the entries and try again.";
export const LEXICON_CONFLICT_MESSAGE =
  "The blocked-word list changed since it was loaded. Reload and review before saving.";
export const INVALID_MODERATION_REASON_MESSAGE =
  "Enter a moderation reason of 1–256 bytes with no control characters.";
export const INVALID_BAN_DURATION_MESSAGE = "Choose a valid messaging-ban duration.";
export const WARNING_NOT_ACTIVE_MESSAGE = "That warning is no longer active.";
export const USER_NOT_BANNED_MESSAGE = "That user does not have an active messaging ban.";
export const AUDIENCE_LIMIT_MESSAGE =
  "Too many open explicit audiences are waiting. Finish or clean up an existing broadcast, then try again.";

export const DELETED_E2EE_HISTORY_MESSAGE =
  "This end-to-end encrypted conversation was deleted and its encryption key wraps were removed. The encrypted history is intentionally unrecoverable and cannot be recovered.";
export const DELETED_E2EE_CONFIRM_MESSAGE =
  "Delete this end-to-end encrypted conversation? All conversation key wraps will be deleted and the encrypted history will become permanently unreadable. This cannot be undone.";
export const E2EE_SETUP_REQUIRED_MESSAGE =
  "Set up end-to-end encryption in Message settings before using encrypted conversations.";
export const E2EE_RECIPIENT_NOT_READY_MESSAGE =
  "One or more recipients have not set up end-to-end encryption yet. No messages were sent.";
export const E2EE_WRAPS_INCOMPLETE_MESSAGE =
  "Encrypted conversation key setup is incomplete. Reload and finish encryption setup before sending.";
export const E2EE_LOCKED_ERROR =
  "No encryption key is available for this account on this device. Restore your encryption identity in Message settings.";
export const CRYPTO_CONFLICT_MESSAGE =
  "Your encryption identity or backup changed on another device or tab. Reload and verify before retrying.";
export const CRYPTO_IDENTITY_EXISTS_MESSAGE =
  "An encryption identity is already registered for this account. Reload to verify it, restore from backup, or confirm an identity reset.";
export const CRYPTO_BACKUP_EXISTS_MESSAGE =
  "An encrypted backup already exists for this account. Restore with its recovery code or confirm an identity reset.";
export const CRYPTO_BAD_INPUT_MESSAGE = "The encryption request could not be validated.";

export type MessageErrorContext = "default" | "send" | "settings" | "confirm" | "gc" | "admin";

interface ErrorLike {
  status?: unknown;
  code?: unknown;
  message?: unknown;
  name?: unknown;
  retryAfterSeconds?: unknown;
  timedOut?: unknown;
}

function errorLike(error: unknown): ErrorLike {
  if (typeof error !== "object" || error === null) return {};
  return error as ErrorLike;
}

export function errorStatus(error: unknown): number | undefined {
  const status = errorLike(error).status;
  return typeof status === "number" && Number.isFinite(status) ? status : undefined;
}

export function errorCode(error: unknown): string | undefined {
  const record = errorLike(error);
  if (typeof record.code === "string" && record.code.length > 0) return record.code;
  if (typeof record.message === "string" && record.message.length > 0) return record.message;
  return undefined;
}

export function isNotFoundError(error: unknown): boolean {
  const status = errorStatus(error);
  return status === 404 || errorCode(error) === "not_found";
}

export function isInvalidPageLinkError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "invalid_cursor" || code === INVALID_PAGE_LINK_MESSAGE;
}

export function isAbortError(error: unknown): boolean {
  return errorLike(error).name === "AbortError";
}

function looksLikeHumanMessage(code: string): boolean {
  return code.includes(" ") || /^[A-Z]/.test(code) || /[.!?]$/.test(code);
}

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
  if (typeof error !== "object" || error === null) return UNRECOGNIZED_MESSAGE;
  const record = errorLike(error);
  const code = errorCode(error);
  const status = errorStatus(error);
  const timedOut = record.timedOut === true || code === "timeout";
  const retryAfter =
    typeof record.retryAfterSeconds === "number" && Number.isFinite(record.retryAfterSeconds)
      ? record.retryAfterSeconds
      : undefined;
  if (code === undefined) {
    if (status === 0) return MESSAGE_UNAVAILABLE_MESSAGE;
    if (status !== undefined && status >= 500) return MESSAGE_UNAVAILABLE_MESSAGE;
    if (status === 429) return rateLimitedMessage(retryAfter);
    if (status === 403) return PERMISSION_DENIED_MESSAGE;
    if (status === 401) return SESSION_EXPIRED_MESSAGE;
    return UNRECOGNIZED_MESSAGE;
  }

  if (code === "group_directory_forbidden") return GROUP_DIRECTORY_FORBIDDEN_MESSAGE;
  if (code === "group_post_forbidden") return GROUP_POST_FORBIDDEN_MESSAGE;
  if (code === "forbidden" || status === 403) return PERMISSION_DENIED_MESSAGE;
  if (looksLikeHumanMessage(code)) return code.trim();

  if (code === "not_configured" || code === "message_not_configured") {
    return MESSAGE_NOT_CONFIGURED_MESSAGE;
  }
  if (code === "session_invalid" || code === "session_expired") return SESSION_EXPIRED_MESSAGE;
  if (code === "auth_contract_error") return AUTH_CONTRACT_MESSAGE;
  if (code === "auth_unavailable") {
    return context === "default" || context === "send" || context === "settings"
      ? AUTH_UNAVAILABLE_MESSAGE
      : MESSAGE_UNAVAILABLE_RETRY_MESSAGE;
  }
  if (code === "name_required" || code === "name_too_long" || code === "no_fields_provided") {
    return DISPLAY_NAME_ERROR;
  }
  if (code === "fanout_capacity_exhausted") return FANOUT_CAPACITY_EXHAUSTED_MESSAGE;
  if (code === "audience_limit") return AUDIENCE_LIMIT_MESSAGE;
  if (code === "fanout_backlog_full") return FANOUT_BACKLOG_FULL_MESSAGE;
  if (code === "content_blocked") return CONTENT_BLOCKED_MESSAGE;
  if (code === "messaging_banned") return MESSAGING_BANNED_MESSAGE;
  if (code === "invalid_lexicon") return INVALID_LEXICON_MESSAGE;
  if (code === "lexicon_conflict") return LEXICON_CONFLICT_MESSAGE;
  if (code === "invalid_reason") return INVALID_MODERATION_REASON_MESSAGE;
  if (code === "invalid_duration") return INVALID_BAN_DURATION_MESSAGE;
  if (code === "warning_not_active") return WARNING_NOT_ACTIVE_MESSAGE;
  if (code === "user_not_banned") return USER_NOT_BANNED_MESSAGE;
  if (code === "rate_limited" || status === 429) return rateLimitedMessage(retryAfter);
  if (
    code === "unauthorized" ||
    ((context === "admin" || context === "gc") && (status === 401 || status === 408))
  ) {
    if (context === "admin" || context === "gc") return ADMIN_CREDENTIALS_MESSAGE;
    return SESSION_EXPIRED_MESSAGE;
  }
  if (code === "content_protection_mismatch") return CONTENT_PROTECTION_MISMATCH_MESSAGE;
  if (code === "content_protection_unsupported") return CONTENT_PROTECTION_UNSUPPORTED_MESSAGE;
  if (code === "group_members_immutable") return GROUP_MEMBERS_IMMUTABLE_MESSAGE;
  if (code === "invalid_content_envelope" || code === "invalid_envelope") {
    return INVALID_CONTENT_ENVELOPE_MESSAGE;
  }
  if (code === "invalid_notification_path") return INVALID_NOTIFICATION_PATH_MESSAGE;
  if (code === "group_label_taken") return GROUP_LABEL_TAKEN_MESSAGE;
  if (code === "group_owner_required") return GROUP_OWNER_REQUIRED_MESSAGE;
  if (code === "group_member_limit") return GROUP_MEMBER_LIMIT_MESSAGE;
  if (code === "recipient_not_member") return RECIPIENT_NOT_MEMBER_MESSAGE;
  if (code === "recipient_limit") return RECIPIENT_LIMIT_MESSAGE;
  if (code === "no_recipients") return NO_RECIPIENTS_MESSAGE;
  if (code === "thread_exists") return THREAD_EXISTS_MESSAGE;
  if (code === "thread_participant_limit") return THREAD_PARTICIPANT_LIMIT_MESSAGE;
  if (code === "fanout_not_retryable") return FANOUT_NOT_RETRYABLE_MESSAGE;
  if (code === "email_disabled") return EMAIL_DISABLED_MESSAGE;
  if (code === "invalid_verification") return INVALID_VERIFICATION_MESSAGE;
  if (code === "invalid_state") return INVALID_STATE_MESSAGE;
  if (code === "invalid_email_state") return INVALID_EMAIL_STATE_MESSAGE;
  if (code === "invalid_request" || code === "invalid_json_body" || code === "payload_too_large") {
    return REQUEST_REJECTED_MESSAGE;
  }
  if (code === "invalid_setting") return INVALID_SETTING_MESSAGE;
  if (code === "idempotency_conflict") return IDEMPOTENCY_CONFLICT_MESSAGE;
  if (code === "idempotency_expired") return IDEMPOTENCY_EXPIRED_MESSAGE;
  if (code === "not_found") return NOT_FOUND_MESSAGE;
  if (code === "invalid_cursor") return INVALID_PAGE_LINK_MESSAGE;
  if (
    code === "capability_required" ||
    code === "invalid_capability" ||
    code === "capability_scope" ||
    status === 401 ||
    status === 403
  ) {
    if (context === "admin" || context === "gc") return ADMIN_CREDENTIALS_MESSAGE;
    if (status === 401) return SESSION_EXPIRED_MESSAGE;
    return MESSAGE_UNAVAILABLE_RETRY_MESSAGE;
  }
  if (timedOut) return mutationTimeoutMessage(context);
  if (
    code === "invalid_response" ||
    code === "network_error" ||
    code === "unavailable" ||
    code === "service_unavailable" ||
    code.startsWith("request_failed_") ||
    status === 0 ||
    (status !== undefined && status >= 500)
  ) {
    return MESSAGE_UNAVAILABLE_MESSAGE;
  }
  return UNRECOGNIZED_MESSAGE;
}

export interface ActionFailure {
  success: false;
  error: string;
  regenerateKey?: boolean;
}

export function actionFailure(
  _operation: string,
  error: unknown,
  context: MessageErrorContext = "default",
): ActionFailure {
  const message = messageActionErrorMessage(error, context);
  const code = errorCode(error);
  if (context === "send" && (code === "idempotency_conflict" || code === "idempotency_expired")) {
    return { success: false, error: message, regenerateKey: true };
  }
  return { success: false, error: message };
}

/** Error display for client components that show server-returned safe messages. */
export function displayError(error: unknown, fallback = UNRECOGNIZED_MESSAGE): string {
  if (typeof error === "string" && error.trim() !== "") return error;
  const message = messageActionErrorMessage(error);
  return message === UNRECOGNIZED_MESSAGE ? fallback : message;
}
