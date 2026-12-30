# Vue 3 + Vite Application Standards

This project is a Vue 3 + Vite single-page application backed by an app-owned
Go HTTP server in `server/`. All code follows the shared TypeScript/Vue
conventions in `agent-dev-env/rules/typescript-standards.md` and
`agent-dev-env/rules/vue-standards.md`; this file defines only the parent-app
layout and boundaries.

## 1. Application Layout

- `src/app/` owns the shell (`App.vue`, `main.ts`), router, and global styles
  (`tokens.css`, `base.css`, `index.css`).
- `src/app/router.ts` owns the route table and route metadata (title, guards);
  `src/routes.ts` declares the shared `RouteMeta` types.
- `src/features/<domain>/` owns a domain end to end: `api.ts`, `store.ts`,
  `types.ts`, `views/`, `components/`, and domain composables/helpers.
- `src/features/<domain>/api.ts` is the domain's only HTTP boundary and calls
  `src/api/client.ts` (the media background upload XHR exception is documented
  in §3); no component may call `fetch` or `XMLHttpRequest` directly.
- `src/components/layout/` and `src/components/ui/` hold shared presentational
  components. Shared pure helpers live in `src/lib/`.
- Cross-feature imports go through shared `src/lib/` or `src/components/`; do
  not reach into another feature's views or private state.

## 2. Vue & State Conventions

- Use `<script setup lang="ts">` with explicit imports; no auto-import plugins.
- Keep views thin: fetch through the feature API, coordinate state in the
  feature store or local composables, and keep reusable logic in pure modules.
- Follow [`vue-standards.md` §4](../agent-dev-env/rules/vue-standards.md#4-state-management)
  for the Pinia vs local/props/provide-inject/storage decision criteria.
- Cross-route API-backed state lives in feature setup stores:
  `src/features/auth/store.ts` (`useAuthStore`),
  `src/features/site/store.ts` (`useSiteStore`),
  `src/features/media/store.ts` (`useAdminBackgroundStore`), and
  `src/features/messages/store.ts` (`useMessagesLayoutStore`). Do not add ad hoc
  reactive singletons or fallback composables for shared domain state.
- Keep route page data, form drafts/validation/actions, uploads and progress,
  media derivative polling, speech controllers/streaming, message drafts
  (`src/lib/message-drafts.ts`), and sidebar/drawer UI state component-local or
  in explicit storage helpers. Do not persist browser-only E2EE keys/backups in
  Pinia.
- Router guards are centralized in `src/app/router.ts`. Only `/admin/**`
  redirects unauthenticated/non-admin users to `/login`; `/login` redirects
  admins only; `/messages/**` and `/features/speech` render signed-out states.
  Client guards are UX only; the Go API enforces authorization.
- Preserve accessible names, focus handling, reduced-motion behavior, and the
  shared design tokens. Put component styles in the SFC; keep global CSS in
  `src/app/styles/`.

## 3. API Boundary

- The Go server in `server/` owns session cookie mediation, CSRF checks,
  role checks, SQLite app state, service-token calls, capability minting, and
  message crypto/seed. Never move server secrets or privileged service calls
  into `src/`.
- All browser API calls go through `src/api/client.ts`:
  `Cache-Control: no-store`, structured envelope parsing, and error
  normalization live there. Exception: the streaming media background upload
  in `src/features/media/api.ts` uses `XMLHttpRequest` because `fetch` has no
  upload-progress events; it stays in the feature API module, and views and
  components never open transport directly.
- Action-derived routes use the standard `{ success, data?, error? }` envelope.
  Preserved routes keep their documented response shapes; see
  `docs/architecture/api-parity-inventory.md` for the owner list.
- State-changing requests are same-origin checked by the Go server. Browser
  code must not add custom identity/forwarding headers or rely on client-side
  identity claims.

## 4. Server Conventions

- Handlers in `server/internal/http/` stay thin and return structured JSON
  errors with `Cache-Control: no-store`. Domain logic lives in pure Go packages
  (`server/internal/store`, `server/internal/auth`, `server/internal/media`,
  `server/internal/speech`, `server/internal/messages`,
  `server/internal/clients`).
- SQLite access is confined to `server/internal/store/`; schema is owned by
  `server/internal/store/schema.sql` and applied current-shape at startup with
  no migration or version-compatibility logic.
- Service clients live in `server/internal/clients/`; never expose management
  tokens to the browser. Validate all external payloads at the boundary.
- The long-running app server never loads `.env.seed` or seed credentials. The
  one-shot `app-server seed` command owns first-account and contract
  initialization.

## 5. Testing

- Vue/TypeScript unit and component tests use Vitest + Vue Test Utils and live
  beside the code as `*.test.ts` / `*.test.vue`.
- Go tests use table-driven `testing` and cover HTTP contracts, store/crypto
  behavior, and seed orchestration.
- Playwright E2E specs in `e2e/` use the disposable `.cache/e2e` stack runner
  and shared helpers; keep user-facing flows and accessible selectors.
