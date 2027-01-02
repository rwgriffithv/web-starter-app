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
tmp_dir="$(mktemp -d)"
trap 'rm -f "$tmp_out"; rm -rf "$tmp_dir"' EXIT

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

# ---------------------------------------------------------------------------
# Parent --k3s --fleet raw-argv delegation to web-deploy-env/scripts/k3s/fleet.sh
# ---------------------------------------------------------------------------
expect_success "fleet help" ./setup.sh --k3s --fleet --help
grep -Fq "Usage: k3s/fleet.sh [options]" "$tmp_out" ||
    fail_test "fleet help did not come from the WDE fleet commander"

# Exact token order and repetition are normalized before forwarding.
expect_success "fleet help reversed tokens" ./setup.sh --fleet --help --k3s
grep -Fq "Usage: k3s/fleet.sh [options]" "$tmp_out" ||
    fail_test "reversed --fleet/--k3s did not delegate"
expect_success "fleet help repeated tokens" ./setup.sh --k3s --fleet --k3s --fleet --help
grep -Fq "Usage: k3s/fleet.sh [options]" "$tmp_out" ||
    fail_test "repeated --k3s/--fleet tokens did not delegate"

# Fleet path rejects parent-only modes and never falls through to parent parsing.
expect_failure "fleet rejects --check" "--check is not supported with --k3s --fleet" \
    ./setup.sh --k3s --fleet --check
expect_failure "fleet rejects --deploy-only" "--deploy-only is not supported with --k3s --fleet" \
    ./setup.sh --deploy-only --fleet --k3s
expect_failure "fleet rejects --check before commander" "--check is not supported with --k3s --fleet" \
    ./setup.sh --k3s --fleet --stage all --check

# Non-exact tokens are not treated as fleet mode; normal parent parsing applies.
expect_failure "non-exact fleet token stays parent" "Unknown option" ./setup.sh --k3s --fleet=yes
expect_failure "exact --k3s without --fleet stays parent" "Unknown option" ./setup.sh --k3s --fleet=false --check

# Remaining arguments are forwarded unchanged to the commander.
expect_failure "fleet forwards unknown option" "unknown option: --unknown" \
    ./setup.sh --k3s --fleet --unknown
expect_failure "fleet forwards --stage" "invalid --stage 'nope'" \
    ./setup.sh --k3s --fleet --stage nope
expect_failure "fleet commander validates --values" "K3s values file not found" \
    ./setup.sh --k3s --fleet --values missing.yaml

# Fleet dry-run is local validation only, resolves relative paths from the
# project root (even from another cwd), and does not run the parent env append.
# Values validation requires the mandatory K3s yq prerequisite; when yq is not
# installed locally, the dry-run execution corpus is deferred to CI/host.
if command -v yq >/dev/null 2>&1; then
    env_before="$(sha256sum .env.app .env.seed 2>/dev/null || true)"
    expect_success "fleet dry-run all" ./setup.sh --k3s --fleet \
        --remote-dir "$ROOT" --values web-deploy-env/deploy/k3s/values/starter-values.yaml
    grep -Fq "DRY RUN (local validation only" "$tmp_out" ||
        fail_test "fleet dry-run banner missing"
    grep -Fq "values: web-deploy-env/deploy/k3s/values/starter-values.yaml (sha256 " "$tmp_out" ||
        fail_test "fleet dry-run did not preserve relative values path"
    grep -Fq "action=deploy host=node-b" "$tmp_out" ||
        fail_test "fleet dry-run all plan missing deploy step"
    if [[ -e web-deploy-env/.state/k3s-fleet.lock ]]; then
        fail_test "fleet dry-run must not create the execute lock"
    fi
    (
        cd "$tmp_dir"
        "$ROOT/setup.sh" --k3s --fleet --remote-dir "$ROOT" \
            --values web-deploy-env/deploy/k3s/values/starter-values.yaml --stage down
    ) >"$tmp_out" 2>&1 || {
        cat "$tmp_out" >&2
        fail_test "fleet dry-run from another cwd failed"
    }
    grep -Fq "DRY RUN (local validation only" "$tmp_out" ||
        fail_test "fleet dry-run from another cwd missing banner"
    grep -Fq "action=down host=node-b" "$tmp_out" ||
        fail_test "fleet dry-run from another cwd plan missing down step"
    env_after="$(sha256sum .env.app .env.seed 2>/dev/null || true)"
    [[ "$env_before" == "$env_after" ]] ||
        fail_test "fleet path modified parent env files"
else
    printf 'SKIP: yq not available; fleet dry-run execution checks deferred to CI/host.\n'
fi

# The fleet path requires an already present executable WDE checkout; it must
# not initialize submodules or fall back to parent setup.
mkdir -p "$tmp_dir/absent"
cp setup.sh "$tmp_dir/absent/setup.sh"
chmod +x "$tmp_dir/absent/setup.sh"
expect_failure "fleet requires present WDE checkout" "K3s fleet commander is not available" \
    "$tmp_dir/absent/setup.sh" --k3s --fleet --help
grep -Fq "No submodule network/init was attempted" "$tmp_out" ||
    fail_test "fleet missing-checkout diagnostic should explain no submodule init"
if [[ -e "$tmp_dir/absent/web-deploy-env" ]]; then
    fail_test "fleet missing-checkout path must not create web-deploy-env"
fi
expect_failure "fleet missing WDE still rejects --check first" "--check is not supported with --k3s --fleet" \
    "$tmp_dir/absent/setup.sh" --k3s --fleet --check
mkdir -p "$tmp_dir/nonexec/web-deploy-env/scripts/k3s"
cp setup.sh "$tmp_dir/nonexec/setup.sh"
chmod +x "$tmp_dir/nonexec/setup.sh"
printf '#!/usr/bin/env bash\nexit 0\n' >"$tmp_dir/nonexec/web-deploy-env/scripts/k3s/fleet.sh"
chmod 644 "$tmp_dir/nonexec/web-deploy-env/scripts/k3s/fleet.sh"
expect_failure "fleet requires executable WDE checkout" "K3s fleet commander is not available" \
    "$tmp_dir/nonexec/setup.sh" --k3s --fleet --help

if [[ -e setup-host.sh || -L setup-host.sh ]]; then
    fail_test "root setup-host.sh must not exist"
fi

printf 'setup modes tests passed\n'
