#!/usr/bin/env bash
#
# setup.sh
#
# One-shot convenience script to initialize all toolkit submodules and run
# their setup-host and bootstrap scripts in dependency order.
#
# Usage: ./setup.sh [--force] [--deploy-only] [--k3s] [--fleet] [--values FILE]
#                   [--stage setup-host|bootstrap|all] [--check]
#
set -euo pipefail

########################################
# Fleet delegation pre-scan
#
# Exact raw --k3s and --fleet tokens select the thin WDE fleet commander
# delegation before any parent parsing, submodule initialization, or env
# append. All exact occurrences of both tokens are removed; every other
# argument is forwarded unchanged. This path never touches the network or
# initializes submodules, so fleet dry-run remains read-only.
########################################

fleet_k3s=false
fleet_flag=false
for raw_arg in "$@"; do
    [[ "$raw_arg" == "--k3s" ]] && fleet_k3s=true
    [[ "$raw_arg" == "--fleet" ]] && fleet_flag=true
done
if [[ "$fleet_k3s" == true && "$fleet_flag" == true ]]; then
    fleet_project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
    fleet_args=()
    for raw_arg in "$@"; do
        case "$raw_arg" in
            --k3s|--fleet) ;;
            --check|--deploy-only)
                printf '✗ %s is not supported with --k3s --fleet; run parent setup.sh --check separately or pass fleet commander options.\n' "$raw_arg" >&2
                exit 1
                ;;
            *)
                fleet_args+=("$raw_arg")
                ;;
        esac
    done
    fleet_script="${fleet_project_root}/web-deploy-env/scripts/k3s/fleet.sh"
    if [[ ! -f "$fleet_script" || ! -x "$fleet_script" ]]; then
        printf '✗ K3s fleet commander is not available at %s.\n' "$fleet_script" >&2
        printf '  The web-deploy-env checkout must already be present and executable; initialize submodules separately (for example git submodule update --init web-deploy-env) before using --k3s --fleet. No submodule network/init was attempted.\n' >&2
        exit 1
    fi
    if (( ${#fleet_args[@]} > 0 )); then
        exec "$fleet_script" "${fleet_args[@]}"
    else
        exec "$fleet_script"
    fi
fi

########################################
# Logging
#
# Orchestrator exception to the shared logger: setup.sh runs before submodule
# libraries are guaranteed to exist (scripting.md §8.1).
########################################

GREEN="\033[0;32m"
YELLOW="\033[1;33m"
RED="\033[0;31m"
BLUE="\033[0;34m"
CYAN="\033[0;36m"
NC="\033[0m"

info()    { echo -e "${BLUE}==>${NC} $*"; }
success() { echo -e "${GREEN}✓${NC} $*"; }
warn()    { echo -e "${YELLOW}⚠${NC} $*" >&2; }
fail()    { echo -e "${RED}✗${NC} $*" >&2; exit 1; }
section() { echo -e "\n${CYAN}━━━ $* ━━━${NC}"; }

########################################
# Guard: must run from project root
########################################

[[ -f .gitmodules ]] || fail "Run this script from the project root (where .gitmodules lives)."

########################################
# Parse Arguments
########################################

FORCE=false
DEPLOY_ONLY=false
K3S=false
CHECK=false
K3S_STAGE="all"
VALUES_FILE=""
force_args=()
while [[ $# -gt 0 ]]; do
    case "$1" in
        --force)
            FORCE=true
            force_args=(--force)
            shift
            ;;
        --deploy-only)
            DEPLOY_ONLY=true
            shift
            ;;
        --k3s)
            K3S=true
            shift
            ;;
        --values)
            [[ $# -ge 2 ]] || fail "--values requires a file path."
            VALUES_FILE="$2"
            shift 2
            ;;
        --stage)
            [[ $# -ge 2 ]] || fail "--stage requires setup-host, bootstrap, or all."
            K3S_STAGE="$2"
            shift 2
            ;;
        --check)
            CHECK=true
            shift
            ;;
        --help|-h)
            cat <<EOF
Usage: setup.sh [options]

Options:
  --force         Pass --force to all submodule scripts, overwriting existing
                  templates/configs and rebuilding base and agent images
                  (never env files)
  --deploy-only   Only set up host and bootstrap for Compose deployment (skip
                  agent-dev-env initialization and setup)
  --k3s           Use the deploy-only K3s lifecycle (k3s/setup-host.sh and
                  k3s/bootstrap.sh in web-deploy-env; skips agent-dev-env)
  --fleet         With --k3s: exec web-deploy-env/scripts/k3s/fleet.sh with
                  all remaining arguments unchanged (dry-run/local validation
                  only by default; pass --execute to run). Requires an already
                  present executable web-deploy-env checkout: does not
                  initialize submodules or run the parent env append step.
                  Rejects --check and --deploy-only in fleet args.
  --values FILE   K3s values content override passed to --k3s stages
                  (canonical <project>/k3s-values.yaml is still required as
                  the K3s-support declaration; default resolves to it)
  --stage STAGE   With --k3s: setup-host, bootstrap, or all (default all).
                  Use setup-host on each fleet host and bootstrap on an admin
                  host after all declared nodes have joined.
  --check         Verify the toolkit contract (stage scripts exist and are executable)
                  without running anything or touching state
  --help          Show this help message
EOF
            exit 0
            ;;
        *)
            fail "Unknown option: $1"
            ;;
    esac
done

if [[ "$K3S" == false && ( -n "$VALUES_FILE" || "$K3S_STAGE" != "all" ) ]]; then
    fail "--values and --stage are only valid with --k3s."
fi
case "$K3S_STAGE" in
    setup-host|bootstrap|all) ;;
    *) fail "Invalid --stage '${K3S_STAGE}': expected setup-host, bootstrap, or all." ;;
