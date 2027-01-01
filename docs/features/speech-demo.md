# Speech Demo and Administration

The speech demo exposes the shared speech client to signed-in app users and
gives admins live management controls. The speech service owns recognition,
synthesis, the capability contract, settings definitions, phrase grammar, and
detection-only phrase matching on finalized text; this app owns only the
browser integration, formatting, capability routing, and admin proxies.

## Browser surfaces

| Route                         | Access             | Purpose                                                                                                           |
| ----------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `/features/speech`            | Any signed-in user | Dictation, text to speech, phrase detection, and ASR-only voice interrupt.                                        |
| `/admin/speech`               | Admin layout guard | Read/save service settings and manage phrase profiles.                                                            |
| `POST /api/speech/capability` | Signed-in session  | Mint short-lived speech capabilities for the shared client, including an optional request-scoped phrases profile. |

The demo loads the deployment-served client script from
`/speech/client/v1/speech-client.js` with an idempotent Vue loader
(`client/src/features/speech/`): it reuses an already-loaded script across
remounts/navigation, loads only after sign-in and only when
`SPEECH_SERVICE_URL` is configured, and exposes a retryable load-failure state
(“The speech client could not be loaded”) without issuing a request when signed
out. It does not vendor, fork, or rebundle the client or its sibling capture
worklet.

### Demo behavior

- **Dictation** shows raw partials. Each finalized segment is sanitized,
  sentence-cased when the ASR model emitted all caps, has a trailing spoken
  punctuation command converted (`comma`, `period`, `question mark`, and
  friends), and is appended after one boundary space. A trailing line-break
  command (`enter`, `new line`, `newline`, or `line break`) appends a newline;
  commands are recognized only at the end of a segment, so ordinary phrases
  such as “enter the room” are preserved. Formatting is app-owned in
  `client/src/lib/speech-format.ts`; the speech service returns raw ASR text. The field
  is editable and capped at 5000 Unicode code points; an overflowing segment is
  left out and reported rather than truncating the existing text.
- **Text to speech** accepts up to 1000 characters, speaks through the shared
  client, can stop playback, and maps expected aborts/interrupts to silence
  instead of an error. Line breaks, control characters, and repeated whitespace
  are collapsed to one space before synthesis because the speech service
  intentionally rejects control characters and Unicode line separators.
  Known rejections (`invalid_text`, `too_large`, `tts_busy`,
  `tts_request_limit`) show a specific message; other failures stay generic.
- **Phrase detection** is off by default. A **Phrase profile** selector beside
  the **Start speech** control lists enabled profiles from the server as IDs and
  labels only (never phrase arrays or the management token), starts at **None**,
  and sends `phrases` configuration only after the user chooses a profile. The
  selection applies to the speech session started by **Start speech**; changing
  it stops and recreates the speech controller. In `phrases` mode finalized
  non-empty text is matched against the
  selected profile; the first configured match emits one `phrase` event after
  its `final` without changing the raw transcript text. The demo shows the
  latest matched phrase and a notice when the requested profile is unavailable.
  There is no app-wide phrases profile, default, or fallback to the interrupt
  profile; profile selection is per request and does not authorize app
  actions. Selecting a profile in the demo does not enable voice interrupt.
- **Voice interrupt** is enabled only when the app has an active interrupt
  profile that the BFF could verify. On a fresh app database the one-shot seed
  ensures a default enabled `interrupt` profile (label `Interrupt`, phrases
  `stop` and `cancel`), creating it through the speech management API only if
  missing, and selects it when the app database has no selection yet. Existing
  profiles are never rewritten; admins edit profiles and select the active
  interrupt profile (or **None**) in `/admin/speech`. The selection is stored in
  the app database and read per capability request.
  While TTS is speaking, a configured phrase from the active profile stops
  playback through the client's ASR-only path. Interrupt and phrases profiles
  may differ on one connection. There is no keyword spotting, v2 protocol, PCM
  fallback, or browser speech fallback.
