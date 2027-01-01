#!/usr/bin/env bash
#
# Parent setup.sh mode and contract-check tests. Read-only: never initializes
# submodules, touches state, or runs lifecycle stages.
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
cd "$ROOT"

tmp_out="$(mktemp)"
trap 'rm -f "$tmp_out"' EXIT

fail_test() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

expect_success() {
    local label="$1"
    shift
    "$@" >"$tmp_out" 2>&1 || {
        cat "$tmp_out" >&2
        fail_test "$label failed"
    }
}

expect_failure() {
    local label="$1" pattern="$2"
    shift 2
    if "$@" >"$tmp_out" 2>&1; then
        fail_test "$label unexpectedly succeeded"
    fi
    grep -Eq -- "$pattern" "$tmp_out" || {
        cat "$tmp_out" >&2
        fail_test "$label did not report: $pattern"
    }
}

expect_success "default contract check" ./setup.sh --check
expect_success "Compose deploy-only contract check" ./setup.sh --deploy-only --check
expect_success "K3s contract check" ./setup.sh --k3s --check
expect_success "K3s setup-host stage check" ./setup.sh --k3s --check --stage setup-host
expect_success "K3s bootstrap stage check" \
    ./setup.sh --k3s --check --values web-deploy-env/deploy/k3s/values/starter-values.yaml --stage bootstrap

expect_failure "stage without --k3s" "only valid with --k3s" ./setup.sh --stage bootstrap --check
expect_failure "values without --k3s" "only valid with --k3s" ./setup.sh --values missing.yaml --check
expect_failure "invalid stage" "Invalid --stage" ./setup.sh --k3s --stage invalid --check
expect_failure "missing values file" "values file not found" ./setup.sh --k3s --values missing.yaml --check
expect_failure "unknown option" "Unknown option" ./setup.sh --unknown

if [[ -e setup-host.sh || -L setup-host.sh ]]; then
    fail_test "root setup-host.sh must not exist"
fi

printf 'setup modes tests passed\n'
