# Deployment Pipeline

- **Date:** 2026-12-10
- **Scope:** How this application plugs into the shared deployment lifecycle.
  Host setup, images, Compose, deploy mechanics, and backups are owned by
  [`web-deploy-env`](../../web-deploy-env/README.md).

## Ownership

The toolkit is the source of truth for everything outside the application:

| Topic | Authoritative document |
|---|---|
| Lifecycle order, service architecture, hardening, operation | [`web-deploy-env/README.md`](../../web-deploy-env/README.md) |
| `setup-host.sh` → `bootstrap.sh` → `deploy.sh` contracts, copy-vs-symlink, env initialization | [`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md) |
| Deploy steps, guards, failure behavior | [`web-deploy-env/docs/deploy-script.md`](../../web-deploy-env/docs/deploy-script.md) |
| Backup/restore and the restore drill | [`web-deploy-env/docs/backup-restore.md`](../../web-deploy-env/docs/backup-restore.md) |
| Deployment identity and multiple deployments per host | [`web-deploy-env/docs/deployment-identity.md`](../../web-deploy-env/docs/deployment-identity.md), [`host-multi-deployment.md`](../../web-deploy-env/docs/host-multi-deployment.md) |
| Configuration ownership and precedence | [configuration.md](configuration.md) |

The parent repository owns the application code, the build commands, the
one-shot seed command, and the app health route. It does not maintain a second
copy of the toolkit's setup or deploy instructions.

## What the Parent Contributes

### Build commands

Inside the devcontainer, the production build is verified with:

```bash
npm run build         # next build — compiles all routes
npm run build:seed    # tsc — compiles the one-shot seed command to dist/
npm run typecheck     # tsc --noEmit
npm run typecheck:test # tsc --noEmit -p tsconfig.test.json
```

`npm run build:seed` emits `dist/scripts/seed.js`, which the app image copies
for the Compose `seed` service.

### One-shot seed job

`deploy.sh` starts the present backend services and waits for their health
checks, then runs the compose `seed` service (when the model has one) before
starting (or restarting) the rest of the stack. The seed follows the stages in
[auth-initialization.md](auth-initialization.md): it registers the first-party
client and the present services' capability contracts, reconciles the
configured admin account (`src/lib/initial-admin.ts`), and seeds the optional
active interrupt profile only when absent. Account reconciliation works as
follows:

- When auth has no accounts, it creates the first admin from
  `ADMIN_USERNAME`/`ADMIN_PASSWORD` in `.env.seed`.
- When `ADMIN_PASSWORD` is set, it enforces that named account (password,
  active state, app role).
- A missing username outside development fails closed, even when the password
  is also empty; a missing password with a username configured skips
  reconciliation with a warning. Banned or soft-deleted accounts fail instead
  of being restored.
- A seed failure stops the new release; a previously running release keeps
  serving.

The app service loads only `.env.app`; the seed service loads `.env.app` plus
`.env.seed`. The long-running app therefore never receives the admin password,
and no entrypoint filter or marker is involved. Local `npm run dev` loads
`.env.seed` only for the dev-only startup fallback in `src/instrumentation.ts`.
This is initialization, not migration — see
[`auth-initialization.md`](auth-initialization.md) and
[`seeding-standards.md`](../../agent-dev-env/rules/seeding-standards.md).

### App health route

The parent-owned `/api/health` route verifies that the HTTP server responds
and SQLite answers `SELECT 1`. Caddy blocks it publicly; Compose probes it
inside the app container on `PORT`. See
[`docs/features/api-health.md`](../features/api-health.md).

## Local Verification

Before deploying, verify the same artifacts the image will build:

```bash
npm run lint
npm run typecheck
npm run typecheck:test
npm test
npm run build
npm run build:seed
npm run test:seed
npm run config:check
```

After a local dev run or a seed run, inspect the service databases:

```bash
sqlite3 data/app/sqlite/dev.db ".tables"          # user_roles verified_identities site_config message_crypto_identities message_crypto_backups message_crypto_group_wraps message_prepared_sends
sqlite3 data/auth/db/auth.db "SELECT username, name FROM users;"
sqlite3 data/message/db/message.db ".tables"
```

## Release Checklist

The operational checklist and the toolkit's full deployment checklist are owned
by [`web-deploy-env/README.md`](../../web-deploy-env/README.md#deployment-checklist).
The parent-specific smoke check lives in
[`README.md`](../../README.md#deploy-smoke-checklist).
