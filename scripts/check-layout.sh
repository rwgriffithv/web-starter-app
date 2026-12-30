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

for path in \
    server/go.mod \
    server/go.sum \
    server/cmd/app-server/main.go \
    src/app/main.ts \
    src/app/App.vue \
    src/app/router.ts \
    src/api/client.ts \
    package.json \
    vite.config.ts \
    Dockerfile \
    Caddyfile.app \
    .dockerignore; do
    require_file "$path"
done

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
    tsconfig.seed.json src/lib/schema.ts \
    src/app/globals.css; do
    if [[ -e "$path" ]]; then
        echo "Layout violation: forbidden legacy file present: $path" >&2
        FAILURES=$((FAILURES + 1))
    fi
done

while IFS= read -r -d '' path; do
    echo "Layout violation: forbidden legacy file present: $path" >&2
    FAILURES=$((FAILURES + 1))
done < <(find src/app -type f \( \
    -name 'page.tsx' -o -name 'route.ts' -o -name 'actions.ts' -o \
    -name 'layout.tsx' -o -name 'loading.tsx' -o -name 'error.tsx' -o \
    -name 'not-found.tsx' -o -name 'globals.css' \
\) -print0 2>/dev/null | sort -z)

if ((FAILURES > 0)); then
    echo "Layout check failed with ${FAILURES} violation(s)." >&2
    exit 1
fi

echo "Layout check passed."
