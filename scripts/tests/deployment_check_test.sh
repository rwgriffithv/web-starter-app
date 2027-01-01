#!/usr/bin/env bash
#
# Fixture tests for scripts/deployment-check.sh using stubbed host commands.
# Verifies the script resolves pinned third-party images from the rendered
# Compose model rather than the include-only root file and expects host UID/GID
# 1000:1000 for PostgreSQL data.
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/deployment-check-test-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

fail_test() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

FIXTURE="$TMP_DIR/project"
BIN="$TMP_DIR/bin"
mkdir -p "$FIXTURE/scripts" "$FIXTURE/web-deploy-env/scripts/lib" "$BIN"
cp "$PROJECT_ROOT/scripts/deployment-check.sh" "$FIXTURE/scripts/deployment-check.sh"
chmod +x "$FIXTURE/scripts/deployment-check.sh"
cp "$PROJECT_ROOT/web-deploy-env/scripts/lib/logging.sh" "$FIXTURE/web-deploy-env/scripts/lib/logging.sh"
cp "$PROJECT_ROOT/web-deploy-env/scripts/lib/env.sh" "$FIXTURE/web-deploy-env/scripts/lib/env.sh"

cat >"$FIXTURE/.env" <<'EOF'
DOMAIN=example.test
DEPLOYMENT_NAME=deployment-test
EOF
# Include-only root compose file: it deliberately has no image lines.
cat >"$FIXTURE/docker-compose.yml" <<'EOF'
name: "${DEPLOYMENT_NAME}"
include:
  - path: web-deploy-env/deploy/compose/base.yml
EOF

mkdir -p "$FIXTURE/data/postgres" "$FIXTURE/data/media/data" "$FIXTURE/data/media/tmp" "$FIXTURE/data/auth-keys"
: >"$FIXTURE/data/auth-keys/keys.json"

cat >"$BIN/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail

image_for_service() {
    case "$1" in
        postgres) printf 'postgres:17.6-trixie\n' ;;
        tunnel) printf 'cloudflare/cloudflared:2026.12.2\n' ;;
        *) printf 'local/deployment-test-%s:latest\n' "$1" ;;
    esac
}

env_for_service() {
    case "$1" in
        postgres)
            printf '%s\n' POSTGRES_PASSWORD=secret AUTH_DB_PASSWORD=secret MEDIA_DB_PASSWORD=secret \
                MESSAGE_DB_PASSWORD=secret SPEECH_DB_PASSWORD=secret APP_DB_PASSWORD=secret
            ;;
        app)
            printf '%s\n' DATABASE_URL=postgres://app MESSAGE_CONTENT_KEY=content MEDIA_API_TOKEN=token \
                AUTH_API_TOKEN=token SPEECH_API_TOKEN=token MESSAGE_API_TOKEN=token
            ;;
        media) printf '%s\n' DATABASE_URL=postgres://media MEDIA_API_TOKEN=token ;;
        auth) printf '%s\n' DATABASE_URL=postgres://auth AUTH_API_TOKEN=token ;;
        speech) printf '%s\n' DATABASE_URL=postgres://speech SPEECH_API_TOKEN=token ;;
        message)
            printf '%s\n' DATABASE_URL=postgres://message MESSAGE_API_TOKEN=token MESSAGE_CURSOR_KEY=cursor
            ;;
        tunnel) printf '%s\n' TUNNEL_TOKEN=token ;;
        caddy) : ;;
    esac
}

network_for_service() {
    case "$1" in
        postgres|app|media|auth|speech) printf 'deployment-test_backend ' ;;
        message) printf 'deployment-test_backend deployment-test_egress ' ;;
        caddy) printf 'deployment-test_backend deployment-test_frontend ' ;;
        tunnel) printf 'deployment-test_frontend ' ;;
    esac
}

if [[ "${1:-}" == "image" && "${2:-}" == "inspect" ]]; then
    image="$3"
    if [[ "${4:-}" == "--format" ]]; then
        printf 'sha256:%s\n' "$image"
    fi
    exit 0
fi

