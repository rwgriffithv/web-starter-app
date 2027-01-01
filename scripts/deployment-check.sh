#!/usr/bin/env bash
#
# scripts/deployment-check.sh
#
# Read-only operator checks for the deployed web-starter-app stack. All output
# is mirrored to a gitignored log file under ./logs/ by default.
#
# Run on the Docker host (not inside the devcontainer):
#   ./scripts/deployment-check.sh
#   ./scripts/deployment-check.sh --log ./logs/my-deployment-check.log
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

usage() {
  cat <<'EOF'
Usage: scripts/deployment-check.sh [--log FILE]

Runs read-only checks against the current web-starter-app deployment and saves
the complete output to a log file.

Options:
  --log FILE   Write the log to FILE (appended if it already exists)
  -h, --help   Show this help

Default log:
  ./logs/deployment-check-YYYYMMDDTHHMMSSZ.log
EOF
}

LOG_FILE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --log)
      [[ $# -ge 2 ]] || {
        printf 'Missing value for --log\n' >&2
        exit 1
      }
      LOG_FILE="$2"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown option: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
  shift
done

if [[ ! -f "$PROJECT_DIR/web-deploy-env/scripts/lib/logging.sh" || ! -f "$PROJECT_DIR/web-deploy-env/scripts/lib/env.sh" ]]; then
  printf 'Missing web-deploy-env libraries; run git submodule update --init --recursive in %s\n' "$PROJECT_DIR" >&2
  exit 1
fi

# Sourced libraries are committed helper files; the path is resolved at runtime.
# shellcheck source=../web-deploy-env/scripts/lib/logging.sh
# shellcheck disable=SC1091
source "$PROJECT_DIR/web-deploy-env/scripts/lib/logging.sh"
# shellcheck source=../web-deploy-env/scripts/lib/env.sh
# shellcheck disable=SC1091
source "$PROJECT_DIR/web-deploy-env/scripts/lib/env.sh"

if [[ -z "$LOG_FILE" ]]; then
  LOG_FILE="$PROJECT_DIR/logs/deployment-check-$(date -u +%Y%m%dT%H%M%SZ).log"
elif [[ "$LOG_FILE" != /* ]]; then
  LOG_FILE="$PWD/$LOG_FILE"
fi
mkdir -p "$(dirname -- "$LOG_FILE")"
umask 077
: >> "$LOG_FILE"

# Mirror stdout and stderr to the console and the log file.
exec > >(tee -a "$LOG_FILE") 2>&1

cleanup() {
  local rc=$?
  trap - EXIT
  info "Log saved to: $LOG_FILE"
  exit "$rc"
}
trap cleanup EXIT

PASS_COUNT=0
FAIL_COUNT=0
WARN_COUNT=0

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  success "$*"
}

fail_check() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  warn "FAIL: $*"
}

warn_check() {
  WARN_COUNT=$((WARN_COUNT + 1))
  warn "WARN: $*"
}

run_check() {
  local label="$1"
  shift
  if "$@"; then
    pass "$label"
  else
    fail_check "$label"
  fi
}

env_or_default() {
  local key="$1"
  local default="${2:-}"
  local value
  if value="$(env_value "$PROJECT_DIR/.env" "$key" 2>/dev/null)"; then
    printf '%s\n' "$value"
  else
    printf '%s\n' "$default"
  fi
}

resolve_project_path() {
  local path="$1"
  if [[ "$path" = /* ]]; then
    printf '%s\n' "$path"
  else
    printf '%s/%s\n' "$PROJECT_DIR" "${path#./}"
  fi
}

service_cid() {
  "${compose_cmd[@]}" ps -q "$1" | head -n1
}

http_code() {
  curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "$1" || true
}

http_headers() {
  curl -sS --max-time 20 -D - -o /dev/null "$1" | tr -d '\r' || true
}

header_value() {
  local headers="$1" name="$2"
  printf '%s\n' "$headers" | awk -v name="$name" '
    BEGIN { name = tolower(name) }
    {
      sep = index($0, ":")
      if (sep == 0) next
      key = tolower(substr($0, 1, sep - 1))
      if (key != name) next
      value = substr($0, sep + 1)
      sub(/^[[:space:]]+/, "", value)
      print tolower(value)
      exit
    }
  '
}

container_env_value() {
  local cid="$1" key="$2"
  docker inspect "$cid" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null |
    awk -v prefix="${key}=" 'index($0, prefix) == 1 { print substr($0, length(prefix) + 1); exit }' || true
}

check_env_presence() {
  local svc="$1" key="$2" want="$3" cid value
  cid="$(service_cid "$svc")"
  if [[ -z "$cid" ]]; then
    warn "No container found for $svc"
    return 1
  fi
  value="$(container_env_value "$cid" "$key")"
  if [[ "$want" == "present" ]]; then
    if [[ -n "$value" ]]; then
      info "OK: $key is present in $svc"
      return 0
    fi
    warn "$key must be present and non-empty in $svc"
    return 1
  fi
  if [[ -n "$value" ]]; then
    warn "$key must not be present in $svc"
    return 1
  fi
  info "OK: $key is absent from $svc"
}

section "Deployment check"
info "Project: $PROJECT_DIR"
info "Started: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [[ ! -f "$PROJECT_DIR/.env" ]]; then
  fail "Missing .env in $PROJECT_DIR"
fi
if [[ ! -f "$PROJECT_DIR/docker-compose.yml" ]]; then
  fail "Missing docker-compose.yml in $PROJECT_DIR; run ./web-deploy-env/scripts/bootstrap.sh"
fi

DOMAIN="$(env_or_default DOMAIN "")"
DEPLOYMENT_NAME="$(env_or_default DEPLOYMENT_NAME "")"
IMAGE_REGISTRY="$(env_or_default IMAGE_REGISTRY "local")"
APP_SERVER_PORT_NUM="$(env_or_default APP_SERVER_PORT "3000")"
MEDIA_PORT_NUM="$(env_or_default MEDIA_PORT "8081")"
AUTH_PORT_NUM="$(env_or_default AUTH_PORT "8082")"
SPEECH_PORT_NUM="$(env_or_default SPEECH_PORT "8083")"
MESSAGE_PORT_NUM="$(env_or_default MESSAGE_PORT "8084")"

if [[ -z "$DOMAIN" || -z "$DEPLOYMENT_NAME" ]]; then
  fail ".env must contain DOMAIN and DEPLOYMENT_NAME; run ./deploy.sh first"
fi
info "Domain: $DOMAIN"
info "Deployment: $DEPLOYMENT_NAME"

compose_cmd=(
  docker compose
  -p "$DEPLOYMENT_NAME"
  -f "$PROJECT_DIR/docker-compose.yml"
  --project-directory "$PROJECT_DIR"
  --env-file "$PROJECT_DIR/.env"
)

check_docker() {
  command -v docker >/dev/null 2>&1 || return 1
  "${compose_cmd[@]}" version >/dev/null 2>&1
}

section "Prerequisites"
if check_docker; then
  pass "Docker CLI and Compose v2 are available"
else
  fail_check "Docker CLI and Compose v2 are available"
  fail "Cannot continue without Docker and Docker Compose v2 on the host"
fi

check_stack_status() {
  local ok=0
  local name service state health svc ps_out line seed_line
  info "Compose service status:"
  printf '%-52s %-10s %-10s %s\n' "NAME" "SERVICE" "STATE" "HEALTH"
  "${compose_cmd[@]}" ps --all --format '{{.Name}}\t{{.Service}}\t{{.State}}\t{{.Health}}' |
    while IFS=$'\t' read -r name service state health; do
      printf '%-52s %-10s %-10s %s\n' "$name" "$service" "$state" "${health:--}"
    done
  ps_out="$("${compose_cmd[@]}" ps --all --format '{{.Service}}|{{.State}}|{{.Health}}')" || return 1

  for svc in postgres app media auth speech message caddy; do
    line="$(printf '%s\n' "$ps_out" | awk -F'|' -v s="$svc" '$1 == s { print; exit }')"
    if [[ -z "$line" ]]; then
      warn "Missing service: $svc"
      ok=1
      continue
    fi
    IFS='|' read -r _ state health <<<"$line"
    if [[ "$state" != "running" || "$health" != "healthy" ]]; then
      warn "Service $svc is not healthy: state=$state health=${health:-none}"
      ok=1
    fi
  done

  line="$(printf '%s\n' "$ps_out" | awk -F'|' '$1 == "tunnel" { print; exit }')"
  if [[ -z "$line" ]]; then
    warn "Missing service: tunnel"
    ok=1
  else
    IFS='|' read -r _ state health <<<"$line"
    if [[ "$state" != "running" ]]; then
      warn "Service tunnel is not running: state=$state"
      ok=1
    fi
  fi

  seed_line="$(printf '%s\n' "$ps_out" | awk -F'|' '$1 == "seed" { print; exit }')"
  if [[ -n "$seed_line" ]]; then
    warn "Leftover stopped seed container found; deploy.sh should use run --rm"
    ok=1
  fi
  key_line="$(printf '%s\n' "$ps_out" | awk -F'|' '$1 == "auth-keys" { print; exit }')"
  if [[ -n "$key_line" ]]; then
    warn "Leftover stopped auth-keys container found; use run --rm"
    ok=1
  fi

  while IFS= read -r svc; do
    [[ -z "$svc" || "$svc" == "seed" ]] && continue
    case "$svc" in
      postgres|app|media|auth|speech|message|caddy|tunnel) ;;
      *)
        warn "Unexpected Compose service container present: $svc"
        ok=1
        ;;
    esac
  done < <(printf '%s\n' "$ps_out" | awk -F'|' '{ print $1 }' | sort -u)
  return "$ok"
}

section "Stack status and images"
run_check "All long-running services are healthy/running" check_stack_status

check_images() {
  local ok=0 svc image expected_tunnel expected_caddy expected_postgres base cid local_id container_id
  local expected_tunnel_id actual_tunnel_id actual_caddy actual_postgres
  local expected_postgres_id actual_postgres_id compose_images
  compose_images="$("${compose_cmd[@]}" config --images 2>/dev/null || true)"
  for svc in app media auth speech message caddy; do
    image="${IMAGE_REGISTRY}/${DEPLOYMENT_NAME}-${svc}:latest"
    local_id="$(docker image inspect "$image" --format '{{.Id}}' 2>/dev/null || true)"
    if [[ -z "$local_id" ]]; then
      warn "Missing image: $image"
      ok=1
      continue
    fi
    info "Image present: $image ($local_id)"
    cid="$(service_cid "$svc")"
    container_id="$(docker inspect "$cid" --format '{{.Image}}' 2>/dev/null || true)"
    if [[ -z "$cid" || "$container_id" != "$local_id" ]]; then
      warn "$svc container is not using the current $image image"
      ok=1
    else
      info "OK: $svc container uses current $image"
    fi
  done
  for base in web-deploy-ts-base web-deploy-go-base; do
    image="${IMAGE_REGISTRY}/${base}:latest"
    if docker image inspect "$image" >/dev/null 2>&1; then
      info "Base image present: $image"
    else
      warn "Missing base image: $image"
      ok=1
    fi
  done

  expected_postgres="$(printf '%s\n' "$compose_images" | awk '!found && /(^|\/)postgres(:|@)/ { print; found = 1 }')"
  cid="$(service_cid postgres)"
  actual_postgres="$(docker inspect "$cid" --format '{{.Config.Image}}' 2>/dev/null || true)"
  expected_postgres_id="$(docker image inspect "$expected_postgres" --format '{{.Id}}' 2>/dev/null || true)"
  actual_postgres_id="$(docker inspect "$cid" --format '{{.Image}}' 2>/dev/null || true)"
  info "PostgreSQL image: ${actual_postgres:-unknown} (expected ${expected_postgres:-unknown})"
  if [[ -z "$expected_postgres" ]]; then
    warn "Could not resolve the expected PostgreSQL image from rendered Compose configuration"
    ok=1
  elif [[ "$actual_postgres" != "$expected_postgres" ||
    -z "$expected_postgres_id" || "$actual_postgres_id" != "$expected_postgres_id" ]]; then
    warn "PostgreSQL container is not using the current compose-pinned image"
    ok=1
  else
    info "OK: postgres container uses current $expected_postgres"
  fi

  expected_tunnel="$(printf '%s\n' "$compose_images" | awk '!found && /(^|\/)cloudflare\/cloudflared(:|@)/ { print; found = 1 }')"
  cid="$(service_cid tunnel)"
  actual_tunnel="$(docker inspect "$cid" --format '{{.Config.Image}}' 2>/dev/null || true)"
  expected_tunnel_id="$(docker image inspect "$expected_tunnel" --format '{{.Id}}' 2>/dev/null || true)"
  actual_tunnel_id="$(docker inspect "$cid" --format '{{.Image}}' 2>/dev/null || true)"
  info "Tunnel image: ${actual_tunnel:-unknown} (expected ${expected_tunnel:-unknown})"
  if [[ -z "$expected_tunnel" ]]; then
    warn "Could not resolve the expected Tunnel image from rendered Compose configuration"
    ok=1
  elif [[ "$actual_tunnel" != "$expected_tunnel" ||
    -z "$expected_tunnel_id" || "$actual_tunnel_id" != "$expected_tunnel_id" ]]; then
    warn "Tunnel container is not using the current compose-pinned image"
    ok=1
  else
    info "OK: tunnel container uses current $expected_tunnel"
  fi

  expected_caddy="${IMAGE_REGISTRY}/${DEPLOYMENT_NAME}-caddy:latest"
  actual_caddy="$(docker inspect "$(service_cid caddy)" --format '{{.Config.Image}}' 2>/dev/null || true)"
  info "Caddy image: ${actual_caddy:-unknown} (expected ${expected_caddy:-unknown})"
  if [[ "$actual_caddy" != "$expected_caddy" ]]; then
    warn "Caddy container is not using the deployment-built Caddy image"
    ok=1
  fi
  return "$ok"
}
run_check "Expected deployment/base images exist and containers use current images" check_images

check_runtime_versions() {
  local ok=0 svc os_release os_id os_version uid gid stale
  for svc in app auth media speech message; do
    os_release="$("${compose_cmd[@]}" exec -T "$svc" cat /etc/os-release 2>/dev/null || true)"
    os_id="$(printf '%s\n' "$os_release" | sed -n 's/^ID=//p' | head -n1 | tr -d '"')"
    os_version="$(printf '%s\n' "$os_release" | sed -n 's/^VERSION_ID=//p' | head -n1 | tr -d '"')"
    info "$svc base OS: ${os_id:-unknown} ${os_version:-unknown}"
    if [[ "$os_id" != "debian" || "$os_version" != "13" ]]; then
      warn "$svc runtime is not Debian 13"
      ok=1
    fi
    uid="$("${compose_cmd[@]}" exec -T "$svc" id -u 2>/dev/null | tr -d '[:space:]' || true)"
    gid="$("${compose_cmd[@]}" exec -T "$svc" id -g 2>/dev/null | tr -d '[:space:]' || true)"
    info "$svc runtime UID/GID: ${uid:-unknown}/${gid:-unknown}"
    if [[ "$uid" != "1000" || "$gid" != "1000" ]]; then
      warn "$svc runtime must run as UID/GID 1000:1000"
      ok=1
    fi
  done

  for svc in app caddy; do
    if "${compose_cmd[@]}" exec -T "$svc" sh -c 'command -v node >/dev/null 2>&1'; then
      warn "$svc image contains a Node runtime"
      ok=1
    else
      info "OK: $svc image contains no Node runtime"
    fi
  done
  if "${compose_cmd[@]}" exec -T caddy sh -c 'command -v go >/dev/null 2>&1'; then
    warn "Caddy image contains a Go toolchain"
    ok=1
  else
    info "OK: caddy image contains no Go toolchain"
  fi

  for svc in app caddy; do
    for stale in PORT APP_PORT APP_VITE_PORT; do
      if [[ -n "$(container_env_value "$(service_cid "$svc")" "$stale")" ]]; then
        warn "$svc still receives stale port variable $stale; use APP_SERVER_PORT"
        ok=1
      else
        info "OK: $svc does not receive stale port variable $stale"
      fi
    done
  done

  if "${compose_cmd[@]}" exec -T app sh -c 'test -x /app/server && test -x /app/start && test -x /app/healthcheck && test -x /app/seed'; then
    info "OK: app image provides the app-service contract executables"
  else
    warn "App image is missing /app/server, /app/start, /app/healthcheck, or /app/seed"
    ok=1
  fi

  if "${compose_cmd[@]}" exec -T caddy sh -c 'test -f /srv/app/index.html && test -d /srv/app/assets && find /srv/app/assets -type f | grep -q .'; then
    info "OK: caddy image contains baked SPA index and hashed assets at /srv/app"
  else
    warn "Caddy image is missing /srv/app/index.html or /srv/app/assets files"
    ok=1
  fi
  return "$ok"
}
run_check "Runtime versions, app contract, non-root users, and no-Node checks pass" check_runtime_versions

check_internal_health() {
  local ok=0 output svc url
  if ! "${compose_cmd[@]}" exec -T app /app/healthcheck; then
    warn "App /app/healthcheck failed"
    ok=1
  else
    info "OK: app /app/healthcheck passed"
  fi

  output="$("${compose_cmd[@]}" exec -T caddy wget -qO- http://localhost:80/healthz 2>/dev/null || true)"
  info "Caddy local health: ${output:-error}"
  if [[ "$output" != "ok" ]]; then
    warn "Caddy local health check failed"
    ok=1
  fi

  if "${compose_cmd[@]}" exec -T postgres pg_isready -U "$(env_or_default POSTGRES_USER postgres)" -d postgres >/dev/null 2>&1; then
    info "OK: postgres pg_isready passed"
  else
    warn "PostgreSQL did not report ready"
    ok=1
  fi

  info "Internal service health from caddy:"
  for spec in \
    "app|http://app:${APP_SERVER_PORT_NUM}/api/health" \
    "auth|http://auth:${AUTH_PORT_NUM}/healthz" \
    "media|http://media:${MEDIA_PORT_NUM}/healthz" \
    "speech|http://speech:${SPEECH_PORT_NUM}/speech/healthz" \
    "message|http://message:${MESSAGE_PORT_NUM}/healthz"; do
    IFS='|' read -r svc url <<<"$spec"
    output="$("${compose_cmd[@]}" exec -T caddy wget -qO- -T 5 "$url" 2>/dev/null || true)"
    if [[ -z "$output" ]]; then
      warn "$svc health check failed at $url"
      ok=1
      continue
    fi
    info "$svc: $output"
    if [[ "$svc" == "app" || "$svc" == "speech" ]] && [[ "$output" != *'"status":"ok"'* ]]; then
      warn "$svc health endpoint did not report status ok"
      ok=1
    fi
  done
  return "$ok"
}
run_check "Internal health endpoints and inter-service connectivity pass" check_internal_health

check_credentials() {
  local ok=0 svc key
  local services=(app media auth speech message caddy tunnel)

  for svc in "${services[@]}"; do
    if ! check_env_presence "$svc" POSTGRES_PASSWORD absent; then ok=1; fi
    if ! check_env_presence "$svc" AUTH_DB_PASSWORD absent; then ok=1; fi
    if ! check_env_presence "$svc" MEDIA_DB_PASSWORD absent; then ok=1; fi
    if ! check_env_presence "$svc" MESSAGE_DB_PASSWORD absent; then ok=1; fi
    if ! check_env_presence "$svc" SPEECH_DB_PASSWORD absent; then ok=1; fi
    if ! check_env_presence "$svc" APP_DB_PASSWORD absent; then ok=1; fi
    if [[ "$svc" == app || "$svc" == media || "$svc" == auth || "$svc" == speech || "$svc" == message ]]; then
      if ! check_env_presence "$svc" DATABASE_URL present; then ok=1; fi
    else
      if ! check_env_presence "$svc" DATABASE_URL absent; then ok=1; fi
    fi
    if ! check_env_presence "$svc" ADMIN_PASSWORD absent; then ok=1; fi
    if ! check_env_presence "$svc" TUNNEL_TOKEN "$([[ "$svc" == tunnel ]] && printf present || printf absent)"; then ok=1; fi
    if ! check_env_presence "$svc" MESSAGE_CONTENT_KEY "$([[ "$svc" == app ]] && printf present || printf absent)"; then ok=1; fi
    if ! check_env_presence "$svc" MESSAGE_CURSOR_KEY "$([[ "$svc" == message ]] && printf present || printf absent)"; then ok=1; fi
  done

  for key in POSTGRES_PASSWORD AUTH_DB_PASSWORD MEDIA_DB_PASSWORD MESSAGE_DB_PASSWORD SPEECH_DB_PASSWORD APP_DB_PASSWORD; do
    if ! check_env_presence postgres "$key" present; then ok=1; fi
  done
  for key in DATABASE_URL ADMIN_PASSWORD TUNNEL_TOKEN MESSAGE_CONTENT_KEY MESSAGE_CURSOR_KEY \
    MEDIA_API_TOKEN AUTH_API_TOKEN SPEECH_API_TOKEN MESSAGE_API_TOKEN; do
    if ! check_env_presence postgres "$key" absent; then ok=1; fi
  done

  for key in MEDIA_API_TOKEN AUTH_API_TOKEN SPEECH_API_TOKEN MESSAGE_API_TOKEN; do
    local owner="${key%%_API_TOKEN}"
    owner="${owner,,}"
    for svc in "${services[@]}"; do
      if [[ "$svc" == app || "$svc" == "$owner" ]]; then
        if ! check_env_presence "$svc" "$key" present; then ok=1; fi
      else
        if ! check_env_presence "$svc" "$key" absent; then ok=1; fi
      fi
    done
  done
  return "$ok"
}
run_check "Service tokens, seed credentials, and message keys are isolated" check_credentials

check_message_schema() {
  local postgres_user result
  postgres_user="$(env_or_default POSTGRES_USER "postgres")"
  if ! result="$("${compose_cmd[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 --no-psqlrc \
    -U "$postgres_user" -d message -tAc \
    "SELECT CASE WHEN to_regclass('public.groups') IS NULL THEN 'missing-groups-table' WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'groups' AND column_name = 'kind') THEN 'stale-kind-column' ELSE 'current' END" \
    2>/dev/null | tr -d '[:space:]')"; then
    warn "Could not query the message PostgreSQL schema"
    return 1
  fi
  info "Message schema check: ${result:-empty}"
  if [[ "$result" == "current" ]]; then
    return 0
  fi
  if [[ "$result" == "stale-kind-column" ]]; then
    warn "The message database has the unsupported old groups.kind column; use deploy.sh --reset-schemas or restore the current shape."
  else
    warn "Message database does not have the current schema (${result:-empty}); run deploy.sh --reset-schemas on a fresh supported shape."
  fi
  return 1
}
run_check "Message database uses the current schema" check_message_schema

check_public_routes() {
  local ok=0 path code headers status cache_control body asset_path asset_headers asset_code
  for path in /healthz /api/health /auth/anything /message/anything /media/api/v1/settings /speech/api/v1/settings /speech/healthz /assets/missing-check.js; do
    code="$(http_code "https://${DOMAIN}${path}")"
    info "GET ${path} -> ${code:-error} (expect 404)"
    if [[ "$code" != "404" ]]; then
      warn "Expected 404 for ${path}, got ${code:-error}"
      ok=1
    fi
  done

  # SPA routes, including /admin and unknown client routes, return index.html
  # with HTTP 200. Admin protection is enforced by the Vue router after the
  # app loads, not by an HTTP redirect.
  for path in / /about /features /features/speech /login /messages /admin /admin/users /deployment-check-missing-route; do
    code="$(http_code "https://${DOMAIN}${path}")"
    info "GET ${path} -> ${code:-error} (expect 200)"
    if [[ "$code" != "200" ]]; then
      warn "Expected 200 for ${path}, got ${code:-error}"
      ok=1
    fi
  done

  headers="$(http_headers "https://${DOMAIN}/")"
  status="$(printf '%s\n' "$headers" | head -n1 | awk '{print $2}')"
  cache_control="$(header_value "$headers" Cache-Control)"
  info "Root cache policy: ${cache_control:-none} (expect no-cache)"
  if [[ "$status" != "200" || "$cache_control" != *"no-cache"* ]]; then
    warn "Root document is not served with Cache-Control: no-cache"
    ok=1
  fi

  body="$(curl -sS --max-time 20 "https://${DOMAIN}/" || true)"
  if [[ "$body" == *'<div id="app">'* ]]; then
    info "OK: root serves the SPA index document"
  else
    warn "Root response does not contain the SPA index document"
    ok=1
  fi
  asset_path="$(printf '%s' "$body" | grep -oE '/assets/[A-Za-z0-9._-]+' | head -n1 || true)"
  if [[ -z "$asset_path" ]]; then
    warn "Root HTML does not reference a hashed /assets/ file"
    ok=1
  else
    asset_headers="$(http_headers "https://${DOMAIN}${asset_path}")"
    asset_code="$(printf '%s\n' "$asset_headers" | head -n1 | awk '{print $2}')"
    cache_control="$(header_value "$asset_headers" Cache-Control)"
    info "Hashed asset ${asset_path}: status=${asset_code:-error} cache-control=${cache_control:-none}"
    if [[ "$asset_code" != "200" || "$cache_control" != *"immutable"* || "$cache_control" != *"max-age=31536000"* ]]; then
      warn "Hashed assets are not served 200 with immutable one-year caching"
      ok=1
    fi
  fi

  code="$(curl -sSL --max-time 25 -o /dev/null -w '%{http_code}' "http://${DOMAIN}/" || true)"
  info "GET http://${DOMAIN}/ followed -> ${code:-error} (expect 200)"
  if [[ "$code" != "200" ]]; then
    warn "HTTP-to-HTTPS public site check failed"
    ok=1
  fi
  return "$ok"
}
run_check "Public routing, hidden paths, SPA fallback, and cache policy are correct" check_public_routes

check_security_headers() {
  local ok=0 headers header
  headers="$(curl -sS --max-time 20 -D - -o /dev/null "https://${DOMAIN}/" || true)"
  local status_line
  status_line="$(printf '%s\n' "$headers" | head -n1 | tr -d '\r')"
  info "Root response: ${status_line:-no response}"
  if [[ "$status_line" != *" 200"* ]]; then
    warn "Root page did not return 200"
    ok=1
  fi
  for header in strict-transport-security x-content-type-options x-frame-options referrer-policy permissions-policy content-security-policy; do
    if printf '%s\n' "$headers" | tr -d '\r' | grep -qi "^${header}:"; then
      info "Header present: $header"
    else
      warn "Missing security header: $header"
      ok=1
    fi
  done
  return "$ok"
}
run_check "Public security headers are present" check_security_headers

check_public_auth_surfaces() {
  local ok=0 jwks_code jwks_body key_count session_body headers cache_control code
  jwks_code="$(http_code "https://${DOMAIN}/.well-known/jwks.json")"
  jwks_body="$(curl -sS --max-time 20 "https://${DOMAIN}/.well-known/jwks.json" || true)"
  key_count="$(printf '%s' "$jwks_body" | grep -o '"kty"' | wc -l | tr -d '[:space:]')"
  info "JWKS status=${jwks_code:-error} keys=${key_count}"
  if [[ "$jwks_code" != "200" || "$key_count" -lt 1 ]]; then
    warn "JWKS endpoint is not serving keys"
    ok=1
  fi

  headers="$(http_headers "https://${DOMAIN}/api/auth/session")"
  cache_control="$(header_value "$headers" Cache-Control)"
  info "Session cache policy: ${cache_control:-none} (expect no-store)"
  if [[ "$cache_control" != *"no-store"* ]]; then
    warn "Session API response is missing Cache-Control: no-store"
    ok=1
  fi
  session_body="$(curl -sS --max-time 20 "https://${DOMAIN}/api/auth/session" || true)"
  info "Unauthenticated session probe: ${session_body:-error}"
  if [[ "$session_body" != *'"authenticated":false'* ]]; then
    warn "Unauthenticated session probe did not return authenticated:false"
    ok=1
  fi

  code="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -X POST "https://${DOMAIN}/api/speech/capability" || true)"
  info "POST /api/speech/capability -> ${code:-error} (expect 401)"
  if [[ "$code" != "401" ]]; then
    warn "Unauthenticated speech capability endpoint did not return 401"
    ok=1
  fi

  code="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' \
    -X POST -H 'Content-Type: application/json' \
    -d '{"visibility":"public"}' \
    "https://${DOMAIN}/api/admin/media/upload-capability" || true)"
  info "POST /api/admin/media/upload-capability -> ${code:-error} (expect 401)"
  if [[ "$code" != "401" ]]; then
    warn "Unauthenticated media upload capability endpoint did not return 401"
    ok=1
  fi

  code="$(curl --http1.1 -sS --max-time 20 -o /dev/null -w '%{http_code}' \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
    -H 'Sec-WebSocket-Protocol: speech.v1, bearer.invalid' \
    -H "Origin: https://${DOMAIN}" \
    "https://${DOMAIN}/speech/recognition" || true)"
  info "Unauthenticated speech WebSocket handshake -> ${code:-error} (expect 401)"
  if [[ "$code" != "401" ]]; then
    warn "Speech WebSocket handshake did not return 401 from speech service"
    ok=1
  fi
  return "$ok"
}
run_check "Public auth/JWKS/capability surfaces fail closed" check_public_auth_surfaces

check_hardening() {
  local ok=0 svc cid readonly_flag cap_drop cap_add security_opt port_bindings networks privileged
  local frontend_net="${DEPLOYMENT_NAME}_frontend"
  local backend_net="${DEPLOYMENT_NAME}_backend"
  local egress_net="${DEPLOYMENT_NAME}_egress"
  cid="$(service_cid postgres)"
  if [[ -z "$cid" ]]; then
    warn "No container found for postgres"
    ok=1
  else
    port_bindings="$(docker inspect "$cid" --format '{{json .HostConfig.PortBindings}}')"
    networks="$(docker inspect "$cid" --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}')"
    info "postgres: portBindings=$port_bindings networks=$networks"
    if [[ "$port_bindings" != "{}" && "$port_bindings" != "null" ]]; then
      warn "postgres publishes host ports: $port_bindings"
      ok=1
    fi
    if [[ " $networks " != *" $backend_net "* || " $networks " == *" $frontend_net "* || " $networks " == *" $egress_net "* ]]; then
      warn "postgres must be on the backend network only"
      ok=1
    fi
  fi
  for svc in app media auth speech message caddy tunnel; do
    cid="$(service_cid "$svc")"
    if [[ -z "$cid" ]]; then
      warn "No container found for $svc"
      ok=1
      continue
    fi
    readonly_flag="$(docker inspect "$cid" --format '{{.HostConfig.ReadonlyRootfs}}')"
    cap_drop="$(docker inspect "$cid" --format '{{json .HostConfig.CapDrop}}')"
    cap_add="$(docker inspect "$cid" --format '{{json .HostConfig.CapAdd}}')"
    security_opt="$(docker inspect "$cid" --format '{{json .HostConfig.SecurityOpt}}')"
    port_bindings="$(docker inspect "$cid" --format '{{json .HostConfig.PortBindings}}')"
    privileged="$(docker inspect "$cid" --format '{{.HostConfig.Privileged}}')"
    networks="$(docker inspect "$cid" --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}')"
    info "$svc: readonly=$readonly_flag capDrop=$cap_drop capAdd=$cap_add securityOpt=$security_opt portBindings=$port_bindings networks=$networks"

    if [[ "$readonly_flag" != "true" ]]; then
      warn "$svc is not read-only"
      ok=1
    fi
    if [[ "$privileged" == "true" ]]; then
      warn "$svc is running privileged"
      ok=1
    fi
    if [[ "$cap_drop" != *'"ALL"'* ]]; then
      warn "$svc does not drop ALL capabilities"
      ok=1
    fi
    if [[ "$svc" == "caddy" ]]; then
      if [[ "$cap_add" != *'"CAP_NET_BIND_SERVICE"'* && "$cap_add" != *'"NET_BIND_SERVICE"'* ]]; then
        warn "Caddy is missing the CAP_NET_BIND_SERVICE/NET_BIND_SERVICE capability"
        ok=1
      fi
    elif [[ "$cap_add" != "null" && "$cap_add" != "[]" && -n "$cap_add" ]]; then
      warn "$svc adds capabilities: $cap_add"
      ok=1
    fi
    if [[ "$security_opt" != *'no-new-privileges'* ]]; then
      warn "$svc is missing no-new-privileges"
      ok=1
    fi
    if [[ "$port_bindings" != "{}" && "$port_bindings" != "null" ]]; then
      warn "$svc publishes host ports: $port_bindings"
      ok=1
    fi

    case "$svc" in
      caddy)
        if [[ " $networks " != *" $frontend_net "* || " $networks " != *" $backend_net "* ]]; then
          warn "Caddy must be on both frontend and backend networks"
          ok=1
        fi
        ;;
      tunnel)
        if [[ " $networks " != *" $frontend_net "* || " $networks " == *" $backend_net "* || " $networks " == *" $egress_net "* ]]; then
          warn "Tunnel must be on the frontend network only"
          ok=1
        fi
        ;;
      message)
        if [[ " $networks " != *" $backend_net "* || " $networks " != *" $egress_net "* || " $networks " == *" $frontend_net "* ]]; then
          warn "Message service must be on the backend and egress networks only"
          ok=1
        fi
        ;;
      app|media|auth|speech)
        if [[ " $networks " != *" $backend_net "* || " $networks " == *" $frontend_net "* || " $networks " == *" $egress_net "* ]]; then
          warn "$svc must be on the backend network only"
          ok=1
        fi
        ;;
    esac
  done
  return "$ok"
}
run_check "Container hardening and network isolation are intact" check_hardening

check_data_dirs() {
  local ok=0 path mode owner label spec want_mode want_owner
  local postgres_dir media_dir keys_dir key_mode key_owner
  postgres_dir="$(resolve_project_path "$(env_or_default HOST_POSTGRES_DATA_DIR "./data/postgres")")"
  media_dir="$(resolve_project_path "$(env_or_default HOST_MEDIA_DATA_DIR "./data/media")")"
  keys_dir="$(resolve_project_path "$(env_or_default HOST_AUTH_KEY_DIR "./data/auth-keys")")"

  for spec in "postgres|$postgres_dir|700|1000:1000" "media|$media_dir|770|1000:1000" "media-data|$media_dir/data|770|1000:1000" "media-tmp|$media_dir/tmp|770|1000:1000" "auth-keys|$keys_dir|700|1000:1000"; do
    IFS='|' read -r label path want_mode want_owner <<<"$spec"
    if [[ ! -d "$path" ]]; then
      warn "Missing host directory for $label: $path"
      ok=1
      continue
    fi
    mode="$(stat -c '%a' "$path")"
    owner="$(stat -c '%u:%g' "$path")"
    info "$label dir: $path mode=$mode owner=$owner"
    if [[ "$mode" != "$want_mode" || "$owner" != "$want_owner" ]]; then
      warn "$label dir should be mode $want_mode owner $want_owner"
      ok=1
    fi
  done
  if [[ "$postgres_dir" == "$media_dir" || "$postgres_dir" == "$keys_dir" || "$media_dir" == "$keys_dir" ]]; then
    warn "Host data/key directories must not collide"
    ok=1
  fi
  if [[ -f "$keys_dir/keys.json" ]]; then
    key_mode="$(stat -c '%a' "$keys_dir/keys.json")"
    key_owner="$(stat -c '%u:%g' "$keys_dir/keys.json")"
    info "auth keys metadata: $keys_dir/keys.json mode=$key_mode owner=$key_owner"
    if [[ "$key_mode" != "600" || "$key_owner" != "1000:1000" ]]; then
      warn "auth keys metadata should be mode 600 owner 1000:1000"
      ok=1
    fi
  else
    warn "Missing provisioned auth key metadata: $keys_dir/keys.json"
    ok=1
  fi
  return "$ok"
}
run_check "Host data directories have the expected ownership and modes" check_data_dirs

section "Recent container logs"
info "Collecting last 200 log lines per service into the log file"
"${compose_cmd[@]}" logs --no-color --tail=200 postgres app media auth speech message caddy tunnel || true

section "Recent error scan"
recent_errors="$("${compose_cmd[@]}" logs --no-color --since 30m postgres app media auth speech message caddy tunnel 2>&1 | grep -Ei '"level":"ERROR"|panic|fatal|constraint failed|request failed' || true)"
if [[ -n "$recent_errors" ]]; then
  warn_check "Recent error lines found in container logs"
  printf '%s\n' "$recent_errors"
else
  info "No matching recent error lines found"
fi

section "Summary"
info "Passed: ${PASS_COUNT} Failed: ${FAIL_COUNT} Warnings: ${WARN_COUNT}"
if [[ "$FAIL_COUNT" -gt 0 ]]; then
  fail "Deployment check failed; review the log at $LOG_FILE"
fi
success "Deployment check passed"
