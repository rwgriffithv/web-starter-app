# Speech Demo and Administration

Phase 4 exposes the shared speech client to signed-in app users and gives
admins live management controls. The speech service owns recognition,
synthesis, the capability contract, settings definitions, and phrase grammar;
this app owns only the browser integration, formatting, and admin proxies.

## Browser surfaces

| Route | Access | Purpose |
|---|---|---|
| `/demo/speech` | Any signed-in user | Dictation, text to speech, and ASR-only voice interrupt. |
| `/admin/speech` | Admin layout guard | Read/save service settings and manage phrase profiles. |
| `POST /api/speech/capability` | Signed-in session | Mint short-lived speech capabilities for the shared client. |

The demo loads the deployment-served client script from
`/speech/client/v1/speech-client.js` with `next/script`
(`strategy="afterInteractive"`). It does not vendor, fork, or rebundle the
client or its sibling capture worklet. The script is loaded only after sign-in
and only when `SPEECH_SERVICE_URL` is configured.

### Demo behavior

- **Dictation** shows raw partials. Each finalized segment is sanitized,
  sentence-cased when the ASR model emitted all caps, has a trailing spoken
  punctuation command converted (`comma`, `period`, `question mark`, and
  friends), and is appended after one boundary space. A trailing line-break
  command (`enter`, `new line`, `newline`, or `line break`) appends a newline;
  commands are recognized only at the end of a segment, so ordinary phrases
  such as “enter the room” are preserved. Formatting is app-owned in
  `src/lib/speech-format.ts`; the speech service returns raw ASR text. The field
  is editable and capped at 5000 Unicode code points; an overflowing segment is
  left out and reported rather than truncating the existing text.
- **Text to speech** accepts up to 1000 characters, speaks through the shared
  client, can stop playback, and maps expected aborts/interrupts to silence
  instead of an error. Line breaks, control characters, and repeated whitespace
  are collapsed to one space before synthesis because the speech service
  intentionally rejects control characters and Unicode line separators.
  Known rejections (`invalid_text`, `too_large`, `tts_busy`,
  `tts_request_limit`) show a specific message; other failures stay generic.
- **Voice interrupt** is enabled only when the app has an active profile that
  the BFF could verify. The admin selects it in `/admin/speech`; the selection
  is stored in the app database and read per capability request. While TTS is
  speaking, a configured phrase from the active profile stops playback through
  the client's ASR-only path. There is no keyword spotting, v2 protocol, PCM
  fallback, or browser speech fallback.
- The demo stops recognition when the page becomes hidden and on unmount. It
  does not store or log transcripts, TTS text, or audio.

## Capability boundary

`POST /api/speech/capability`:

1. Requires the app session cookie and validates the current user before any
   configuration branch.
2. Rejects a cross-origin `Origin` with `403` and logs only the sanitized
   origin diagnostic.
3. Returns `{ modes: [] }` when speech is not configured.
4. Reads `speech_interrupt_profile` from `site_config`; an absent, empty, or
   invalid selection omits interrupt. The app runtime never reads
   `SPEECH_INTERRUPT_PROFILE`.
5. Verifies the active profile with a bounded 2-second management read. Missing,
   disabled, unreadable, or database-error profiles omit interrupt so STT/TTS
   keep working.
6. Mints STT and TTS in parallel (8-second bound), then interrupt only after the
   profile check passes, using a per-request profile snapshot.

Required mint failures fail closed with
`{ error: "speech_capability_failed" }`; status precedence is 401, then 429,
then transport/5xx as 503, otherwise 502. An interrupt-only failure is soft and
still returns STT/TTS. Every response, including errors, sets
`Cache-Control: no-store`.

The response contains only the short-lived capabilities:

```json
{
  "stt": { "token": "...", "expiresAt": 1760000000, "maxSessionSeconds": 600 },
  "interrupt": { "token": "...", "expiresAt": 1760000000, "phraseProfile": "interrupt", "maxSessionSeconds": 600 },
  "tts": { "token": "...", "expiresAt": 1760000000, "maxChars": 1000, "maxRequests": 100 },
  "modes": ["stt", "interrupt"]
}
```

`modes` is recognition-only. `tts` appears only as a capability object, never as
a mode. The capability response never includes the management token value, the
auth session token, raw management bodies, or phrase settings; the admin page
shows service settings by design through its server-rendered form.

The speech management client lives in `src/lib/speech-contract.ts`; the
app-owned active selection lives in `src/lib/speech-active-profile.ts`. Server
components, the BFF, the seed, and tests may import them; client components
import types only. A source-boundary test scans every `"use client"` file for runtime
imports, management helper calls, and `SPEECH_API_TOKEN`. The G4 host check
also grepped the built static assets for the configured token value.

## Admin behavior

