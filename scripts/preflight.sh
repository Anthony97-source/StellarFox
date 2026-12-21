#!/usr/bin/env bash
# preflight.sh – sanity-check the local environment before starting the stack.
#
# Exit codes:
#   0  all checks passed
#   1  one or more checks failed
#
# Usage:
#   bash scripts/preflight.sh

set -euo pipefail

PASS=0
FAIL=1
overall=0

# ── helpers ────────────────────────────────────────────────────────────────────

GREEN='\033[0;32m'
RED='\033[0;31m'
RESET='\033[0m'

ok()   { echo -e "[preflight] ${GREEN}✔${RESET}  $*"; }
fail() { echo -e "[preflight] ${RED}✗${RESET}  $*"; overall=1; }

# Check whether a TCP port is free (no process listening on it).
port_free() {
  local port=$1
  if command -v ss &>/dev/null; then
    ss -ltn 2>/dev/null | awk '{print $4}' | grep -q ":${port}$" && return 1 || return 0
  elif command -v lsof &>/dev/null; then
    lsof -i TCP:"${port}" -sTCP:LISTEN &>/dev/null && return 1 || return 0
  else
    # Fallback: attempt a TCP connection; if it succeeds the port is in use.
    (echo >/dev/tcp/127.0.0.1/"${port}") &>/dev/null && return 1 || return 0
  fi
}

# ── check: Docker daemon ───────────────────────────────────────────────────────

if docker info &>/dev/null; then
  ok "Docker is running"
else
  fail "Docker is not running or not installed (run: docker info)"
fi

# ── check: docker compose (v2 plugin or standalone) ───────────────────────────

if docker compose version &>/dev/null; then
  ok "docker compose is available"
elif docker-compose version &>/dev/null; then
  ok "docker-compose (v1) is available"
else
  fail "Neither 'docker compose' nor 'docker-compose' found — install Docker Desktop or the Compose plugin"
fi

# ── check: required ports are free ────────────────────────────────────────────

for port in 5432 6379 3001; do
  if port_free "${port}"; then
    ok "Port ${port} is free"
  else
    fail "Port ${port} is already in use — stop the conflicting process or change the host port in docker-compose.service.yml"
  fi
done

# ── check: required files exist ───────────────────────────────────────────────

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for f in \
  "docker-compose.service.yml" \
  "packages/service/Dockerfile"; do
  if [[ -f "${REPO_ROOT}/${f}" ]]; then
    ok "${f} is present"
  else
    fail "${f} is missing"
  fi
done

# ── result ─────────────────────────────────────────────────────────────────────

echo ""
if [[ "${overall}" -eq 0 ]]; then
  echo -e "[preflight] ${GREEN}All checks passed.${RESET}"
else
  echo -e "[preflight] ${RED}One or more checks failed. Fix the issues above before starting the stack.${RESET}"
fi

exit "${overall}"
