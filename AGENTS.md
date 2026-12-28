# Project Agent Instructions

This file routes agents to the authoritative documentation. Do not duplicate
setup, command, or deployment details here — they drift. Read the source.

## Project Purpose

A production-ready Next.js starter web application with an admin dashboard, a
SQLite database, a shared Go auth service, Go media, speech, and message
services, and Docker-based deployment via Cloudflare Tunnel + Caddy.

## Start Here

| Need | Read |
|---|---|
| Setup, commands, testing, deployment, customization | [`README.md`](README.md) |
| Node runtime pins, Debian bases, and the TypeScript compatibility boundary | [`docs/architecture/node-runtime.md`](docs/architecture/node-runtime.md) |
| First-account initialization and seed-job procedure | [`docs/architecture/auth-initialization.md`](docs/architecture/auth-initialization.md) |
| Project-specific rules (architecture, framework conventions) | [`rules/`](rules/) — shared-rule loading policy in [`agent-dev-env/rules/rules.md`](agent-dev-env/rules/rules.md) |
| Deployment infrastructure authority | [`web-deploy-env/README.md`](web-deploy-env/README.md) and its `docs/` |
| Agent tooling and shared engineering rules | [`agent-dev-env/README.md`](agent-dev-env/README.md) |

## Architecture Invariants

These are the constraints an agent must not violate; the linked docs explain
the details.

- **Server-first Next.js App Router.** Use Client Components only when
  interactivity requires them.
- **TypeScript strict mode, no `any`.** Validate external payloads at the
  boundary; keep handlers thin and domain logic pure.
- **SQLite is server-only** (`src/lib/db.ts`, better-sqlite3, WAL mode). Do not
  import it into client code.
- **The auth service owns identities and credentials; this app owns roles.**
  Store assignments in `user_roles(auth_sub, role)` and authorize with
  `isAdmin()` on the server. Admin route layouts enforce the guard.
- **Never trust client-supplied identity headers.** The trust model is
  [`web-deploy-env/docs/client-ip.md`](web-deploy-env/docs/client-ip.md);
  `CF-Connecting-IP` is the only trusted edge header, and `X-Forwarded-For` is
  never trusted.
- **Server Actions** live in dedicated `actions.ts` files with `"use server"`,
  return structured `{ success, data?, error? }` results, and re-check
  authorization.
- **Node `26.15.0` on Debian 13 is pinned; TypeScript is `6.0.3`.** `.nvmrc`,
  `package.json` `engines`, and the `web-deploy-env` base must agree. Run
  `npm run check:node`; do not add a Node 22/bookworm fallback or a TS 7 alias
  before the ESLint chain supports it.
- **Local toolkit images are `:latest` only.** Do not add image version tags or
  a release process. After pulling submodule updates, run the bootstraps with
  `--force` so Dockerfile changes are applied.
- **Service tokens and signing secrets stay server-side.** The media, auth,
  and speech management APIs are backend-only; Caddy does not expose them, and
  speech recognition/synthesis routes remain capability-gated.
- **No migration, version-safety, or compatibility logic in the app lifecycle.** Breaking
  schema, API, and data changes are normal and encouraged when they improve design; record
  them and update everything to the current shape
  (`agent-dev-env/rules/migration-standards.md`). Idempotent first-account initialization
  from env is a one-shot job governed by `agent-dev-env/rules/seeding-standards.md`, not a
  migration.

## Submodules

- `agent-dev-env/` — agentic development toolkit (skills, rules, devcontainer).
- `web-deploy-env/` — deployment infrastructure (templates, scripts, Go
  services).

Change submodule-owned files in their repository, not from the parent docs
alone. The parent `README.md` documents the bootstrap order.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
