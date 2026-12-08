#!/usr/bin/env bash
#
# setup.sh
#
# One-shot convenience script to initialize all toolkit submodules and run
# their setup-host and bootstrap scripts in dependency order.
#
# Usage: ./setup.sh [--force] [--deploy-only]
#
set -euo pipefail

########################################
# Logging
########################################

GREEN="\033[0;32m"
YELLOW="\033[1;33m"
RED="\033[0;31m"
BLUE="\033[0;34m"
CYAN="\033[0;36m"
NC="\033[0m"

info()    { echo -e "${BLUE}==>${NC} $*"; }
success() { echo -e "${GREEN}✓${NC} $*"; }
warn()    { echo -e "${YELLOW}⚠${NC} $*"; }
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
FORCE_FLAG=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --force)
            FORCE=true
            FORCE_FLAG="--force"
            shift
            ;;
        --deploy-only)
            DEPLOY_ONLY=true
            shift
            ;;
        --help|-h)
            cat <<EOF
Usage: setup.sh [options]

Options:
  --force         Pass --force to all submodule scripts, overwriting existing configs
  --deploy-only   Only set up host and bootstrap for deployment (skip agent/dev setup)
  --help          Show this help message
EOF
            exit 0
            ;;
        *)
            fail "Unknown option: $1"
            ;;
    esac
done

if [[ "$FORCE" == true ]]; then
    info "Force mode enabled — will overwrite existing configurations."
fi
if [[ "$DEPLOY_ONLY" == true ]]; then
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

for entry in "${SUBMODULES[@]}"; do
    IFS="|" read -r path label <<< "$entry"

    # In deploy-only mode, skip agent-dev-env
    if [[ "$DEPLOY_ONLY" == true ]] && [[ "$path" == *"agent-dev-env"* ]]; then
        info "Skipping $label ($path) — deploy-only mode."
        continue
    fi

    echo -e "\n${CYAN}--- $label ($path) ---${NC}"

    setup_script="$path/scripts/setup-host.sh"
    bootstrap_script="$path/scripts/bootstrap.sh"

    # setup-host.sh
    if [[ -f "$setup_script" ]]; then
        info "Running setup-host.sh..."
        bash "$setup_script" $FORCE_FLAG
    else
        info "No setup-host.sh found — skipping."
    fi

    # bootstrap.sh
    if [[ -f "$bootstrap_script" ]]; then
        info "Running bootstrap.sh..."
        bash "$bootstrap_script" $FORCE_FLAG
    else
        info "No bootstrap.sh found — skipping."
    fi
done

# No data seeding here: bootstrap.sh creates the service directories,
# auth/media self-initialize schemas/settings at startup, and the app
# creates its first admin at startup from .env.app credentials (see
# src/instrumentation.ts) — setup/deploy must behave identically in prod and dev.

########################################
# Summary
########################################

DURATION=$(( $(date +%s) - START_TIME ))

section "Complete"
success "All submodules initialized and bootstrapped in ${DURATION}s."
printf "  %-20s %s\n" "Submodules:" "${#SUBMODULES[@]} processed"
printf "  %-20s %s\n" "Force mode:" "$FORCE"
printf "  %-20s %s\n" "Deploy-only:" "$DEPLOY_ONLY"
echo ""
