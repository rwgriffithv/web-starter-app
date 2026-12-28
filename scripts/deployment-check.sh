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

http_code() {
  curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "$1" || true
}

http_code_with_redirect() {
  curl -sS --max-time 20 -o /dev/null -w '%{http_code} %{redirect_url}' "$1" || true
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
APP_PORT_NUM="$(env_or_default PORT "3000")"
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

  for svc in app media auth speech message caddy; do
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
  return "$ok"
}

section "Stack status and images"
run_check "All long-running services are healthy/running" check_stack_status

check_images() {
  local ok=0 svc image expected_tunnel expected_caddy base
  for svc in app media auth speech message; do
    image="${IMAGE_REGISTRY}/${DEPLOYMENT_NAME}-${svc}:latest"
    if docker image inspect "$image" >/dev/null 2>&1; then
      info "Image present: $image"
    else
      warn "Missing image: $image"
      ok=1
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

  expected_tunnel="$(sed -n 's/^[[:space:]]*image:[[:space:]]*\(cloudflare\/cloudflared:[^[:space:]]*\).*/\1/p' "$PROJECT_DIR/docker-compose.yml" | head -n1)"
  actual_tunnel="$(docker inspect "$("${compose_cmd[@]}" ps -q tunnel)" --format '{{.Config.Image}}' 2>/dev/null || true)"
  info "Tunnel image: ${actual_tunnel:-unknown} (expected ${expected_tunnel:-unknown})"
  if [[ -z "$expected_tunnel" || "$actual_tunnel" != "$expected_tunnel" ]]; then
    warn "Tunnel container is not using the compose-pinned image"
    ok=1
  fi

  expected_caddy="$(sed -n 's/^[[:space:]]*image:[[:space:]]*\(caddy:[^[:space:]]*\).*/\1/p' "$PROJECT_DIR/docker-compose.yml" | head -n1)"
  actual_caddy="$(docker inspect "$("${compose_cmd[@]}" ps -q caddy)" --format '{{.Config.Image}}' 2>/dev/null || true)"
  info "Caddy image: ${actual_caddy:-unknown} (expected ${expected_caddy:-unknown})"
  if [[ -z "$expected_caddy" || "$actual_caddy" != "$expected_caddy" ]]; then
    warn "Caddy container is not using the compose-pinned image"
    ok=1
  fi
  return "$ok"
}
run_check "Expected deployment and base images exist and pinned images match" check_images

check_runtime_versions() {
  local ok=0 expected_node actual_node svc os_release os_id os_version
  expected_node="$(tr -d '[:space:]' < "$PROJECT_DIR/.nvmrc")"
  actual_node="$("${compose_cmd[@]}" exec -T app node --version 2>/dev/null | tr -d '[:space:]' || true)"
  info "App Node: ${actual_node:-unknown} (expected v${expected_node})"
  if [[ "$actual_node" != "v${expected_node}" && "$actual_node" != "$expected_node" ]]; then
    warn "App Node version does not match .nvmrc"
    ok=1
  fi

  for svc in auth media speech message; do
    os_release="$("${compose_cmd[@]}" exec -T "$svc" cat /etc/os-release 2>/dev/null || true)"
    os_id="$(printf '%s\n' "$os_release" | sed -n 's/^ID=//p' | head -n1 | tr -d '"')"
    os_version="$(printf '%s\n' "$os_release" | sed -n 's/^VERSION_ID=//p' | head -n1 | tr -d '"')"
    info "$svc base OS: ${os_id:-unknown} ${os_version:-unknown}"
    if [[ "$os_id" != "debian" || "$os_version" != "13" ]]; then
      warn "$svc runtime is not Debian 13"
      ok=1
    fi
  done
  return "$ok"
}
run_check "Runtime versions match the approved pins" check_runtime_versions

