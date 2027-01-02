#!/usr/bin/env bash
#
# Framework Compose-only fixture contract test. Verifies the mandatory Compose
# baseline passes validators/deploy-contract.sh with no canonical k3s-values.yaml
# declaration and with Helm/yq intentionally unavailable/uninvoked.
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
WDE_ROOT="${PROJECT_ROOT}/web-deploy-env"
FIXTURE_SOURCE="${SCRIPT_DIR}/fixtures/compose-only-project"
strict_tools="${PARITY_REQUIRE_TOOLS:-0}"

fail_test() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}
skip_or_fail() {
    if [[ "$strict_tools" == "1" ]]; then
        fail_test "$*"
    fi
    printf 'SKIP: %s; Compose-only fixture contract test deferred.\n' "$*"
    exit 0
}

[[ -f "${WDE_ROOT}/scripts/validators/deploy-contract.sh" ]] ||
    fail_test "missing web-deploy-env validators/deploy-contract.sh"
command -v docker >/dev/null 2>&1 || skip_or_fail "Docker unavailable"
docker compose version >/dev/null 2>&1 || skip_or_fail "Docker Compose plugin unavailable"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fixture="${tmp}/compose-only"
cp -a "$FIXTURE_SOURCE" "$fixture"
mkdir -p "${fixture}/web-deploy-env"
cp -a "${WDE_ROOT}/scripts" "${WDE_ROOT}/deploy" "${WDE_ROOT}/docker" "${fixture}/web-deploy-env/"
fixture_root="${fixture}/web-deploy-env"

cat >"${fixture}/.env" <<'ENV'
DOMAIN=compose-only.example.invalid
TUNNEL_TOKEN=compose-only-tunnel-token
DEPLOYMENT_NAME=compose-only
POSTGRES_PASSWORD=compose-only-postgres
AUTH_DB_PASSWORD=compose-only-auth
APP_DB_PASSWORD=compose-only-app
AUTH_DATABASE_URL=postgres://auth_app:compose-only-auth@postgres:5432/auth?sslmode=disable
APP_DATABASE_URL=postgres://app_app:compose-only-app@postgres:5432/app?sslmode=disable
AUTH_API_TOKEN=compose-only-auth-token
ENV
for name in app seed auth; do
    : >"${fixture}/.env.${name}"
done
chmod 600 "${fixture}"/.env "${fixture}"/.env.*

# Fake K3s tooling records any accidental invocation and fails closed.
fake_bin="${tmp}/fake-k3s-tools"
mkdir -p "$fake_bin"
marker="${tmp}/k3s-tool-invoked"
for tool in helm yq; do
    cat >"${fake_bin}/${tool}" <<EOF
#!/usr/bin/env bash
printf '%s\n' "${tool}" >>"${marker}"
exit 99
EOF
    chmod +x "${fake_bin}/${tool}"
done

if ! PATH="${fake_bin}:$PATH" bash "${fixture_root}/scripts/validators/deploy-contract.sh" \
    --root "$fixture_root" --project-dir "$fixture" >"${tmp}/contract.out" 2>"${tmp}/contract.err"; then
    cat "${tmp}/contract.err" >&2
    fail_test "Compose-only fixture failed deploy-contract.sh"
fi
grep -Fq 'Compose-only; no canonical k3s-values.yaml declaration' "${tmp}/contract.out" ||
    fail_test "Compose-only fixture did not report the Compose-only profile"
[[ ! -e "$marker" ]] ||
    fail_test "Compose-only fixture invoked K3s tooling: $(cat "$marker")"

# The same fixture has no K3s declaration, so the K3s parity check must refuse
# it by name before requiring or invoking K3s tools.
set +e
PATH="${fake_bin}:$PATH" bash "${fixture_root}/scripts/validators/k3s-parity.sh" \
    --root "$fixture_root" --project-dir "$fixture" >"${tmp}/parity.out" 2>"${tmp}/parity.err"
status=$?
set -e
[[ "$status" != 0 ]] || fail_test "K3s parity should reject an undeclared Compose-only fixture"
grep -Eq 'canonical .*k3s-values.yaml is missing' "${tmp}/parity.err" ||
    fail_test "undeclared K3s parity refusal did not name canonical k3s-values.yaml: $(cat "${tmp}/parity.err")"
[[ ! -e "$marker" ]] ||
    fail_test "undeclared K3s parity invoked K3s tooling: $(cat "$marker")"

printf 'Compose-only fixture contract tests passed\n'