if [[ "${1:-}" == "inspect" ]]; then
    shift
    cid="$1"
    shift
    fmt=""
    while (($#)); do
        case "$1" in
            --format) fmt="$2"; shift 2 ;;
            *) shift ;;
        esac
    done
    svc="${cid#cid-}"
    image="$(image_for_service "$svc")"
    case "$fmt" in
        '{{.Image}}') printf 'sha256:%s\n' "$image" ;;
        '{{.Config.Image}}') printf '%s\n' "$image" ;;
        '{{range .Config.Env}}{{println .}}{{end}}') env_for_service "$svc" ;;
        '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}') network_for_service "$svc" ;;
        '{{json .HostConfig.CapAdd}}')
            if [[ "$svc" == "caddy" ]]; then
                printf '["CAP_NET_BIND_SERVICE"]\n'
            else
                printf 'null\n'
            fi
            ;;
        '{{json .HostConfig.CapDrop}}') printf '["ALL"]\n' ;;
        '{{json .HostConfig.SecurityOpt}}') printf '["no-new-privileges:true"]\n' ;;
        '{{json .HostConfig.PortBindings}}') printf '{}\n' ;;
        '{{.HostConfig.ReadonlyRootfs}}') printf 'true\n' ;;
        '{{.HostConfig.Privileged}}') printf 'false\n' ;;
        *) printf '\n' ;;
    esac
    exit 0
fi

[[ "${1:-}" == "compose" ]] || exit 1
shift
while (($#)); do
    case "$1" in
        -p|-f|--project-directory|--env-file) shift 2 ;;
        *) break ;;
    esac
done
subcommand="$1"
shift
case "$subcommand" in
    version) exit 0 ;;
    ps)
        if [[ "${1:-}" == "-q" ]]; then
            printf 'cid-%s\n' "$2"
            exit 0
        fi
        if [[ "${3:-}" == *'{{.Name}}'* ]]; then
            for svc in app auth caddy media message postgres speech tunnel; do
                printf 'deployment-test-%s-1\t%s\trunning\t%s\n' "$svc" "$svc" \
                    "$([[ "$svc" == tunnel ]] && printf -- '-' || printf healthy)"
            done
            exit 0
        fi
        for svc in app auth caddy media message postgres speech; do
            printf '%s|running|healthy\n' "$svc"
        done
        printf 'tunnel|running|\n'
        exit 0
        ;;
    config)
        if [[ "${1:-}" == "--images" ]]; then
            for svc in app auth caddy media message speech; do
                image_for_service "$svc"
            done
            image_for_service postgres
            image_for_service tunnel
            exit 0
        fi
        exit 1
        ;;
    exec)
        while (($#)); do
            case "$1" in
                -T) shift ;;
                *) break ;;
            esac
        done
        svc="$1"
        shift
        if [[ "${1:-}" == "cat" && "${2:-}" == "/etc/os-release" ]]; then
            printf 'ID=debian\nVERSION_ID="13"\n'
            exit 0
        fi
        if [[ "${1:-}" == "id" && "${2:-}" == "-u" ]]; then
            printf '1000\n'
            exit 0
        fi
        if [[ "${1:-}" == "id" && "${2:-}" == "-g" ]]; then
            printf '1000\n'
            exit 0
        fi
        if [[ "${1:-}" == "sh" && "${2:-}" == "-c" ]]; then
            case "$3" in
                'command -v node'*|'command -v go'*) exit 1 ;;
                'test -x /app/server'*|'test -f /srv/app/index.html'*) exit 0 ;;
                *) exit 1 ;;
            esac
        fi
        if [[ "${1:-}" == "/app/healthcheck" ]]; then
            exit 0
        fi
        if [[ "${1:-}" == "pg_isready" ]]; then
            exit 0
        fi
        if [[ "${1:-}" == "wget" ]]; then
            url="${!#}"
            case "$url" in
                http://localhost:80/healthz) printf 'ok\n' ;;
                http://app:3000/api/health) printf '{"database":"connected","status":"ok"}\n' ;;
                *) printf '{"status":"ok"}\n' ;;
            esac
            exit 0
        fi
        if [[ "${1:-}" == "psql" ]]; then
            printf 'current\n'
            exit 0
        fi
        exit 0
        ;;
    logs) exit 0 ;;
    *) exit 1 ;;
esac
STUB
chmod +x "$BIN/docker"

cat >"$BIN/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
want_headers=0
want_code=0
method=GET
url=""
while (($#)); do
    case "$1" in
        -D) want_headers=1; shift ;;
        -w) want_code=1; shift 2 ;;
        -o|--max-time|-H|-d|-X|--data)
            [[ "$1" == "-X" ]] && method="$2"
            shift 2
            ;;
        http://*|https://*) url="$1"; shift ;;
        *) shift ;;
    esac
done

