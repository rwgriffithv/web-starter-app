# Client Assets: Parent Application Boundaries

The general ownership, security, and serving rules for browser client assets
are owned by [`go.md`](../agent-dev-env/rules/go.md) §6 and
applied per service in
[`web-deploy-env/docs/client-assets.md`](../web-deploy-env/docs/client-assets.md).
This file records only where this project's assets live and how they are
served.

## Application UI

- The SPA is TypeScript under `client/src/`, built by Vite into the mapped root `dist/`. The production
  Caddy image bakes it at `/srv/app`; there is no separate client bundle owned
  by a Go service.
- Parent route policy in `Caddyfile.app` serves hashed `/assets/*` immutably
  only when the file exists and returns `404` for missing assets. Do not add a
  Node or bundler step to a Go service for a service-owned client.

## Service-owned clients

- The speech browser client is owned by `web-deploy-env/services/speech-server` and
  served at `/speech/client/v1/`. This app loads that route through the
  same-origin reverse proxy; it does not vendor, fork, or re-bundle the client.
  The client's source, caching, and codec contract live in
  [`web-deploy-env/services/speech-server/clientassets/README.md`](../web-deploy-env/services/speech-server/clientassets/README.md).
- Other service-owned browser assets, if any, follow the same rules: the owning
  Go service embeds and serves the asset from its versioned public route, and
  consumers link to that route.

## Adding an asset

Follow the decision test in
[`web-deploy-env/docs/client-assets.md`](../web-deploy-env/docs/client-assets.md).
Anything with routing, reusable components, or client-side domain state belongs
in this TypeScript application rather than a plain-JS service asset.
