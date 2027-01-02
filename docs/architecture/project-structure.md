# Project Structure

- **Date:** 2026-12-30
- **Scope:** Directory-level overview with key file annotations

## Directory Tree

```
web-starter-app/
├── .devcontainer/          # Devcontainer config; base/ is symlinked from agent-dev-env
├── .opencode/              # OpenCode agent runtime config and skills
├── agent-dev-env/          # Git submodule: agentic development toolkit
├── web-deploy-env/         # Git submodule: deployment infrastructure, templates, shared Go services
├── data/                   # Host state (gitignored)
│   ├── postgres/           # PostgreSQL data volume (HOST_POSTGRES_DATA_DIR)
│   ├── media/              # Shared media root (HOST_MEDIA_DATA_DIR)
│   │   ├── data/           # Durable originals/derivatives (backed up)
│   │   └── tmp/            # Scratch (never backed up; cleared on schema/protocol cutover or restore)
│   └── auth-keys/          # Provisioned signing keys (0700 dir, 0600 files)
├── backups/                # Backup archives from backup.sh (gitignored)
├── dist/                   # Production Vite build output (gitignored; baked into Caddy image)
├── client/                 # Vue 3 + Vite SPA
│   ├── index.html          # Vite HTML entry
│   ├── public/             # Static files copied into the Vite build
│   ├── src/                # SPA source
│   │   ├── api/client.ts   # Sole browser fetch/envelope boundary
│   │   ├── app/            # App shell (App.vue, main.ts), router, styles
│   │   ├── components/     # Shared layout and UI primitives
│   │   ├── features/       # Domain modules (auth, site, admin, media, speech, messages)
│   │   │   └── <domain>/   # api.ts, store.ts, types.ts, views/, components/
│   │   ├── lib/            # Client-safe pure helpers and guards
│   │   ├── routes.ts       # RouteMeta declarations consumed by client/src/app/router.ts
│   │   └── types/          # Ambient declarations (e.g. speech client global)
│   ├── vite.config.ts      # Vite config (Vue plugin, client root, root dist output, /api + dev /media proxy)
│   ├── vitest.config.ts    # Vitest configuration (jsdom)
│   ├── tsconfig.json       # Browser app TypeScript config
│   ├── tsconfig.test.json  # Test TypeScript config
│   └── tsconfig.node.json  # Tool config TypeScript config (Vite/Vitest/Playwright)
├── server/                 # App-owned Go module
│   ├── cmd/app-server/     # `serve`, `seed [--best-effort]`, `healthcheck`
│   └── internal/
│       ├── auth/           # App session-cookie and same-origin/CSRF helpers
│       ├── clients/        # Server-only auth/media/speech/message service clients
│       ├── config/         # Runtime configuration validation
│       ├── http/           # HTTP handlers, middleware, route table
│       ├── media/          # Media manifest/delivery/domain helpers
│       ├── messages/       # Message crypto (managed/plaintext/E2EE metadata) and domain helpers
│       ├── seed/           # One-shot client/admin/contract initialization
│       ├── speech/         # Active-profile parsing and phrase-profile input helpers
│       └── store/          # PostgreSQL pool/lock reserve, embedded schema.sql, store queries
├── docs/                   # Architecture and feature documentation (tmp/ holds plans/reviews)
├── rules/                  # Project-specific rules (client assets, Vue/TypeScript boundaries)
├── e2e/                    # Playwright end-to-end tests
│   └── support/            # Shared E2E helpers (fake SMTP/speech, message/auth setup)
├── scripts/                # Shared local stack/dev/E2E runners, rootless local PostgreSQL helper, config/layout/toolchain/version checks, deployment check
├── .env                    # Shared deployment values, PostgreSQL passwords/DSNs, backup config (gitignored)
├── .env.app                # App runtime values (gitignored; bootstrap + setup.sh)
├── .env.seed               # Seed-only first-admin and initial profile values (gitignored)
├── .env.media              # Media service values (gitignored; created by bootstrap)
├── .env.auth               # Auth service values (gitignored; created by bootstrap)
├── .env.speech             # Speech service values (gitignored; created by bootstrap)
├── .env.message            # Message service values (gitignored; created by bootstrap)
├── .env.remote-dev         # Optional remote shell env (gitignored; created by init)
├── .npmrc                  # npm engine-strict install guard
├── .nvmrc                  # Host/CI Node pin
├── .oxlintrc.json          # Oxlint type-aware configuration and import boundaries
├── .oxfmtrc.json           # Oxfmt configuration
├── .dockerignore           # Symlink → web-deploy-env/templates/.dockerignore
├── Dockerfile              # Symlink → web-deploy-env/templates/Dockerfile.vite-go
├── Caddyfile               # Symlink → web-deploy-env/deploy/compose/Caddyfile
├── Caddyfile.app           # Parent-owned app route policy (imported by toolkit Caddyfile)
├── docker-compose.yml      # Symlink → web-deploy-env/deploy/compose/docker-compose.yml
├── deploy.sh               # Symlink → web-deploy-env/scripts/deploy.sh
├── down.sh                 # Symlink → web-deploy-env/scripts/down.sh
├── backup.sh               # Symlink → web-deploy-env/scripts/backup.sh
├── restore.sh              # Symlink → web-deploy-env/scripts/restore.sh
├── remote-dev.sh           # Symlink → agent-dev-env/scripts/remote-dev.sh (optional remote shell)
├── setup.sh                # Submodule initialization and setup/bootstrap orchestrator (Compose, --deploy-only, --k3s)
├── playwright.config.ts    # Playwright configuration (cross-stack E2E)
├── package.json            # Dependencies, cross-cutting scripts, and toolchain pins
├── AGENTS.md               # Project agent instructions
├── LICENSE
└── README.md
```

## Ownership Notes

- Application layout conventions are defined in
  [`rules/typescript-vue.md`](../../rules/typescript-vue.md) and enforced by
  `scripts/check-layout.sh` plus Oxlint.
- The parent `client/` directory owns the SPA source, HTML entry, public assets,
  and Vite/Vitest/TypeScript configuration. The root `package.json` and
  `package-lock.json` remain the single Node dependency/toolchain manifest for
  the workspace and also expose cross-cutting dev, test, check, and Go helper
  scripts.
- Vite emits into the repository-root `dist/` so the toolkit
  `Dockerfile.vite-go` contract (`npm ci`, `npm run build`, copy `/app/dist` to
  `/srv/app`) remains unchanged.
- The toolkit owns the shared Compose/K3s topology, toolkit `Caddyfile`, base
  images, shared Go services, PostgreSQL init SQL, and deployment/backup/restore
  scripts. The parent owns `Caddyfile.app`, the
  `Dockerfile` selection symlink, `client/`, `package.json`, `server/`, and its
  own docs/rules.
- `web-deploy-env/docs/app-service-contract.md` is the authoritative interface
  between the parent build and the toolkit deployment.
- Root `deploy.sh`, `down.sh`, `backup.sh`, `restore.sh`, and optional
  `remote-dev.sh` are toolkit-owned symlinks; `setup-host.sh` is invoked from its
  toolkit path (`./web-deploy-env/scripts/setup-host.sh` or
  `./agent-dev-env/scripts/setup-host.sh`) and is not linked into the root.
  `setup.sh --deploy-only` and `--k3s` skip `agent-dev-env` for deployment hosts.