esac
if [[ -n "$VALUES_FILE" && ! -f "$VALUES_FILE" ]]; then
    fail "K3s values file not found: ${VALUES_FILE}"
fi
if [[ "$FORCE" == true ]]; then
    info "Force mode enabled — will overwrite existing configurations."
fi
if [[ "$K3S" == true ]]; then
    info "K3s deploy-only lifecycle (stage: ${K3S_STAGE}) — skipping agent/dev setup."
elif [[ "$DEPLOY_ONLY" == true ]]; then
    info "Deploy-only mode — skipping agent/dev environment setup."
fi

START_TIME=$(date +%s)

########################################
# Submodule Registry
#
# Add new toolkit submodules here. Order matters — earlier entries are
# processed first (use dependency order, not alphabetical).
#
# Each entry: "<relative-path>|<Human-readable label>"
########################################

SUBMODULES=(
    "web-deploy-env|Web Deployment Environment"
    "agent-dev-env|Agentic Development Environment"
)

# `--check` is read-only: no submodule init, no Docker, no state changes. It
# reports every selected registry entry so one run shows all contract breaks.
if [[ "$CHECK" == true ]]; then
    section "Contract Check"
    failures=0
    for entry in "${SUBMODULES[@]}"; do
        IFS="|" read -r path label <<< "$entry"

        if [[ "$path" == *"agent-dev-env"* ]] && { [[ "$DEPLOY_ONLY" == true || "$K3S" == true ]]; }; then
            info "Skipping $label ($path) — deploy-only mode."
            continue
        fi

        if [[ "$K3S" == true && "$path" == "web-deploy-env" ]]; then
            stages=(k3s/setup-host.sh k3s/bootstrap.sh)
            if [[ "$K3S_STAGE" == "setup-host" ]]; then
                stages=(k3s/setup-host.sh)
            elif [[ "$K3S_STAGE" == "bootstrap" ]]; then
                stages=(k3s/bootstrap.sh)
            fi
        else
            stages=(setup-host.sh bootstrap.sh)
        fi
        for stage in "${stages[@]}"; do
            script="$path/scripts/$stage"
            if [[ -f "$script" && -x "$script" ]]; then
                success "$label: $script"
            else
                warn "$label: missing or non-executable $script"
                failures=$((failures + 1))
            fi
        done
    done

    # Parent-owned deployment surface: the root Dockerfile selection must
    # resolve and Caddyfile.app must be committed locally. This is additive to
    # the submodule stage contract and never creates or rewrites either file.
    if [[ -f "$PWD/Caddyfile.app" ]]; then
        success "Parent: Caddyfile.app is present"
    else
        warn "Parent: missing Caddyfile.app (parent-owned app route policy)"
        failures=$((failures + 1))
    fi
    if [[ -L "$PWD/Dockerfile" ]]; then
        dockerfile_target="$(readlink "$PWD/Dockerfile")"
        if [[ -e "$PWD/Dockerfile" ]]; then
            success "Parent: Dockerfile symlink resolves to $dockerfile_target"
        else
            warn "Parent: Dockerfile symlink target does not exist: $dockerfile_target"
            failures=$((failures + 1))
        fi
    elif [[ -f "$PWD/Dockerfile" ]]; then
        success "Parent: Dockerfile is a parent-owned file"
    else
        warn "Parent: missing Dockerfile (select a toolkit template or own the file)"
        failures=$((failures + 1))
    fi

    if ((failures > 0)); then
        fail "$failures contract check(s) failed."
    fi
    success "All selected lifecycle stage scripts are present and executable and the parent deployment surface is intact."
    exit 0
