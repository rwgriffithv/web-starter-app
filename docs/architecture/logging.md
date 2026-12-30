# App Server Logging

- **Date:** 2026-12-29
- **Scope:** The parent-owned Go `app-server` logging contract.
- **Normative standard:** [`agent-dev-env/rules/logging-standards.md`](../../agent-dev-env/rules/logging-standards.md).
  This document applies that standard to `server/` and records concrete event
  names and field conventions. Toolkit and remote-dev service events are owned by
  [`web-deploy-env/docs/service-logging.md`](../../web-deploy-env/docs/service-logging.md).

## Output and Configuration

- `app-server serve` writes one JSON object per event to stdout using Go
  `log/slog` (`slog.NewJSONHandler`). It never writes or rotates its own files;
  Compose `json-file` logging owns collection and retention.
- `LOG_LEVEL` is optional, defaults to `info`, and is validated at the
  configuration boundary before runtime state starts. Values are trimmed,
  compared case-insensitively, and limited to `debug`, `info`, `warn`, and
  `error`; invalid values fail startup. The key is documented in
  [`.env.example`](../../.env.example) and is supplied through `.env.app` or a
  shell override. Compose forwards `.env.app` unchanged, and the local dev
  runner passes the app-owned key to the app server only.
- Configuration errors that occur before the logger exists are written to
  stderr with the `app-server:` prefix and a non-zero exit. The `seed` and
  `healthcheck` CLI modes keep plain-text diagnostics instead of structured
  service logs: seed progress lines go to stdout, while seed warnings, seed
  failures, and healthcheck failures go to stderr. These CLI modes do not honor
  `LOG_LEVEL` or emit JSON log entries.
- Routine requests, health/readiness probes, and expected client or domain
  failures emit no generic access or completion log entry.

## Concrete Events

| Event `msg`                              | Level | Fields                                               | When                                                                                                                         |
| ---------------------------------------- | ----- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `app server listening`                   | info  | `addr`                                               | Server socket startup.                                                                                                       |
| `shutting down`                          | info  | `signal`                                             | Graceful shutdown requested.                                                                                                 |
| `failed to start`                        | error | `err`                                                | Store initialization fails after config validation.                                                                          |
| `server failed`                          | error | `err`                                                | HTTP server exits unexpectedly.                                                                                              |
| `shutdown failed`                        | error | `err`                                                | Graceful shutdown returns an error.                                                                                          |
| `rejected cross-origin request`          | warn  | `method`, `path`, `origin`, `host`, `forwarded_host` | Same-origin middleware rejects an unsafe cross-origin request.                                                               |
| `session lookup failed`                  | warn  | `status` for a service error, otherwise `err`        | Session resolution cannot reach or parse the auth response (not logged for auth `401` or client cancellation).               |
| `media upload deadline extension failed` | warn  | `direction` (`read`/`write`), `err`                  | `http.ResponseController` fails to extend a media upload deadline (other than `http.ErrNotSupported`).                       |
| `app maintenance task failed`            | warn  | `task` (`prepared_sends`), `code`                    | Bounded prepared-send maintenance tick fails once per failure streak; reset on success, suppressed on shutdown cancellation. |

Prepared-send GC cleanup is owned by message-server's coordinator; safe GC
events are in
[`service-logging.md`](../../web-deploy-env/docs/service-logging.md). No user,
group, or message content appears in these fields.

The middleware `origin`, `host`, and `forwarded_host` values are control-character
sanitized and length-clamped; `path` omits the query string. Cookies, bodies,
authorization values, tokens, and query strings are never logged.

Degradation and outcome warnings in the HTTP layer use stable message strings
(such as media, speech, admin, and message-service failures) with `operation`,
`purpose`, and `status` attributes where applicable. Safe media outcome codes
use the `code` field (`asset_mismatch`, `visibility_mismatch`,
`unsupported_background_kind`, `background_view_unavailable`) rather than
`err`. Use `err` only for underlying error values, and keep all attributes free
of user content, profile labels/IDs, message text, transcripts, uploaded media,
SMTP credentials, session tokens, and management tokens.

## Verification

- `server/internal/config/config_test.go` covers default, mixed-case, and
  invalid `LOG_LEVEL` handling.
- `server/cmd/app-server/main_test.go` verifies JSON output, level filtering,
  and `err`/`code` field names.
- `server/internal/http/logging_test.go` injects a captured logger to verify
  silent routine/health requests, cross-origin field sanitization without body
  or query markers, `err`/`status` session-failure fields, and absence of
  cookie markers from logs.
- New log events follow the shared rule's field and privacy tests; capture an
  injected logger rather than asserting process stdout/stderr.