`/admin/speech` runs inside the existing admin layout and re-checks `isAdmin()`
in each Server Action. Reads are bounded and independent: if settings or
profiles fail, that section shows an unavailable message instead of failing the
page.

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
- An **Active profile** selector lists **None** plus every profile and writes
  the app-owned selection. The current selection remains visible when missing
  or disabled, so it is never silently replaced by **None**. New sessions and
  recognition reconnects use the new selection without restarting the app or
  the speech service; existing sessions keep the profile and phrases they
  pinned at session start.
- The page reports whether the active profile is unset, invalid, missing,
  disabled, enabled, or unknown because the list could not be read. When it is
  unusable, the warning says new demo starts omit interrupt while dictation and
  TTS continue.
- Writes are last-write-wins. A timed-out write may still have been applied, so
  the page tells admins to refresh before retrying.

## Configuration

| Owner | Variable | Effect |
|---|---|---|
| App | `SPEECH_SERVICE_URL` | Enables speech on the demo/BFF; unset returns a disabled state. |
| App | `SPEECH_API_TOKEN` | Server-only management credential for the profile check and admin reads/writes. |
| Seed | `SPEECH_INTERRUPT_PROFILE` | Optional first-boot active profile in `.env.seed`. It is written only when `site_config.speech_interrupt_profile` is absent; existing selections, including an admin **None**, are never rewritten. The app runtime does not read it. |

An empty `speech_interrupt_profile` value is the admin's explicit **None**: it
disables interrupt for new sessions and prevents a later seed from re-enabling
it. Deleting the key manually is unsupported; use the admin selector.

Browser audio connects directly to `/speech/recognition` and `/speech/synthesis`
with capabilities minted by the app. The app does not proxy audio, and Caddy
does not expose the speech management API or health endpoint.

## Local development and E2E

Plain `next dev` has no `/speech/*` proxy, so the demo page shows a deployment
note and the shared client will fail to load; real audio verification uses the
Docker/Caddy stack. This is intentional: there is no WebSocket dev proxy.

`npm run test:e2e` starts a disposable stack under `.cache/e2e` with auth,
media, Next.js, and a test-only speech **management** fixture. The fixture
serves the settings and phrase-profile contract from memory and deliberately
does not serve the browser client, recognition, or synthesis. The suite covers:

- signed-out demo/admin gates and unauthenticated `401` with `no-store`;
- signed-in capability success, recognition-only modes, foreign-origin `403`,
  and no management token in HTML or responses;
- active-profile switching and explicit **None** changing the capability with no
  restart, and the current missing/disabled selection remaining in the selector;
- interrupt omitted while the active profile is disabled, deleted, or missing,
  with STT/TTS preserved, then restored;
- settings grouping/save/persistence and cross-field rejection;
- phrase-profile create, row ordering, presets, counts, disable with zero
  phrases, re-enable validation, and delete;
- guest redirect from `/admin/speech`;
- the demo page's graceful shared-client load notice.

The fixture is pinned to the app's strict guards by
`e2e/support/fake-speech.test.ts`. The real speech service remains the authority.

## G4 host verification

Automated E2E does not cover the real client, microphone, AEC, WSS, audio
playback, Caddy, or the real speech models. The operator completed this
checklist on 2026-12-15, so G4 passed. Retain the checklist for future host
runs. The post-G4 demo fixes were redeployed and host-retested on 2026-12-16.

1. Deploy the release speech image with all three purposes registered, an
   enabled `interrupt` profile, and a speech config backup. Either seed
   `SPEECH_INTERRUPT_PROFILE=interrupt` in `.env.seed` for a fresh app database
   or leave it empty and select the profile after deploy.
2. Confirm `/speech/api/v1/*` and `/speech/healthz` return `404` through Caddy,
   while the client script and worklet return `200`.
3. Confirm the capability response is `no-store`, contains Unix-second
   expiries, recognition-only modes, and no management token. The verifier reads
   the active profile from `site_config.speech_interrupt_profile` in the running
   app database, not from the environment.
4. In desktop Chrome, verify the client and worklet load, microphone permission,
   partial/final dictation and formatting, TTS play/stop, and phrase interrupt
   during playback (playback stops and recognition returns to STT).
5. Verify denial of microphone permission leaves TTS usable where Opus playback
   is supported.
6. Change `tts_speed` reversibly, reload, submit an invalid value, and confirm
   rejection. Create/edit/disable/re-enable/delete a temporary profile, and
   confirm the row editor, ordering, presets, and counts persist.
7. Select a different active profile in `/admin/speech`; without restarting the
   app or speech service, start a new session and confirm the new profile is
   used. Select **None**, confirm interrupt is omitted with a notice while
   STT/TTS work, then restore the profile.
8. Disable or delete the active profile and start a new session: interrupt is
   omitted with a notice while STT/TTS work. Restore it and confirm interrupt
   returns. Confirm an existing session keeps its pinned profile and phrases
   across a switch and phrase edit.
9. Grep the built client assets for the configured management token and confirm
   it is absent.
