# Project Structure

- **Date:** 2026-12-29
- **Scope:** Directory-level overview with key file annotations

## Directory Tree

```
web-starter-app/
├── .devcontainer/          # Devcontainer config; base/ is symlinked from agent-dev-env
├── .opencode/              # OpenCode agent runtime config and skills
├── agent-dev-env/          # Git submodule: agentic development toolkit
├── web-deploy-env/         # Git submodule: deployment infrastructure, templates, shared Go services
├── data/                   # Persistent service data (gitignored)
│   ├── app/                # App storage: SQLite DB
│   ├── media/              # Media service storage: originals, derivatives, media.db
│   ├── auth/               # Auth service storage: auth.db and signing keys
│   ├── speech/             # Speech service config storage: settings, phrase profiles, speech.db
│   └── message/            # Message service storage (message.db)
├── backups/                # Backup archives from backup.sh (gitignored)
├── public/                 # Static files copied into the Vite build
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
│       └── store/          # SQLite connection, embedded schema.sql, store queries
├── src/                    # Vue 3 + Vite SPA
│   ├── api/client.ts       # Sole browser fetch/envelope boundary
│   ├── app/                # App shell (App.vue, main.ts), router, styles
│   ├── components/         # Shared layout and UI primitives
│   ├── features/           # Domain modules (auth, site, admin, media, speech, messages)
│   │   └── <domain>/       # api.ts, store.ts, types.ts, views/, components/
│   ├── lib/                # Client-safe pure helpers and guards
│   ├── routes.ts           # RouteMeta declarations consumed by src/app/router.ts
│   └── types/              # Ambient declarations (e.g. speech client global)
├── docs/                   # Architecture and feature documentation
├── rules/                  # Project-specific rules (client assets, Vue/TypeScript boundaries)
├── e2e/                    # Playwright end-to-end tests
│   └── support/            # Shared E2E helpers (fake SMTP/speech, message/auth setup)
├── scripts/                # Dev runner, E2E wrapper, config/layout/toolchain/version checks
├── .env                    # Shared deployment values (gitignored; created by bootstrap)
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
├── Caddyfile               # Symlink → web-deploy-env/templates/Caddyfile
├── Caddyfile.app           # Parent-owned app route policy (imported by toolkit Caddyfile)
├── docker-compose.yml      # Symlink → web-deploy-env/templates/docker-compose.yml
├── deploy.sh               # Symlink → web-deploy-env/scripts/deploy.sh
├── down.sh                 # Symlink → web-deploy-env/scripts/down.sh
├── backup.sh               # Symlink → web-deploy-env/scripts/backup.sh
├── restore.sh              # Symlink → web-deploy-env/scripts/restore.sh
├── remote-dev.sh           # Symlink → agent-dev-env/scripts/remote-dev.sh (optional remote shell)
├── setup.sh                # Submodule initialization orchestrator
├── index.html              # Vite HTML entry
├── vite.config.ts          # Vite config (Vue plugin, `/api` + dev `/media` proxy)
├── vitest.config.ts        # Vitest configuration (jsdom)
├── playwright.config.ts    # Playwright configuration
├── tsconfig.json           # Browser app TypeScript config
├── tsconfig.test.json      # Test TypeScript config
├── tsconfig.node.json      # Tool config TypeScript config
├── package.json            # Dependencies, scripts, and toolchain pins
├── AGENTS.md               # Project agent instructions
├── LICENSE
└── README.md
```

## Ownership Notes

- Application layout conventions are defined in
  [`rules/typescript-vue.md`](../../rules/typescript-vue.md) and enforced by
  `scripts/check-layout.sh` plus Oxlint.
- The toolkit owns the shared Compose topology, toolkit `Caddyfile`, base
  images, and deployment scripts. The parent owns `Caddyfile.app`, the
  `Dockerfile` selection symlink, `package.json`, `server/`, `src/`, and its own
  docs/rules.
- `web-deploy-env/docs/app-service-contract.md` is the authoritative interface
  between the parent build and the toolkit deployment.
