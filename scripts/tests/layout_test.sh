#!/usr/bin/env bash
#
# Fixture tests for scripts/check-layout.sh.
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
CHECKER="$PROJECT_DIR/scripts/check-layout.sh"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/layout-test-XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

PASS=0
FAIL=0

make_valid_root() {
    local root="$1"
    mkdir -p "$root"
    for dir in \
        server/internal/auth server/internal/media server/internal/http \
        server/internal/clients server/cmd/app-server client/src/app client/src/api; do
        mkdir -p "$root/$dir"
    done
    : > "$root/server/go.mod"
    : > "$root/server/go.sum"
    : > "$root/server/cmd/app-server/main.go"
    : > "$root/client/src/app/main.ts"
    : > "$root/client/src/app/App.vue"
    : > "$root/client/src/app/router.ts"
    : > "$root/client/src/api/client.ts"
    : > "$root/client/vite.config.ts"
    : > "$root/package.json"
    : > "$root/Dockerfile"
    : > "$root/Caddyfile.app"
    : > "$root/.dockerignore"
}

expect_pass() {
    local label="$1" root="$2"
    if bash "$CHECKER" --root "$root" >/dev/null 2>&1; then
        PASS=$((PASS + 1))
    else
        echo "FAIL: expected pass: $label" >&2
        FAIL=$((FAIL + 1))
    fi
}

expect_fail() {
    local label="$1" root="$2"
    if bash "$CHECKER" --root "$root" >/dev/null 2>&1; then
        echo "FAIL: expected failure: $label" >&2
        FAIL=$((FAIL + 1))
    else
        PASS=$((PASS + 1))
    fi
}

# 1. Valid fixture passes.
ROOT="$TMP_ROOT/valid"
make_valid_root "$ROOT"
expect_pass "valid layout" "$ROOT"

# 2. Missing required files/directories fail.
ROOT="$TMP_ROOT/missing-file"
make_valid_root "$ROOT"
rm "$ROOT/Caddyfile.app"
expect_fail "missing Caddyfile.app" "$ROOT"

ROOT="$TMP_ROOT/missing-dir"
make_valid_root "$ROOT"
rmdir "$ROOT/server/internal/auth"
expect_fail "missing required internal dir" "$ROOT"

ROOT="$TMP_ROOT/missing-client-config"
make_valid_root "$ROOT"
rm "$ROOT/client/vite.config.ts"
expect_fail "missing client/vite.config.ts" "$ROOT"

# 3. Root legacy configs fail.
for file in next.config.mjs next-env.d.ts eslint.config.mjs .eslintrc.json tsconfig.seed.json; do
    ROOT="$TMP_ROOT/root-$RANDOM"
    make_valid_root "$ROOT"
    : > "$ROOT/$file"
    expect_fail "forbidden root file $file" "$ROOT"
done

# 4. Legacy app files (nested) fail.
for file in page.tsx route.ts actions.ts layout.tsx loading.tsx error.tsx not-found.tsx globals.css; do
    ROOT="$TMP_ROOT/nested-$RANDOM"
    make_valid_root "$ROOT"
    mkdir -p "$ROOT/client/src/app/admin/users"
    : > "$ROOT/client/src/app/admin/users/$file"
    expect_fail "forbidden nested file $file" "$ROOT"
done

# 5. Legacy schema owner fails.
ROOT="$TMP_ROOT/schema"
make_valid_root "$ROOT"
mkdir -p "$ROOT/client/src/lib"
: > "$ROOT/client/src/lib/schema.ts"
expect_fail "legacy client/src/lib/schema.ts" "$ROOT"

# 6. Leftover root SPA paths fail.
ROOT="$TMP_ROOT/root-src"
make_valid_root "$ROOT"
mkdir -p "$ROOT/src/app"
: > "$ROOT/src/app/main.ts"
expect_fail "legacy root src/" "$ROOT"

for file in index.html vite.config.ts vitest.config.ts tsconfig.json tsconfig.test.json tsconfig.node.json; do
    ROOT="$TMP_ROOT/root-spa-$RANDOM"
    make_valid_root "$ROOT"
    : > "$ROOT/$file"
    expect_fail "legacy root SPA file $file" "$ROOT"
done

# 7. Valid Vue/Go layout still passes with extra allowed files.
ROOT="$TMP_ROOT/extra"
make_valid_root "$ROOT"
mkdir -p "$ROOT/client/src/features/messages/views"
: > "$ROOT/client/src/features/messages/views/MessagesView.vue"
expect_pass "allowed app files" "$ROOT"

echo "layout tests: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