- The demo stops recognition when the page becomes hidden and on unmount. It
  does not store or log transcripts, TTS text, or audio.

## Capability boundary

`POST /api/speech/capability`:

1. Requires the app session cookie and validates the current user before any
   configuration or request-body branch.
2. Rejects a cross-origin `Origin` with `403` and logs only the sanitized
   origin diagnostic.
3. Validates the optional request body before the configuration branch: at most
   1024 raw bytes; zero bytes/absent or `{}` means no phrases request; any
   non-empty body requires media type `application/json` (parameters allowed)
   and a single valid `{ "phrasesProfile": "<profile-id>" }` field. Unknown or
   duplicate top-level keys, non-strings, empty/whitespace-padded IDs, invalid
   grammar, oversize bodies, bad JSON, or wrong media type return
   `400 { "error": "invalid_request" }` and mint nothing. The ID is not trimmed.
4. Returns `{ modes: [] }` for a valid request when speech is not configured.
5. Reads `speech_interrupt_profile` from `site_config`; an absent, empty, or
   invalid selection omits interrupt. The app runtime never reads
   `SPEECH_INTERRUPT_PROFILE`.
6. Runs four bounded tasks concurrently: STT mint, TTS mint, interrupt
   verify→mint from the app-wide active profile (bounded 2-second profile read,
   8-second mint bound), and—only when requested—phrases verify→mint for the
   requested profile. Each optional capability pins the verified profile ID in
   its `phrase_profile` claim. Interrupt and phrases are independent and may use
   different profiles.
7. Required STT/TTS mint failure fails closed; optional interrupt/phrases
   verification or mint failures are soft and omit only that capability. A
   requested phrases profile that is missing, disabled, unverifiable, or fails
   to mint is never substituted with another profile and does not return a
   server error. Logs contain only the operation and status, never profile IDs,
   phrase arrays, raw management bodies, or tokens.

Required mint failures fail closed with
`{ error: "speech_capability_failed" }`; status precedence is 401, then 429,
then transport/5xx as 503, otherwise 502. Auth-outage gates return plain
`503 {"error":"auth_unavailable"}` (unauthenticated remains plain
`401 {"error":"unauthorized"}`) before any capability minting; `GET
/api/site/speech` uses the standard envelope with the same status/codes. Every
response, including errors, sets `Cache-Control: no-store`.

The response contains only the short-lived capabilities:

```json
{
  "stt": { "token": "...", "expiresAt": 1760000000, "maxSessionSeconds": 600 },
  "interrupt": {
    "token": "...",
    "expiresAt": 1760000000,
    "phraseProfile": "interrupt",
    "maxSessionSeconds": 600
  },
  "phrases": {
    "token": "...",
    "expiresAt": 1760000000,
    "phraseProfile": "commands",
    "maxSessionSeconds": 600
  },
  "tts": { "token": "...", "expiresAt": 1760000000, "maxChars": 1000, "maxRequests": 100 },
  "modes": ["stt", "interrupt", "phrases"]
}
```

`interrupt` and `phrases` are independently optional; `phrases` is present only
when requested and verified/minted, and its `phraseProfile` equals the requested
ID. `modes` is recognition-only in canonical order `stt`, `interrupt`,
`phrases` subset. `tts` appears only as a capability object, never as a mode.
The capability response never includes the management token value, the auth
session token, raw management bodies, profile labels, phrase arrays, or phrase
settings; the admin view shows service settings through the admin API by
design. The separate recognition `phrase` event intentionally carries only the
single matched configured phrase.

The speech management client lives in `server/internal/clients/speech.go`;
`server/internal/speech/` owns active-profile parsing and phrase-profile input
normalization; and the app-owned active selection lives in
`server/internal/store/` (`site_config`).
The browser feature calls only `/api/speech/*` and `/api/admin/speech/*`
through `client/src/api/client.ts`; it never references `SPEECH_API_TOKEN` or service
management responses. Oxlint boundary rules and the client-safe module split
prevent management code/secrets from entering `client/src/`. The G4 host check also
grepped the built static assets for the configured token value.