fi

########################################
# Helpers
########################################

# A submodule checkout is usable only when its worktree has content. A failed
# `git submodule update` can leave the directory holding just `.git` (the gitdir
# lives under `.git/modules`), which would otherwise pass an "is it cloned?"
# check and silently skip setup.
submodule_ready() {
    local path="$1"
    [[ -d "$path" ]] || return 1
    [[ -e "$path/.git" ]] || return 1
    [[ -n "$(find "$path" -mindepth 1 -maxdepth 1 ! -name '.git' -print -quit)" ]]
}

########################################
# Step 1: Initialize / update submodules
########################################

section "Step 1: Git Submodules"

for entry in "${SUBMODULES[@]}"; do
    IFS="|" read -r path label <<< "$entry"

    if [[ "$path" == *"agent-dev-env"* ]] && { [[ "$DEPLOY_ONLY" == true || "$K3S" == true ]]; }; then
        info "Skipping $label ($path) — deploy-only mode."
        continue
    fi

    if submodule_ready "$path"; then
        success "$label already initialized in $path."
        continue
    fi

    if [[ -e "$path/.git" ]]; then
        warn "$label has a .git entry but no checkout in $path — reinitializing."
    fi

    info "Initializing $label..."
    # Pinned checkout: honor the commit recorded by this parent repository.
    # Use `git submodule update --remote` explicitly only when updating
    # toolkits to their upstream branch tips.
    if ! git submodule update --init --recursive "$path"; then
        fail "Could not initialize $label. Check that the pinned commit exists on the submodule remote."
    fi

    submodule_ready "$path" \
        || fail "$label is still empty in $path. The pinned commit is probably missing from the remote; fetch it in the submodule or update the parent's pointer."
    success "$label initialized in $path."
done

########################################
# Step 2: Run per-submodule scripts
########################################

section "Step 2: Submodule Scripts"

processed=0
for entry in "${SUBMODULES[@]}"; do
    IFS="|" read -r path label <<< "$entry"

    # In deploy-only/K3s mode, skip agent-dev-env
    if [[ "$path" == *"agent-dev-env"* ]] && { [[ "$DEPLOY_ONLY" == true || "$K3S" == true ]]; }; then
        info "Skipping $label ($path) — deploy-only mode."
        continue
    fi

    processed=$((processed + 1))
    echo -e "\n${CYAN}--- $label ($path) ---${NC}"

    if [[ "$K3S" == true && "$path" == "web-deploy-env" ]]; then
        stages=()
        case "$K3S_STAGE" in
            setup-host) stages=(k3s/setup-host.sh) ;;
            bootstrap) stages=(k3s/bootstrap.sh) ;;
            all) stages=(k3s/setup-host.sh k3s/bootstrap.sh) ;;
        esac
        values_args=()
        [[ -z "$VALUES_FILE" ]] || values_args=(--values "$VALUES_FILE")
        for stage in "${stages[@]}"; do
            script="$path/scripts/$stage"
            [[ -f "$script" && -x "$script" ]] || fail "$label: missing or non-executable $script. The K3s stage contract requires executable scripts/k3s/setup-host.sh and scripts/k3s/bootstrap.sh."
            info "Running $stage..."
            bash "$script" "${force_args[@]}" "${values_args[@]}"
        done
    else
        # The toolkit contract: both stage scripts exist at these exact paths
        # and are executable. A selected toolkit that breaks the contract fails
        # the run instead of being skipped silently.
        for stage in setup-host.sh bootstrap.sh; do
            script="$path/scripts/$stage"
            [[ -f "$script" && -x "$script" ]] || fail "$label: missing or non-executable $script. The toolkit contract requires executable scripts/setup-host.sh and scripts/bootstrap.sh."
            info "Running $stage..."
            bash "$script" "${force_args[@]}"
        done
    fi