check_internal_health() {
  local ok=0 output
  if ! "${compose_cmd[@]}" exec -T app node -e '
    fetch("http://127.0.0.1:" + (process.env.PORT || 3000) + "/api/health")
      .then(async (r) => {
        const body = await r.text();
        console.log(r.status, body);
        if (!r.ok) process.exit(1);
        const parsed = JSON.parse(body);
        if (parsed.status !== "ok") process.exit(1);
      })
      .catch((err) => { console.error(err); process.exit(1); });
  '; then
    ok=1
  fi

  output="$("${compose_cmd[@]}" exec -T caddy wget -qO- http://localhost:80/healthz 2>/dev/null || true)"
  info "Caddy local health: ${output:-error}"
  if [[ "$output" != "ok" ]]; then
    warn "Caddy local health check failed"
    ok=1
  fi

  output="$("${compose_cmd[@]}" exec -T caddy wget -qO- "http://speech:${SPEECH_PORT_NUM}/speech/healthz" 2>/dev/null || true)"
  info "Speech health: ${output:-error}"
  if [[ "$output" != *'"status":"ok"'* ]]; then
    warn "Speech health check failed"
    ok=1
  fi

  info "App-to-service internal health:"
  if ! "${compose_cmd[@]}" exec -T \
    -e CHECK_APP_HEALTH="http://127.0.0.1:${APP_PORT_NUM}/api/health" \
    -e CHECK_AUTH_HEALTH="http://auth:${AUTH_PORT_NUM}/healthz" \
    -e CHECK_MEDIA_HEALTH="http://media:${MEDIA_PORT_NUM}/healthz" \
    -e CHECK_SPEECH_HEALTH="http://speech:${SPEECH_PORT_NUM}/speech/healthz" \
    -e CHECK_MESSAGE_HEALTH="http://message:${MESSAGE_PORT_NUM}/healthz" \
    app node -e '
      const targets = [
        ["app", process.env.CHECK_APP_HEALTH],
        ["auth", process.env.CHECK_AUTH_HEALTH],
        ["media", process.env.CHECK_MEDIA_HEALTH],
        ["speech", process.env.CHECK_SPEECH_HEALTH],
        ["message", process.env.CHECK_MESSAGE_HEALTH],
      ];
      (async () => {
        let failed = false;
        for (const [name, url] of targets) {
          try {
            const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
            const body = await r.text();
            console.log(name, r.status, body);
            if (!r.ok) failed = true;
          } catch (error) {
            console.error(name, "unreachable:", error.message);
            failed = true;
          }
        }
        process.exit(failed ? 1 : 0);
      })();
    '; then
    ok=1
  fi
  return "$ok"
}
run_check "Internal health endpoints and inter-service connectivity pass" check_internal_health

check_credentials() {
  local ok=0 svc presence
  if "${compose_cmd[@]}" exec -T app printenv ADMIN_PASSWORD >/dev/null 2>&1; then
    warn "ADMIN_PASSWORD is present in the app container"
    ok=1
  else
    info "OK: app container has no ADMIN_PASSWORD"
  fi

  for svc in app media auth speech message; do
    if "${compose_cmd[@]}" exec -T "$svc" printenv MESSAGE_CONTENT_KEY >/dev/null 2>&1; then
      presence="present"
    else
      presence="absent"
    fi
    info "MESSAGE_CONTENT_KEY in $svc: $presence"
    if [[ "$svc" == "app" && "$presence" != "present" ]]; then
      warn "MESSAGE_CONTENT_KEY must be present in app"
      ok=1
    fi
    if [[ "$svc" != "app" && "$presence" != "absent" ]]; then
      warn "MESSAGE_CONTENT_KEY must not be present in $svc"
      ok=1
    fi
  done
  return "$ok"
}
run_check "Seed and message content credentials are isolated" check_credentials

check_message_schema() {
  local raw_dir message_dir message_db result
  raw_dir="$(env_or_default HOST_MESSAGE_DATA_DIR "./data/message")"
  message_dir="$(resolve_project_path "$raw_dir")"
  message_db="$message_dir/db/message.db"
  if [[ ! -f "$message_db" ]]; then
    warn "Message database not found: $message_db"
    return 1
  fi

  if command -v python3 >/dev/null 2>&1; then
    result="$(python3 - "$message_db" <<'PY'
import sqlite3
import sys

db_path = sys.argv[1]
try:
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    exists = con.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='groups'"
    ).fetchone()[0]
    if exists == 0:
        print("missing-groups-table")
    else:
        kind = con.execute(
            "SELECT COUNT(*) FROM pragma_table_info('groups') WHERE name='kind'"
        ).fetchone()[0]
        print("stale-kind-column" if kind else "current")
    con.close()