## Admin behavior

`/admin/speech` runs inside the admin shell; every admin API route re-checks
the admin role server-side. Reads are bounded and independent: if settings or
profiles fail, that section shows an unavailable message instead of failing the
page. The Vue view is `client/src/features/speech/views/AdminSpeechView.vue`.

- Settings render from the service's definitions, grouped as interrupt
  detection, recognition and sessions, text to speech, and Other. Each field
  shows its range and default. Saves are last-write-wins and apply to new
  sessions; the service rejects out-of-range values and cross-field
  combinations with a generic error.
- Phrase profiles can be created, edited, enabled/disabled, and deleted. The
  editor exposes one row per phrase with add, remove, and up/down ordering,
  non-empty (`n/32`) and per-phrase (`n/64`) counts, full-phrase help,
  suggested phrases, and an advisory duplicate hint. Multi-word phrases match as
  a consecutive whole-word sequence; detection is OR and the first configured
  match wins. The service normalizes hyphens to spaces and owns the phrase
  grammar. Disabled drafts may be saved with zero phrases; enabling requires at
  least one, rejected at the app boundary.
- An **Active interrupt profile** selector lists **None** plus every profile and
  writes the app-owned selection. It applies to interrupt only; phrase-detection
  profiles are requested per feature/page through the capability endpoint and
  are not globally selected, so there is no phrases selector on the admin page.
  The current selection remains visible when missing or disabled, so it is
  never silently replaced by **None**. New sessions and recognition reconnects
  use the new selection without restarting the app or the speech service;
  existing sessions keep the profile snapshots they pinned at session start.
- The page reports whether the active interrupt profile is unset, invalid,
  missing, disabled, enabled, or unknown because the list could not be read.
  When it is unusable, the warning says new demo starts omit interrupt while
  dictation, TTS, and requested phrase detection continue.
- Writes are last-write-wins. A timed-out write may still have been applied, so
  the page tells admins to refresh before retrying.

## Configuration

| Owner | Variable                   | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| App   | `SPEECH_SERVICE_URL`       | Enables speech on the demo/BFF; unset returns a disabled state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| App   | `SPEECH_API_TOKEN`         | Server-only management credential for profile checks and admin reads/writes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Seed  | `SPEECH_INTERRUPT_PROFILE` | Optional first-boot active **interrupt** profile override in `.env.seed`. When unset or empty (or `interrupt`), the seed targets the default `interrupt` profile (label `Interrupt`, enabled, phrases `stop` and `cancel`), creating it through the speech management API only if missing and without rewriting an existing profile. An explicit different ID must name an already-existing, enabled profile; invalid, missing, or disabled targets fail the seed and write nothing. The selection is written only when `site_config.speech_interrupt_profile` is absent; existing selections, including an admin **None**, stop profile creation and are never rewritten. The app runtime does not read it. |

An empty `speech_interrupt_profile` value is the admin's explicit **None** for
interrupt: it disables interrupt for new sessions and prevents a later seed
from re-enabling it. Deleting the key manually is unsupported; use the admin
selector. There is no app-wide phrases profile, default, environment variable,
or `site_config` key; features request a profile per capability request.

Browser audio connects directly to `/speech/recognition` and `/speech/synthesis`
with capabilities minted by the app. The app does not proxy audio, and Caddy
does not expose the speech management API or health endpoint.

## Local development and E2E

Plain `npm run dev` does not start or proxy speech, so the demo page shows a
deployment note and the shared client will fail to load; real audio verification
uses the Docker/Caddy stack or the E2E stack. This is intentional: there is no
WebSocket dev proxy.

`npm run test:e2e` starts a disposable stack under `.cache/e2e` with the Go app
server, auth, media, message, Vite, and a test-only speech fixture. The fixture
serves the management contract/settings/phrase-profile routes plus a scripted
recognition WebSocket for protocol-level tests; it deliberately does not serve
the browser client or synthesis. It pre-creates an enabled `commands` profile;
the strict app seed creates and selects the default `interrupt` profile. The
suite covers:

- signed-out demo/admin gates and unauthenticated `401` with `no-store`;
- signed-in capability success with no request body omitting `phrases`,
  request-scoped `phrases` capability minting with a different profile from
  interrupt, strict request-body/missing-profile/disabled-profile soft-fail
  handling with no substitution, recognition-only canonical modes, foreign-origin
  `403`, and no management token or phrase arrays in HTML/responses;
- active-profile switching and explicit **None** changing interrupt (and
  phrases requests still minting independently), and the current
  missing/disabled selection remaining in the selector;
- interrupt omitted while the active profile is disabled, deleted, or missing,
  with STT/TTS preserved, then restored;
- settings grouping/save/persistence and cross-field rejection;
- phrase-profile create, row ordering, presets, counts, disable with zero
  phrases, re-enable validation, and delete;
- guest redirect from `/admin/speech` (client guard) and server-side 401/403;
- demo phrase-profile selector listing enabled IDs/labels, starting at None,
  without phrase arrays in HTML, and the graceful shared-client load notice;
- a phrases capability connecting to the speech fixture and receiving `final`
  then `phrase` with matching profile/audio timing and unchanged final text.

The fixture and its scripted events are pinned to the app's strict guards by
`e2e/support/fake-speech.test.ts`. The real speech service remains the authority.

## G4 host verification

Automated E2E does not cover the real client, microphone, AEC, WSS, audio
playback, Caddy, or the real speech models. Operator host verification runs
the checklist below on the current stack.

1. Build and deploy with `./deploy.sh` (auth/media/speech/message healthy →
   seed → app); reload any open tabs. On a fresh deployment confirm the seed
   created and selected the default enabled `interrupt` profile (`Interrupt`,
   `stop`, `cancel`) in `/admin/speech`, and that voice interrupt is active
   without manual profile setup. Create/verify another enabled phrase profile
   (for example `commands` = `next step`) for the request-scoped phrases demo;
   confirm profile edits, deletion, active-profile changes, and **None** persist
   across redeploy without seed rewrite or resurrection.
2. Sign in and open `/features/speech`. Confirm the profile selector lists enabled
   profiles (IDs/labels only) and request logs show no management token or
   phrase arrays in the browser.
3. With the selector at **None**, confirm the capability request has no phrases
   body, the response has no `phrases` field or `phrases` mode, and STT/TTS/
   interrupt work.
4. Select `commands`; confirm the capability request sends
   `{ "phrasesProfile": "commands" }`, the response includes `phrases` with
   `phraseProfile: "commands"` and `modes` includes `phrases`, while interrupt
   still uses the active `interrupt` profile. Requesting a missing/disabled
   profile omits only `phrases` (no substitution), preserves STT/TTS/interrupt,
   and shows the demo notice.
5. Dictate a phrase from `commands`; confirm one `final` event is followed by
   at most one `phrase` event with the phrases profile, correct phrase/id, and
   the preceding final's `audioMs`; raw text is unchanged and a non-matching
   final emits no phrase event. Confirm partial or cross-segment text does not
   match.
6. Start TTS with interrupt enabled; confirm the client switches to interrupt
   mode using the interrupt profile (ready reflects it) and returns to phrases
   using the phrases profile after speaking stops. Different profiles must not
   conflict.
7. Change/disable the interrupt active profile; confirm interrupt is omitted or
   changed while the requested phrases capability still works. Change the
   `commands` profile phrases; confirm existing sessions keep their pinned
   snapshots and new sessions use the edit.
8. Confirm the capability response is `no-store`, contains Unix-second
   expiries and recognition-only canonical modes, and includes no management
   token, auth session token, labels, or phrase arrays. Confirm
   `/speech/api/v1/*` and `/speech/healthz` remain `404` through Caddy while
   the client script/worklet return `200`.
9. Run the baseline checks for microphone permission, TTS playback/stop,
   settings/profile editor CRUD, guest redirect, and absence of the
   management token in built assets.
