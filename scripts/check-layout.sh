#!/usr/bin/env bash
#
# scripts/check-layout.sh
#
# Baseline layout contract checker for the Vue/Vite + Go application. It checks
# required paths and rejects legacy Next.js/React file conventions. Source code
# conventions (imports, browser API boundaries, cross-feature imports) are
# enforced by Oxlint instead.
#
# Usage: scripts/check-layout.sh [--root DIR]
#
set -euo pipefail

ROOT="$(pwd)"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --root)
            [[ $# -ge 2 ]] || { echo "Missing value for --root" >&2; exit 2; }
            ROOT="$2"
            shift
            ;;
        --help|-h)
            echo "Usage: scripts/check-layout.sh [--root DIR]"
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            exit 2
            ;;
    esac
    shift
done

[[ -d "$ROOT" ]] || { echo "Root directory not found: $ROOT" >&2; exit 1; }
pushd "$ROOT" >/dev/null
trap 'popd >/dev/null 2>&1 || true' EXIT

FAILURES=0

require_file() {
    local path="$1"
    if [[ ! -f "$path" ]]; then
        echo "Layout violation: missing required file: $path" >&2
        FAILURES=$((FAILURES + 1))
    fi
}

require_dir() {
    local path="$1"
    if [[ ! -d "$path" ]]; then
        echo "Layout violation: missing required directory: $path" >&2
        FAILURES=$((FAILURES + 1))
    fi
}

require_symlink_target() {
    local path="$1" expected="$2" actual
    if [[ ! -L "$path" ]]; then
        echo "Layout violation: expected root symlink: $path -> $expected" >&2
        FAILURES=$((FAILURES + 1))
        return
    fi
    actual="$(readlink "$path")"
    if [[ "$actual" != "$expected" ]]; then
        echo "Layout violation: root symlink $path points to $actual (expected $expected)" >&2
        FAILURES=$((FAILURES + 1))
    elif [[ ! -e "$path" ]]; then
        echo "Layout violation: root symlink $path target does not exist: $expected" >&2
        FAILURES=$((FAILURES + 1))
    fi
}

for path in \
    server/go.mod \
    server/go.sum \
    server/cmd/app-server/main.go \
    client/src/app/main.ts \
    client/src/app/App.vue \
    client/src/app/router.ts \
    client/src/api/client.ts \
    client/vite.config.ts \
    package.json \
    Dockerfile \
    Caddyfile.app \
    .dockerignore; do
    require_file "$path"
done

for pair in \
    ".dockerignore:web-deploy-env/templates/.dockerignore" \
    "Caddyfile:web-deploy-env/deploy/compose/Caddyfile" \
    "docker-compose.yml:web-deploy-env/deploy/compose/docker-compose.yml" \
    "deploy.sh:web-deploy-env/scripts/deploy.sh" \
    "down.sh:web-deploy-env/scripts/down.sh" \
    "backup.sh:web-deploy-env/scripts/backup.sh" \
    "restore.sh:web-deploy-env/scripts/restore.sh" \
    "remote-dev.sh:agent-dev-env/scripts/remote-dev.sh"; do
    require_symlink_target "${pair%%:*}" "${pair#*:}"
done
if [[ -L Dockerfile ]]; then
    require_symlink_target Dockerfile web-deploy-env/templates/Dockerfile.vite-go
fi
if [[ -e setup-host.sh || -L setup-host.sh ]]; then
    echo "Layout violation: root setup-host.sh must not exist; invoke the toolkit path instead" >&2
    FAILURES=$((FAILURES + 1))
fi

for path in \
    server/internal/auth \
    server/internal/media \
    server/internal/http \
    server/internal/clients; do
    require_dir "$path"
done

for path in \
    next.config.mjs next.config.ts next.config.js next.config.cjs \
    next-env.d.ts eslint.config.mjs eslint.config.js eslint.config.cjs \
    .eslintrc .eslintrc.js .eslintrc.cjs .eslintrc.json .eslintrc.yml .eslintrc.yaml \
    tsconfig.seed.json client/src/lib/schema.ts \
    client/src/app/globals.css; do
    if [[ -e "$path" ]]; then
        echo "Layout violation: forbidden legacy file present: $path" >&2
        FAILURES=$((FAILURES + 1))
    fi
done

if [[ -d src ]]; then
    echo "Layout violation: legacy root src/ directory present (SPA lives in client/src/)" >&2
    FAILURES=$((FAILURES + 1))
fi
for path in index.html vite.config.ts vitest.config.ts tsconfig.json tsconfig.test.json tsconfig.node.json; do
    if [[ -e "$path" ]]; then
        echo "Layout violation: legacy root SPA file present: $path (SPA lives in client/)" >&2
        FAILURES=$((FAILURES + 1))
    fi
done

while IFS= read -r -d '' path; do
    echo "Layout violation: forbidden legacy file present: $path" >&2
    FAILURES=$((FAILURES + 1))
done < <(find client/src/app -type f \( \
    -name 'page.tsx' -o -name 'route.ts' -o -name 'actions.ts' -o \
    -name 'layout.tsx' -o -name 'loading.tsx' -o -name 'error.tsx' -o \
    -name 'not-found.tsx' -o -name 'globals.css' \
\) -print0 2>/dev/null | sort -z)

if ((FAILURES > 0)); then
    echo "Layout check failed with ${FAILURES} violation(s)." >&2
    exit 1
fi

echo "Layout check passed."
