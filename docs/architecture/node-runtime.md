# Node Runtime & Toolchain Architecture

- **Date:** 2026-12-30
- **Scope:** The Node/TypeScript/Vue toolchain shared by the parent app, Docker
  build stage, CI, and devcontainer, plus the Go runtime bases.
- **Related records:** [Deployment strategy](../../web-deploy-env/docs/deployment-strategy.md),
  [Lifecycle scripts](../../web-deploy-env/docs/lifecycle-scripts.md),
  [App service contract](../../web-deploy-env/docs/app-service-contract.md).

## Context

The browser build still uses Node.js during development and in the Docker
`web-build` stage, but production images contain **no Node runtime**: the
`prod` target ships only the Go `app-server` on the Go runtime base, and the
`caddy` target ships only Caddy with baked static assets. Node and the Go
toolchain are pinned by the owner files below and their matching toolkit bases.

Every Debian base in the lineage uses the same toolkit trixie base, so a
Go binary never runs on an older glibc generation. There is no older-Node or
bookworm fallback: stale images are reused until `bootstrap.sh --force`
rebuilds them.

## Runtime Pins

- `.nvmrc` is the parent host/CI pin; CI reads `node-version-file: .nvmrc`.
- `web-deploy-env/docker/Dockerfile.ts-base` owns `NODE_VERSION` and builds
  the production Node runtime `web-deploy-ts-base:latest`;
  `Dockerfile.ts-build` layers build-only dependencies on that runtime and
  `Dockerfile.dev-base` copies Node/npm from the build image.
- `web-deploy-env/docker/Dockerfile.go-build` owns `GO_VERSION` and builds the
  production Go build image `web-deploy-go-build:latest` on top of the
  toolchain-free Debian runtime owned by `docker/Dockerfile.go-base` (the
  `golang` stage is internal to `Dockerfile.go-build`); `docker/Dockerfile.dev-base`
  inherits that build image instead of declaring a second Go version.
- `web-deploy-env/deploy/service-catalog.json` owns external deployed image
  refs (PostgreSQL, cloudflared, Caddy base); toolkit templates/Compose/Helm
  and remote-dev carry checked derived literals.
- `package.json` `engines.node` matches the `.nvmrc` major and `.npmrc` sets
  `engine-strict=true`, so a wrong-major install fails instead of warns.
- `@types/node` stays on the Node major; it need not match the patch.
- `server/go.mod` and CI Go setup are checked derived copies of the toolkit
  Go build owner; the root Dockerfile selects a template that consumes
  registry-relative `TS_BUILD_IMAGE`, `GO_BUILD_IMAGE`, and `APP_*_BASE_IMAGE`
  names.
- `npm run check:node` verifies `.nvmrc`, `engines`, `.npmrc`, `@types/node`,
  the ts-base Dockerfile pin, and the running Node version.
- `npm run check:toolchain` verifies package/lock pins and the root Dockerfile
  selection, then delegates to `web-deploy-env/scripts/validators/image-lineage.sh`
  for toolkit lineage, derived literals, CI pins, and parent/agent derived
  declarations.

## TypeScript 7 + Oxc Toolchain

- `package.json` and `package-lock.json` own all Vue, Vite, TypeScript bridge,
  Oxlint/Oxfmt, Vitest, Vue Test Utils, jsdom, speech/media client, and
  `vue-tsc` dependency pins; the lockfile is the resolved install contract.
- The `typescript` dependency is the npm `typescript-native-bridge` alias with
  `overrides.typescript: "$typescript"`. This gives `vue-tsc` the compiler API
  while running the TS 7 native checker, so `.vue` template and script blocks
  are type-checked. `tsrs` backs Oxlint's `--type-aware` checks.
- `client/tsconfig.json` (browser app), `client/tsconfig.test.json`
  (Vitest/Vue Test Utils/E2E helpers), and `client/tsconfig.node.json`
  (Vite/Vitest/Playwright config) enable strict mode, `noUncheckedIndexedAccess`,
  and `exactOptionalPropertyTypes`, with relative `@/*` paths (TS 7 has no
  `baseUrl`). The root `package.json` scripts invoke these configs from the
  repository root.
- `client/vite.config.ts` owns the Vite root (`client/`), the `@` alias, the
  `/api` and dev `/media` proxy, and the mapped repository-root `dist/` build
  output consumed by the Dockerfile's `web-build` stage. `client/vitest.config.ts`
  owns the Vitest root/includes so SPA, E2E-support, and script tests all run
  from the root command.
- Oxlint owns linting and import/global boundaries (`.oxlintrc.json`); Oxfmt
  owns formatting (`.oxfmtrc.json`). No alternate linter, formatter, or
  TypeScript 6 package fallback is used.

## Latest-Only Local Bases

Local toolkit images use `:latest` only. There are no image version tags and no
release process. The web-deploy bootstrap builds the production lineage
(`web-deploy-ts-base`, `web-deploy-go-base`, `web-deploy-ts-build`,
`web-deploy-go-build`) and then the development-only `web-deploy-dev-base` in
that dependency order; the agent bootstrap builds the agent image on top of
dev-base. Both build missing images and skip existing ones unless `--force` is
passed. Pulling toolkit updates is a manual operation: review the changes and
run `./setup.sh --force` so every image is rebuilt from current Dockerfiles.

## Devcontainer Boundary

`agent-dev-env` stays framework-agnostic and tool-neutral: it supplies Node,
Go, and general container/editor/agent tooling, never project language or
framework packages. Project dependencies are owned by the parent root
`package.json`/`package-lock.json` and installed with `npm ci` inside the
devcontainer; SPA-specific Vite/Vitest/TypeScript configuration lives in
`client/`. The devcontainer runtime check still fails closed when the container
Node version differs from the toolkit pin.

## Compliance

- [x] `.nvmrc`, `engines.node`, `.npmrc`, `@types/node`, ts-base
      `NODE_VERSION`, and CI agree on the same Node version.
- [x] `server/go.mod`, CI Go setup, and toolkit build stages derive from the
      Go toolchain owner; all Debian bases use the same trixie runtime lineage.
- [x] `npm run check:node` verifies Node pins; `npm run check:toolchain` runs
      the shared image-lineage checker for toolkit and derived declarations.
- [x] `npm run typecheck`, `npm run typecheck:test`, `npm run typecheck:node`,
      `npm run lint`, `npm run format:check`, `npm run build`, and `npm test` pass
      with the TS 7 bridge/Oxc toolchain.
- [x] Production `prod` and `caddy` images contain no Node runtime.
- [x] Local images are `:latest` only; `bootstrap.sh --force`/`setup.sh --force`
      rebuilds them after toolkit updates.
