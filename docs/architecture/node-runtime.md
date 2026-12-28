# Node Runtime Architecture

- **Date:** 2026-12-11
- **Scope:** The Node/TypeScript runtime shared by the parent app, Docker
  builds, CI, the devcontainer, and the Go/media toolchain bases.
- **Related records:** [Deployment strategy](../../web-deploy-env/docs/deployment-strategy.md),
  [Lifecycle scripts](../../web-deploy-env/docs/lifecycle-scripts.md).

## Context

The app ran on Node 22 (bookworm) while `@types/node` targeted Node 26. Types
could accept APIs the runtime did not have, and the base-image lineage mixed
bookworm runtimes with trixie-only packages. Node 22 is in maintenance (EOL
2027-04-30); Node 26 is Active LTS (EOL 2029-04-30).

The runtime is one coordinated stack: the Next.js app image inherits the
TypeScript base; the dev base adds the Go toolchain plus the native build
dependencies (libvips, libopus, ffmpeg); the media and speech services compile
with cgo (media runs against libvips, speech against libopus and its bundled
libraries); the auth and message services are static Go binaries on the Go
base. Moving only Node would leave the Go cgo builders and the media/speech
runtimes on a different glibc generation from the base they link against.

## Design Decisions

### One coordinated bump

Node `26.15.1`, Debian `trixie-20261123-slim`, and the Go `1.27.5-trixie`
builders move together. Every Debian base in the lineage uses trixie, so a
trixie-compiled cgo binary never runs on a bookworm runtime. There is no Node 22
or bookworm fallback: stale images are reused until `bootstrap.sh --force`
rebuilds them, and the devcontainer guard fails closed on a runtime mismatch.

### Exact pins and one host pin

- `.nvmrc` is the parent host/CI pin; CI uses `node-version-file: .nvmrc`.
- `web-deploy-env/Dockerfile.ts-base` owns `NODE_VERSION`, the container pin.
- `package.json` `engines.node` and `.npmrc` `engine-strict=true` make a
  wrong-major install fail instead of warn. The pins are build inputs; local
  images are still `:latest` only.
- `@types/node` stays on the Node 26 major; it need not match the runtime's
  patch version.
- `npm run check:node` verifies the pin agreement and the running runtime. It
  deliberately does not parse CI YAML; its only cross-repository read is the
  `web-deploy-env` base Dockerfile pin.

### Latest-only local bases

Local images use `:latest` only. There are no image version tags and no release
process. The web-deploy bootstrap builds the TypeScript, Go, and dev bases; the
agent bootstrap builds the agent image. Both build missing images and skip
existing ones unless `--force` is passed. Pulling toolkit updates is a manual
operation: review the changes and run both bootstraps with `--force` so every
image is rebuilt from the current Dockerfiles. Without `--force`, a changed
Dockerfile does not affect an existing image.

### Devcontainer fails closed

`configure.sh` compares the container's `node --version` with the
`web-deploy-env` pin and fails on a mismatch; the remote-dev entrypoint runs the
same check before serving the shell. An old container cannot quietly run the
previous runtime.

### trixie package names

The media runtime and shared development base install `libvips42t64` /
`libvips-dev`, `libheif-plugin-aomenc` (AVIF encoding for libvips), and
`ffmpeg`. The agent browser libraries use trixie's t64 names
(`libglib2.0-0t64`, `libatk1.0-0t64`, `libatk-bridge2.0-0t64`,
`libcups2t64`, `libasound2t64`); those packages provide the historical names
Chrome's `.deb` depends on.

### TypeScript 6, not 7

TypeScript is pinned to `6.0.3`. It is the newest compiler the installed
`eslint-config-next@16.5.1` / `typescript-eslint@8.74` chain supports, which
requires TypeScript `<6.1.0`. TypeScript 7.0 also has no programmatic compiler
API until 7.1. `tsconfig.seed.json` uses `node16` module resolution; the seed
output remains CommonJS. Revisit TypeScript 7 when the ESLint chain supports it
or the compiler API ships.

## Blueprint

| File | Role |
|---|---|
| `.nvmrc` | Host/CI Node pin |
| `.npmrc` | `engine-strict=true` install guard |
| `scripts/check-node-version.mjs` | Pin and running-runtime checker |
| `package.json` | `engines.node`, `check:node`, exact TypeScript pin |
| `tsconfig.seed.json` | Node16 module resolution for the seed build |
| `.github/workflows/ci.yml`, `remote-dev.yml` | `node-version-file: .nvmrc` |
| `web-deploy-env/Dockerfile.ts-base` | Node 26 on trixie; `NODE_VERSION` pin |
| `web-deploy-env/Dockerfile.dev-base`, `Dockerfile.go-base` | trixie Go builder/runtime and native build toolchain (libvips, libheif AV1 plugin, ffmpeg, libopus) used by the media and speech builders and the Go service runtime |
| `web-deploy-env/templates/Dockerfile.go-service` | trixie static Go builder for auth-server and message-server |
| `web-deploy-env/media-server/Dockerfile` | `libvips42t64` + `libheif-plugin-aomenc` runtime |
| `web-deploy-env/speech-server/Dockerfile` | `libopus0`/`libgomp1`/`libstdc++6` runtime with bundled sherpa-onnx and piper-phonemize libraries and pinned models |
| `web-deploy-env/scripts/bootstrap.sh` | `:latest` local base rebuilds |
| `agent-dev-env/.devcontainer/base/Dockerfile` | trixie t64 browser libraries |
| `agent-dev-env/.devcontainer/base/configure.sh` | Node runtime guard and summary |
| `agent-dev-env/scripts/bootstrap.sh` | `:latest` agent image rebuild |
| `agent-dev-env/remote-dev/Dockerfile` | trixie Go builder |

## Compliance

- [x] `.nvmrc`, `engines.node`, the TypeScript base `NODE_VERSION`, and CI
  agree on Node `26.15.1`.
- [x] `npm run check:node` passes on Node 26 and fails on Node 22.
- [x] TypeScript `6.0.3` passes lint, both typechecks, the production build,
  and the seed build/smoke test.
- [x] Every Debian base and Go builder uses trixie; media uses `libvips42t64`
  plus `libheif-plugin-aomenc` for AVIF output.
- [x] Local images are `:latest` only; `bootstrap.sh --force` rebuilds them
  after toolkit updates, with no image version tags or release process.
- [x] The devcontainer runtime check fails on a version mismatch.
- [x] Docker-only image verification is recorded as CI-only when no Docker host
  is available.
