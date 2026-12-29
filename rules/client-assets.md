# Client Assets: JavaScript vs TypeScript and Serving Ownership

This project follows the shared static-asset and TypeScript boundaries in
`agent-dev-env/rules/go-standards.md` §6 and
`agent-dev-env/rules/typescript-standards.md`. This file records how those
rules apply here.

## Language choice

- **TypeScript** is the default for application UI and shared UI logic: Vue
  single-file components, feature API/store modules, router guards, shared
  components, and anything with nontrivial client-side state or a build
  pipeline. Keep it inside the Vite application that owns the UI.
- **Plain browser JavaScript** is permitted only for a narrow, service-owned
  client asset: a small, dependency-free browser surface for one Go service's
  endpoints (the speech client; the remote-dev terminal and voice assets). It
  must be strict-mode IIFE JavaScript with no framework, no build step, one
  explicit global namespace, and tests for its pure helpers.
- If a plain-JS asset grows routing, reusable components, client-side domain
  state, or needs type checking or a bundler, move it into the TypeScript
  application rather than expanding the exception.

## Ownership and serving

- The **owning Go service** owns the source, embeds it in its binary, and
  serves it same-origin from a **versioned public route**. Source is the
  deployed artifact; there is no generated `dist/` tree and no CDN fetch.
- **Consumers link, do not copy.** Applications load the owning service's
  versioned route through the same-origin reverse proxy. They do not vendor,
  fork, or re-bundle a service-owned client, and the owning service does not
  host application UI.
- **App UI stays in the app.** Vite builds the SPA's TypeScript assets into
  `dist/`, which the production Caddy image bakes at `/srv/app`; do not add a
  Node or bundler step to a Go service for a small buildless asset. Shared
  parent route policy (`Caddyfile.app`) serves hashed `/assets/*` immutably only
  when the file exists and returns 404 for missing assets.
- Versioned routes may be cached immutably only when the URL changes with the
  asset bytes (a content hash or a per-deploy version query). A route version
  that names the API contract is not a content version: serve it with
  `Cache-Control: no-cache` and an `ETag` so a contract change is not masked by
  a stale browser or edge copy. Keep authorization on the server endpoints; the
  browser only holds short-lived capabilities and never a management token or
  secret.

## Speech client

The shared speech client is a plain-JS IIFE plus an AudioWorklet owned by
`web-deploy-env/speech-server`, embedded in the speech binary, and served at
`/speech/client/v1/`. Remote-dev and the parent app load it from that route;
other consumers do the same.

- **Opus only.** The client uses WebCodecs Opus for recognition capture and TTS
  playback. There is no PCM16 client path and no fallback to browser
  `SpeechRecognition` or `speechSynthesis`.
- If required Opus encode/decode support is unavailable, the controller
  disables speech with a notice instead of falling back. It never silently
  changes codec or transport.
