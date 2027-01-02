# Deployment Pipeline

- **Date:** 2026-12-30
- **Scope:** How this Vue/Go application plugs into the shared deployment
  lifecycle. Host setup, images, Compose, deploy mechanics, and backups are
  owned by [`web-deploy-env`](../../web-deploy-env/README.md).

## Ownership

The toolkit is the source of truth for everything outside the application:

| Topic                                                                                         | Authoritative document                                                                                                                                                             |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lifecycle order, service architecture, hardening, operation                                   | [`web-deploy-env/README.md`](../../web-deploy-env/README.md)                                                                                                                       |
| App build targets, image contract, env keys, Caddy contract, Dockerfile catalog               | [`web-deploy-env/docs/app-service-contract.md`](../../web-deploy-env/docs/app-service-contract.md)                                                                                 |
| `setup-host.sh` → `bootstrap.sh` → `deploy.sh` contracts, copy-vs-symlink, env initialization | [`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md)                                                                                       |
| Deploy steps, guards, failure behavior                                                        | [`web-deploy-env/docs/deploy-script.md`](../../web-deploy-env/docs/deploy-script.md)                                                                                               |
| Backup/restore and the restore drill                                                          | [`web-deploy-env/docs/backup-restore.md`](../../web-deploy-env/docs/backup-restore.md)                                                                                             |
| Deployment identity and multiple deployments per host                                         | [`web-deploy-env/docs/deployment-identity.md`](../../web-deploy-env/docs/deployment-identity.md), [`host-multi-deployment.md`](../../web-deploy-env/docs/host-multi-deployment.md) |
| Configuration ownership and precedence                                                        | [configuration.md](configuration.md)                                                                                                                                               |

The parent owns the application code (`client/` SPA and `server/` Go module),
root `Dockerfile` selection symlink, `Caddyfile.app` route policy, root
toolchain manifest/config, and seed entrypoint. It does not maintain a second
copy of the toolkit's setup or deploy instructions. Parent `setup.sh` is an
ordered orchestrator over the toolkit stage scripts: `--deploy-only` skips
`agent-dev-env` for Compose deployment hosts, and `--k3s [--values FILE]
[--stage setup-host|bootstrap|all]` runs the deploy-only K3s stages without
requiring `agent-dev-env`.

## What the Parent Contributes

### Build selection and route policy

- Root `Dockerfile` is a tracked symlink to
  `web-deploy-env/templates/Dockerfile.vite-go`. It defines:
  - `web-build`: Node/ts-build stage running root `npm ci` and `npm run build`
    to produce the mapped repository-root `dist/` from `client/` source;
  - `caddy`: Caddy base with `dist/` baked at `/srv/app`;
  - `server-build`: Go builder stage producing the static `app-server` binary;
  - `prod`: Go runtime base with `/app/server`, `/app/start`,
    `/app/healthcheck`, and `/app/seed` (no Node).
- `Caddyfile.app` is committed in the parent and mounted read-only by Compose.
  It routes `/api/*` through the shared `(app_proxy)` snippet, serves existing
  `/assets/*` immutably with 404 for missing assets, and serves `/index.html`
  (`Cache-Control: no-cache`) for SPA client routes.

### Commands

Inside the devcontainer, verify the same artifacts the image builds:

```bash
npm run lint
npm run format:check
npm run typecheck
npm run typecheck:test
npm run typecheck:node
npm run check:toolchain
npm run test:layout
npm run check:layout
npm test
npm run build
npm run test:server        # go -C server test -race ./...
```

The Docker `prod` target runs `go build ./cmd/app-server`; no seed bundle is
compiled into `dist/` because `app-server` owns the seed subcommand.

### One-shot seed job

`bootstrap.sh` owns stable env/secrets/selection state and `.state/compose`;
`deploy.sh` validates that state, derives/persists identity, builds/starts the
active services (optional `media`/`message`/`speech` may be omitted, including
empty core-only selection), always runs the standardized Compose `seed` service
(`/app/seed` → `/app/server seed`) after active backend health checks, and
reconciles the per-deployment host backup timer last. There is no seed-omission
path. `deploy.sh` also uses `--reset-schemas <list>` for guarded current-shape
database resets. The opt-in K3s fleet path
(`web-deploy-env/scripts/k3s/*.sh`, declared solely by canonical
`<project-root>/k3s-values.yaml`) uses the same bootstrap/deploy ownership,
active-service selection, standardized seed Job, Helm releases,
PGO/pgBackRest, per-deployment timers, and shared `.env` backup policy; see
[`web-deploy-env/docs/k3s-fleet.md`](../../web-deploy-env/docs/k3s-fleet.md).
URL behavior is owned by `agent-dev-env/rules/env.md`: required
`AUTH_SERVICE_URL` fails at consumer config when empty; optional
`MEDIA_SERVICE_URL`/`MESSAGE_SERVICE_URL`/`SPEECH_SERVICE_URL` empty/unset mean
absent/unconfigured with no hardcoded cluster-host defaults. The seed follows
[auth-initialization.md](auth-initialization.md): it registers the first-party
client and present-service capability contracts, reconciles the configured
admin account, and seeds the active interrupt profile and selection only when
absent (creating the default `interrupt` profile through the speech management
API only if missing). A seed failure stops the new release; a previously
running release keeps serving.

The long-running app service loads only `.env.app` and never receives
`ADMIN_PASSWORD` or `.env.seed`. Local `npm run dev` runs the seed as a
separate best-effort child with `.env.seed` + dev defaults after backend
health waits, while `serve` starts without seed credentials.

### App health route

`GET /api/health` verifies the Go HTTP server responds and PostgreSQL answers
`SELECT 1`. Caddy blocks it publicly; Compose probes it inside the app
container via `/app/healthcheck` on `APP_SERVER_PORT`. See
[`docs/features/api-health.md`](../features/api-health.md).

## Local Verification

```bash
npm run config:check -- --allow-incomplete
npm run check:node
npm run check:toolchain
npm run test:layout
npm run check:layout
npm run lint
npm run typecheck
npm run typecheck:test
npm run typecheck:node
npm run format:check
npm test
npm run build
cd server && test -z "$(gofmt -l .)" && go vet ./... && go test -race ./... && go build ./...
```

Parent CI also builds the root `Dockerfile` `prod` and `caddy` targets, asserts
the app contract executables and absence of Node in both production images,
runs `scripts/validators/deploy-contract.sh` (mandatory Compose baseline
`compose-deploy.sh`; conditional K3s parity `k3s-parity.sh` only when canonical
`k3s-values.yaml` exists), validates the toolkit `Caddyfile` with the parent
`Caddyfile.app`, and runs the isolated E2E suite.

After a local dev or seed run, inspect the app database through PostgreSQL
(for example `psql "$DATABASE_URL" -c '\dt'`). The app database contains
`user_roles`, `verified_identities`, `site_config`,
`message_crypto_identities`, `message_crypto_backups`,
`message_crypto_group_wraps`, `message_prepared_sends`, and the maintenance
run/admin-transition coordination tables; message-server owns its own logical
database and tables.

## Release Checklist

The operational checklist and full deployment checklist are owned by
[`web-deploy-env/README.md`](../../web-deploy-env/README.md#deployment-checklist).
The parent-specific smoke check lives in
[`README.md`](../../README.md#deploy-smoke-checklist).
