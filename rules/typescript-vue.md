# Vue 3 + Vite Application Standards

This project is a Vue 3 + Vite single-page application backed by an app-owned
Go HTTP server in `server/`. Shared conventions are owned by
[`typescript.md`](../agent-dev-env/rules/typescript.md),
[`vue.md`](../agent-dev-env/rules/vue.md),
[`css.md`](../agent-dev-env/rules/css.md), and
[`go.md`](../agent-dev-env/rules/go.md); this file records
only the parent application's layout, boundaries, and concrete ownership
decisions.

## 1. Application Layout

- `client/` owns the SPA: `index.html`, `public/`, `src/`, and the Vite,
  Vitest, and TypeScript configuration files. The root `package.json`/lockfile
  remains the cross-cutting toolchain manifest and command entry point; Vite
  builds into the repository-root mapped `dist/`.
- `client/src/app/` owns the shell (`App.vue`, `main.ts`), the router, and global
  stylesheets (`client/src/app/styles/`).
- `client/src/app/router.ts` owns the route table and route metadata (title, guards);
  `client/src/routes.ts` declares the shared `RouteMeta` types.
- `client/src/features/<domain>/` owns a domain end to end: `api.ts`, `store.ts`,
  `types.ts`, `views/`, `components/`, and domain composables/helpers. The public
  entry points of a feature are exactly `@/features/<domain>/api`,
  `@/features/<domain>/store`, and `@/features/<domain>/types` (where that
  module exists). Views, components, composables, admin API companions, and
  internal helpers are private to the feature.
- `client/src/features/<domain>/api.ts` is the domain's HTTP boundary and calls
  `client/src/api/client.ts`; no component may call `fetch` or `XMLHttpRequest`
  directly. The media-upload XHR exception is in §3.
- `client/src/components/layout/`, `client/src/components/ui/`, and
  `client/src/components/media/` hold shared presentational components
  (`MediaBackground`, `MediaPicture`, `MediaVideo`). Shared pure helpers live
  in `client/src/lib/`; shared composables such as
  `client/src/composables/useMediaDerivativePoll.ts` consume only public
  feature API entries. Shared components and composables own no domain state
  and never import another feature's private internals.
- Features import another feature only through its public entries; same-feature
  imports may use relative paths. `client/src/app/App.vue` and
  `client/src/app/router.ts` are the composition root and may load feature
  route views and the messages layout shell. Shared modules import other shared
  modules or public feature entries, never private feature files.
- `.oxlintrc.json` is the single machine allowlist owner for these import
  boundaries; `scripts/tests/layout_test.sh` exercises alias, relative,
  type-only, barrel-reexport, and test-file bypass negatives against it.
  `scripts/check-layout.sh` enforces required paths and rejects legacy
  framework files.

## 2. State, Routing, and UI Ownership

Shared component, state, routing, accessibility, and lifecycle rules are owned
by [`vue.md`](../agent-dev-env/rules/vue.md) and
[`css.md`](../agent-dev-env/rules/css.md). The parent-owned
application of those rules is:

- Apply the shared Pinia role from `vue.md` §4: Pinia is only for API-backed
  domain state shared across routes, views, or a persistent layout shell, and
  each resource has exactly one owning feature store. Shared components and
  composables never define or own a store; local UI, form, and transient
  transport state never belongs in Pinia.
- Cross-route API-backed state lives in feature setup stores:
  `client/src/features/auth/store.ts` (`useAuthStore`),
  `client/src/features/site/store.ts` (`useSiteStore`),
  `client/src/features/media/store.ts` (`useAdminBackgroundStore`), and
  `client/src/features/messages/store.ts` (`useMessagesLayoutStore`). Do not add ad hoc
  reactive singletons or fallback composables for shared domain state.
- Route page data, form drafts/validation/actions, uploads and progress, media
  derivative polling, speech controllers/streaming, message drafts
  (`client/src/lib/message-drafts.ts`), and sidebar/drawer UI state stay
  component-local or in explicit storage helpers. Do not persist browser-only
  E2EE keys/backups in Pinia.
- Router guards are centralized in `client/src/app/router.ts`. Only `/admin/**`
  redirects unauthenticated/non-admin users to `/login`; `/login` redirects
  admins only; `/messages/**` and `/features/speech` render signed-out states.
  Client guards are UX only; the Go API enforces authorization.
- Global CSS lives in `client/src/app/styles/`; component styles stay in the SFC.

## 3. API Boundary

- The Go server in `server/` owns session cookie mediation, CSRF checks, role
  checks, PostgreSQL app state, service-token calls, capability minting, and
  message crypto/seed. Never move server secrets or privileged service calls
  into `client/src/`.
- All browser API calls go through `client/src/api/client.ts`, which owns
  `Cache-Control: no-store`, structured envelope parsing, and error
  normalization. Exception: the media upload paths in
  `client/src/features/media/api.ts` use `XMLHttpRequest` for upload-progress
  events: the app-route background upload, and the capability chunk uploader's
  `POST`/`GET`/`PUT`/`POST complete`/`DELETE` requests to the media service's
  `/media/uploads` routes with `Authorization: Upload <capability>`. Both stay
  in the feature API module; views and components never open transport
  directly and never read the capability token.
- Action-derived routes use the standard `{ success, data?, error? }` envelope.
  Preserved routes keep their documented response shapes; see
  [`api-parity-inventory.md`](../docs/architecture/api-parity-inventory.md).
  State-changing requests are same-origin checked by the Go server. Browser
  code must not add custom identity/forwarding headers or rely on client-side
  identity claims.

## 4. Server Conventions

Server language, package, handler, concurrency, and error rules are owned by
[`go.md`](../agent-dev-env/rules/go.md). Parent-specific
structure:

- `server/internal/http/` holds the HTTP handlers, middleware, and route table;
  domain logic lives in `server/internal/auth`, `media`, `speech`, `messages`,
  `clients`, `config`, `seed`, and `store`, as listed in
  [`project-structure.md`](../docs/architecture/project-structure.md).
- PostgreSQL access is confined to `server/internal/store/`; the embedded
  `schema.sql` is applied current-shape under a startup advisory lock with no
  migration or version-compatibility logic. Database time (`now()`) owns
  leases, expiry, and limiter windows; `pgx/v5` is the only database driver.
  Cross-replica admin role/ban transitions use the fenced transition lease and
  maintenance uses the shared run/claim fencing contract.
- Service clients live in `server/internal/clients/`; management tokens never
  reach the browser. Validate all external payloads at the boundary.
- The long-running app server never loads `.env.seed` or seed credentials; the
  one-shot `app-server seed` command owns first-account and contract
  initialization.

## 5. Testing

Shared unit, component, and store testing requirements are owned by
[`typescript.md`](../agent-dev-env/rules/typescript.md),
[`vue.md`](../agent-dev-env/rules/vue.md), and
[`go.md`](../agent-dev-env/rules/go.md). Parent test
locations and runners:

- Vue/TypeScript unit and component tests use Vitest + Vue Test Utils and live
  beside the code as `*.test.ts` / `*.test.vue`.
- Go tests live beside the packages as `*_test.go` and run with `go test -race`.
- Playwright E2E specs in `e2e/` use the disposable `.cache/e2e` stack runner
  and shared helpers; keep user-facing flows and accessible selectors.