rest="${url#*://}"
if [[ "$rest" == */* ]]; then
    path="/${rest#*/}"
else
    path="/"
fi

status=200
case "$method:$path" in
    'POST:/api/speech/capability'|'POST:/api/admin/media/upload-capability') status=401 ;;
    'GET:/speech/recognition') status=401 ;;
    'GET:/healthz'|'GET:/api/health'|'GET:/auth/'*|'GET:/message/'*|'GET:/media/api/v1/settings'|'GET:/speech/api/v1/settings'|'GET:/speech/healthz'|'GET:/assets/missing-check.js') status=404 ;;
esac

if ((want_headers)); then
    printf 'HTTP/2 %d\n' "$status"
    case "$path" in
        /) printf 'Cache-Control: no-cache\n' ;;
        /api/auth/session) printf 'Cache-Control: no-store\n' ;;
        /assets/index-abc123.js) printf 'Cache-Control: public, max-age=31536000, immutable\n' ;;
    esac
    printf 'Strict-Transport-Security: max-age=31536000\n'
    printf 'X-Content-Type-Options: nosniff\n'
    printf 'X-Frame-Options: DENY\n'
    printf 'Referrer-Policy: no-referrer\n'
    printf 'Permissions-Policy: camera=()\n'
    printf "Content-Security-Policy: default-src 'self'\n"
    exit 0
fi
if ((want_code)); then
    printf '%s' "$status"
    exit 0
fi
case "$path" in
    /) printf '<!doctype html><html><body><div id="app"></div><script src="/assets/index-abc123.js"></script></body></html>\n' ;;
    /.well-known/jwks.json) printf '{"keys":[{"kty":"OKP"}]}\n' ;;
    /api/auth/session) printf '{"authenticated":false}\n' ;;
esac
STUB
chmod +x "$BIN/curl"

cat >"$BIN/stat" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
format="$2"
path="$3"
mode=0
owner=0:0
case "$path" in
    */data/postgres) mode=700; owner=1000:1000 ;;
    */data/media|*/data/media/data|*/data/media/tmp) mode=770; owner=1000:1000 ;;
    */data/auth-keys) mode=700; owner=1000:1000 ;;
    */data/auth-keys/keys.json) mode=600; owner=1000:1000 ;;
esac
case "$format" in
    %a) printf '%s\n' "$mode" ;;
    %u:%g) printf '%s\n' "$owner" ;;
    *) exit 1 ;;
esac
STUB
chmod +x "$BIN/stat"

output="$(PATH="$BIN:$PATH" "$FIXTURE/scripts/deployment-check.sh" --log "$TMP_DIR/pass.log" 2>&1)" ||
    fail_test "deployment check failed on a valid fixture:\n$output"
grep -Fq 'OK: postgres container uses current postgres:17.6-trixie' <<<"$output" ||
    fail_test "deployment check did not resolve the PostgreSQL image from Compose config: $output"
grep -Fq 'OK: tunnel container uses current cloudflare/cloudflared:2026.12.2' <<<"$output" ||
    fail_test "deployment check did not resolve the tunnel image from Compose config: $output"
grep -Fq '✓ Host data directories have the expected ownership and modes' <<<"$output" ||
    fail_test "deployment check did not accept 1000:1000 PostgreSQL host ownership: $output"
if grep -Fq '999:999' <<<"$output"; then
    fail_test "deployment check still expects legacy PostgreSQL owner 999:999: $output"
fi

cat >"$BIN/stat" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
format="$2"
path="$3"
case "$format" in
    %a) printf '700\n' ;;
    %u:%g)
        if [[ "$path" == */data/postgres ]]; then
            printf '999:999\n'
        else
            printf '1000:1000\n'
        fi
        ;;
    *) exit 1 ;;
esac
STUB
chmod +x "$BIN/stat"
if PATH="$BIN:$PATH" "$FIXTURE/scripts/deployment-check.sh" --log "$TMP_DIR/owner.log" >"$TMP_DIR/owner.out" 2>&1; then
    fail_test "deployment check accepted a PostgreSQL data dir owned by 999:999"
fi
grep -Fq 'postgres dir should be mode 700 owner 1000:1000' "$TMP_DIR/owner.out" ||
    fail_test "deployment check did not report the expected PostgreSQL owner: $(cat "$TMP_DIR/owner.out")"
grep -Fq 'FAIL: Host data directories have the expected ownership and modes' "$TMP_DIR/owner.out" ||
    fail_test "deployment check lost its run_check label after data-directory failure: $(cat "$TMP_DIR/owner.out")"

printf 'deployment-check tests passed.\n'
