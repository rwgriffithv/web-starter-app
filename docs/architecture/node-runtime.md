# Node Runtime & Toolchain Architecture

- **Date:** 2026-12-29
- **Scope:** The Node/TypeScript/Vue toolchain shared by the parent app, Docker
  build stage, CI, and devcontainer, plus the Go runtime bases.
- **Related records:** [Deployment strategy](../../web-deploy-env/docs/deployment-strategy.md),
  [Lifecycle scripts](../../web-deploy-env/docs/lifecycle-scripts.md),
  [App service contract](../../web-deploy-env/docs/app-service-contract.md).

## Context

The browser build still uses Node.js during development and in the Docker
`web-build` stage, but production images contain **no Node runtime**: the
`prod` target ships only the Go `app-server` on the Go runtime base, and the
`caddy` target ships only Caddy with baked static assets. Node is pinned to
`26.15.1` on Debian 13 (trixie), and the Go toolchain is pinned to `1.27.5` in
`server/go.mod` and the toolkit base/template images.

Every Debian base in the lineage uses trixie, so a trixie-compiled Go binary
never runs on an older glibc generation. There is no Node 22 or bookworm
fallback: stale images are reused until `bootstrap.sh --force` rebuilds them.

## Runtime Pins

- `.nvmrc` is the parent host/CI pin; CI reads `node-version-file: .nvmrc`.
- `web-deploy-env/Dockerfile.ts-base` owns `NODE_VERSION`; `Dockerfile.go-base`
  and `Dockerfile.dev-base` own the Go/Debian base lineage.
- `package.json` `engines.node` is `>=26.0.0 <27.0.0` and `.npmrc` sets
  `engine-strict=true`, so a wrong-major install fails instead of warns.
- `@types/node` stays on the Node 26 major; it need not match the patch.
- `server/go.mod` pins `go 1.27.5`; `web-deploy-env/templates/Dockerfile.vite-go`
  pins `GO_IMAGE=golang:1.27.5-trixie`; the toolkit Dockerfile templates and
  Compose own the `CADDY_IMAGE` pin.
- `npm run check:node` verifies `.nvmrc`, `engines`, `.npmrc`, `@types/node`,
  the ts-base Dockerfile pin, and the running Node version.
- `npm run check:toolchain` verifies the package/lock pins, the root Dockerfile
  symlink target and template build args, Go version agreement, Caddy image
  agreement, and the Node pin agreement.

## TypeScript 7 + Oxc Toolchain

- `package.json` pins Vue `3.5.48`, Vue Router `5.7.7`, Pinia `4.1.1`, Vite
  `8.4.6`, `@vitejs/plugin-vue` `6.1.2`, Vitest `5.1.2`, Vue Test Utils `2.6.0`,
  jsdom `31.3.0`, `tus-js-client` `4.3.1`, Oxlint `1.100.0`, Oxfmt `0.85.0`,
  `tsrs` `7.1.0`, and `vue-tsc` `3.4.5`.
- The `typescript` dependency is the npm alias
  `typescript-native-bridge@6.0.3-tsgo.7.1.2.bridge.3` with
  `overrides.typescript: "$typescript"`. This gives `vue-tsc` the TS 6
  compiler API while running the TS 7.1.2 native checker, so `.vue` template
  and script blocks are type-checked. `tsrs@7.1.0` backs Oxlint's
  `--type-aware` checks.
- `tsconfig.json` (browser app), `tsconfig.test.json` (Vitest/Vue Test
  Utils/E2E helpers), and `tsconfig.node.json` (Vite/Vitest/Playwright config)
  enable strict mode, `noUncheckedIndexedAccess`, and
  `exactOptionalPropertyTypes`, with relative `@/*` paths (TS 7 has no
  `baseUrl`).
- Oxlint owns linting and import/global boundaries (`.oxlintrc.json`); Oxfmt
  owns formatting (`.oxfmtrc.json`). No alternate linter, formatter, or TypeScript 6 package fallback is used.

## Latest-Only Local Bases

Local toolkit images use `:latest` only. There are no image version tags and no
release process. The web-deploy bootstrap builds the TypeScript, Go, and dev
bases; the agent bootstrap builds the agent image. Both build missing images and
skip existing ones unless `--force` is passed. Pulling toolkit updates is a
manual operation: review the changes and run `./setup.sh --force` so every
image is rebuilt from current Dockerfiles.

## Devcontainer Boundary

`agent-dev-env` stays framework-agnostic and tool-neutral: it supplies Node,
Go, and general container/editor/agent tooling, never project language or
framework packages. Project dependencies are owned by the parent
`package.json`/`package-lock.json` and installed with `npm ci` inside the
devcontainer. The devcontainer runtime check still fails closed when the
container Node version differs from the toolkit pin.

## Compliance

- [x] `.nvmrc`, `engines.node`, `.npmrc`, `@types/node`, ts-base
      `NODE_VERSION`, and CI agree on Node `26.15.1`.
- [x] `server/go.mod`, `Dockerfile.go-base`, and `Dockerfile.vite-go` agree on
      Go `1.27.5` and Debian 13.
- [x] `npm run check:node` and `npm run check:toolchain` verify the pins.
- [x] `npm run typecheck`, `npm run typecheck:test`, `npm run typecheck:node`,
      `npm run lint`, `npm run format:check`, `npm run build`, and `npm test` pass
      with the TS 7 bridge/Oxc toolchain.
- [x] Production `prod` and `caddy` images contain no Node runtime.
- [x] Local images are `:latest` only; `bootstrap.sh --force`/`setup.sh --force`
      rebuilds them after toolkit updates.