done

########################################
# Step 3: Parent env keys
########################################

# Toolkit bootstrap is copy-on-create and never rewrites a real env file. This
# parent-owned step is the additive-only exception defined by env.md
# §4.2: add missing active keys from the parent examples. App runtime and
# seed-only values live in separate files, so the long-running app never loads
# first-admin credentials.
if [[ "$K3S" == true && "$K3S_STAGE" == "setup-host" ]]; then
    info "Skipping parent env-key setup after K3s setup-host stage (run bootstrap to create env files)."
else
section "Step 3: Parent Environment"

APP_ENV_FILE="$PWD/.env.app"
APP_ENV_EXAMPLE="$PWD/.env.example"
SEED_ENV_FILE="$PWD/.env.seed"
SEED_ENV_EXAMPLE="$PWD/.env.seed.example"

[[ -f "$APP_ENV_FILE" && -f "$SEED_ENV_FILE" ]] \
    || fail "Missing .env.app or .env.seed. Run the toolkit bootstrap first."
[[ -f "$APP_ENV_EXAMPLE" && -f "$SEED_ENV_EXAMPLE" ]] \
    || fail "Missing .env.example or .env.seed.example."

# Committed toolkit library; ShellCheck resolves it with -x.
# shellcheck source=web-deploy-env/scripts/lib/env.sh
# shellcheck disable=SC1091
source "web-deploy-env/scripts/lib/env.sh"
# Committed toolkit library; ShellCheck resolves it with -x.
# shellcheck source=web-deploy-env/scripts/lib/env-init.sh
# shellcheck disable=SC1091
source "web-deploy-env/scripts/lib/env-init.sh"

# MESSAGE_CONTENT_KEY is generated in .env and forwarded only to the app
# container by Compose. Never make it an active key in .env.example: this
# additive step reads only active keys, and config-check rejects the key
# outside .env.
append_missing_env_keys "$APP_ENV_EXAMPLE" "$APP_ENV_FILE"
append_missing_env_keys "$SEED_ENV_EXAMPLE" "$SEED_ENV_FILE"

# The seed job loads .env.app then .env.seed. A key in both files would shadow
# the app value and split the configuration, so fail before deployment.
while IFS= read -r line || [[ -n "$line" ]]; do
    parse_env_line "$line" || continue
    if env_has_key "$APP_ENV_FILE" "$ENV_KEY"; then
        fail "Key ${ENV_KEY} is defined in both .env.app and .env.seed. Keep seed-only keys out of .env.app."
    fi
done <"$SEED_ENV_FILE"
fi

# No data seeding here: bootstrap.sh creates the service directories and
# auth/media self-initialize schemas/settings at startup. Production creates
# the first admin with the one-shot seed service run by deploy.sh using
# .env.seed; local `npm run dev` runs the app-server seed child in
# best-effort mode with the same seed-only file.

########################################
# Summary
########################################

DURATION=$(( $(date +%s) - START_TIME ))

section "Complete"
success "Selected lifecycle stages completed in ${DURATION}s."
printf "  %-20s %s\n" "Submodules:" "$processed processed"
printf "  %-20s %s\n" "Force mode:" "$FORCE"
printf "  %-20s %s\n" "Deploy-only:" "$DEPLOY_ONLY"
if [[ "$K3S" == true ]]; then
    printf "  %-20s %s\n" "K3s:" "true (stage: ${K3S_STAGE})"
else
    printf "  %-20s %s\n" "K3s:" "false"
fi
echo ""