except sqlite3.Error as exc:
    print(f"error: {exc}")
PY
)"
  elif command -v sqlite3 >/dev/null 2>&1; then
    if ! sqlite3 "file:${message_db}?mode=ro" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='groups';" >/dev/null 2>&1; then
      result="error"
    else
      exists="$(sqlite3 "file:${message_db}?mode=ro" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='groups';" 2>/dev/null || true)"
      if [[ "$exists" != "1" ]]; then
        result="missing-groups-table"
      else
        kind="$(sqlite3 "file:${message_db}?mode=ro" "SELECT COUNT(*) FROM pragma_table_info('groups') WHERE name='kind';" 2>/dev/null || true)"
        if [[ "$kind" == "1" ]]; then
          result="stale-kind-column"
        elif [[ "$kind" == "0" ]]; then
          result="current"
        else
          result="error"
        fi
      fi
    fi
  else
    warn "Neither python3 nor sqlite3 is available to inspect $message_db"
    return 1
  fi

  info "Message schema check: $result"
  if [[ "$result" == "current" ]]; then
    return 0
  fi
  if [[ "$result" == "stale-kind-column" ]]; then
    warn "The message database has the old groups.kind column. Current message-server code cannot write to it."
    warn "This is an unsupported old schema; use the documented destructive message/auth/app data reset and redeploy."
  else
    warn "Could not verify the current message schema ($result)"
  fi
  return 1
}
run_check "Message database uses the current schema" check_message_schema

check_public_routes() {
  local ok=0 path code
  for path in /healthz /api/health /auth/anything /message/anything /media/api/v1/settings /speech/api/v1/settings /speech/healthz; do
    code="$(http_code "https://${DOMAIN}${path}")"
    info "GET ${path} -> ${code:-error} (expect 404)"
    if [[ "$code" != "404" ]]; then
      warn "Expected 404 for ${path}, got ${code:-error}"
      ok=1
    fi
  done

  for path in / /about /features /features/speech /login /messages; do
    code="$(http_code "https://${DOMAIN}${path}")"
    info "GET ${path} -> ${code:-error} (expect 200)"
    if [[ "$code" != "200" ]]; then
      warn "Expected 200 for ${path}, got ${code:-error}"
      ok=1
    fi
  done

  local redirect_result code_redirect redirect_url
  redirect_result="$(http_code_with_redirect "https://${DOMAIN}/admin")"
  code_redirect="${redirect_result%% *}"
  redirect_url="${redirect_result#* }"
  info "GET /admin -> ${redirect_result:-error} (expect redirect to /login)"
  if [[ ! "$code_redirect" =~ ^3[0-9][0-9]$ || "$redirect_url" != *"/login"* ]]; then
    warn "Unauthenticated /admin did not redirect to /login"
    ok=1
  fi

  code="$(curl -sSL --max-time 25 -o /dev/null -w '%{http_code}' "http://${DOMAIN}/" || true)"
  info "GET http://${DOMAIN}/ followed -> ${code:-error} (expect 200)"
  if [[ "$code" != "200" ]]; then
    warn "HTTP-to-HTTPS public site check failed"
    ok=1
  fi
  return "$ok"
}
run_check "Public routing, hidden paths, and auth redirects are correct" check_public_routes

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
  local ok=0 jwks_code jwks_body key_count session_body code
  jwks_code="$(http_code "https://${DOMAIN}/.well-known/jwks.json")"
  jwks_body="$(curl -sS --max-time 20 "https://${DOMAIN}/.well-known/jwks.json" || true)"
  key_count="$(printf '%s' "$jwks_body" | grep -o '"kty"' | wc -l | tr -d '[:space:]')"
  info "JWKS status=${jwks_code:-error} keys=${key_count}"
  if [[ "$jwks_code" != "200" || "$key_count" -lt 1 ]]; then
    warn "JWKS endpoint is not serving keys"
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

  code="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' \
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
  local ok=0 svc cid readonly_flag cap_drop security_opt port_bindings networks
  for svc in app media auth speech message caddy tunnel; do
    cid="$("${compose_cmd[@]}" ps -q "$svc" | head -n1)"
    if [[ -z "$cid" ]]; then
      warn "No container found for $svc"
      ok=1
      continue
    fi
    readonly_flag="$(docker inspect "$cid" --format '{{.HostConfig.ReadonlyRootfs}}')"
    cap_drop="$(docker inspect "$cid" --format '{{json .HostConfig.CapDrop}}')"
    security_opt="$(docker inspect "$cid" --format '{{json .HostConfig.SecurityOpt}}')"
    port_bindings="$(docker inspect "$cid" --format '{{json .HostConfig.PortBindings}}')"
    networks="$(docker inspect "$cid" --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}')"
    info "$svc: readonly=$readonly_flag capDrop=$cap_drop securityOpt=$security_opt portBindings=$port_bindings networks=$networks"

    if [[ "$readonly_flag" != "true" ]]; then
      warn "$svc is not read-only"
      ok=1
    fi
    if [[ "$cap_drop" != *'"ALL"'* ]]; then
      warn "$svc does not drop ALL capabilities"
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
    if [[ " $networks " == *" ${DEPLOYMENT_NAME}_backend "* && " $networks " == *" ${DEPLOYMENT_NAME}_frontend "* ]]; then
      case "$svc" in
        caddy) ;;
        *)
          warn "$svc should not be on both frontend and backend networks"
          ok=1
          ;;
      esac
    fi
    if [[ "$svc" == "tunnel" && " $networks " != *" ${DEPLOYMENT_NAME}_frontend "* ]]; then
      warn "Tunnel is not on the frontend network"
      ok=1
    fi
    if [[ "$svc" == "tunnel" && " $networks " == *" ${DEPLOYMENT_NAME}_backend "* ]]; then
      warn "Tunnel must not be on the backend network"
      ok=1
    fi
    if [[ "$svc" == "message" && " $networks " != *" ${DEPLOYMENT_NAME}_egress "* ]]; then
      warn "Message service is not on the egress network"
      ok=1
    fi
  done
  return "$ok"
}
run_check "Container hardening and network isolation are intact" check_hardening

check_data_dirs() {
  local ok=0 svc env_key default_path path mode owner
  for svc in app media auth speech message; do
    case "$svc" in
      app) env_key="HOST_APP_DATA_DIR" ;;
      media) env_key="HOST_MEDIA_DATA_DIR" ;;
      auth) env_key="HOST_AUTH_DATA_DIR" ;;
      speech) env_key="HOST_SPEECH_DATA_DIR" ;;
      message) env_key="HOST_MESSAGE_DATA_DIR" ;;
    esac
    default_path="./data/$svc"
    path="$(resolve_project_path "$(env_or_default "$env_key" "$default_path")")"
    if [[ ! -d "$path" ]]; then
      warn "Missing data directory for $svc: $path"
      ok=1
      continue
    fi
    mode="$(stat -c '%a' "$path")"
    owner="$(stat -c '%u:%g' "$path")"
    info "$svc data dir: $path mode=$mode owner=$owner"
    if [[ "$mode" != "770" || "$owner" != "1000:1000" ]]; then
      warn "$svc data dir should be mode 770 owner 1000:1000"
      ok=1
    fi
    if [[ "$svc" == "auth" ]]; then
      if [[ ! -d "$path/keys" ]]; then
        warn "Missing auth keys directory: $path/keys"
        ok=1
      else
        local key_mode key_owner
        key_mode="$(stat -c '%a' "$path/keys")"
        key_owner="$(stat -c '%u:%g' "$path/keys")"
        info "auth keys dir: $path/keys mode=$key_mode owner=$key_owner"
        if [[ "$key_mode" != "700" || "$key_owner" != "1000:1000" ]]; then
          warn "auth keys dir should be mode 700 owner 1000:1000"
          ok=1
        fi
      fi
    fi
  done
  return "$ok"
}
run_check "Host data directories have the expected ownership and modes" check_data_dirs

section "Recent container logs"
info "Collecting last 200 log lines per service into the log file"
"${compose_cmd[@]}" logs --no-color --tail=200 app media auth speech message caddy tunnel || true

section "Recent error scan"
recent_errors="$("${compose_cmd[@]}" logs --no-color --since 30m app media auth speech message caddy tunnel 2>&1 | grep -Ei '"level":"ERROR"|panic|fatal|constraint failed|request failed' || true)"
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
