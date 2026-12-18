#!/usr/bin/env bash
# bench-baseline.sh – manage benchmark baseline files for StellarFox.
#
# Usage:
#   bash scripts/bench-baseline.sh promote <result-file>
#   bash scripts/bench-baseline.sh list
#   bash scripts/bench-baseline.sh show <suite>
#   bash scripts/bench-baseline.sh compare <suite> <result-file>
#   bash scripts/bench-baseline.sh help

set -euo pipefail

# ── constants ──────────────────────────────────────────────────────────────────

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASELINES_DIR="${REPO_ROOT}/backend/bench-baselines"

# ── colors ─────────────────────────────────────────────────────────────────────

GREEN='\033[0;32m'
YELLOW='\033[0;33m'
RED='\033[0;31m'
RESET='\033[0m'

info()  { echo -e "${GREEN}${*}${RESET}"; }
warn()  { echo -e "${YELLOW}${*}${RESET}"; }
error() { echo -e "${RED}${*}${RESET}" >&2; }

# ── helpers ────────────────────────────────────────────────────────────────────

# Ensure the baselines directory exists.
ensure_dir() {
  mkdir -p "${BASELINES_DIR}"
}

# Extract the "suite" field from a JSON file.
# Prefers jq; falls back to python3.
extract_suite() {
  local file="$1"
  if command -v jq &>/dev/null; then
    jq -r .suite "${file}"
  else
    python3 -c "import sys,json; print(json.load(sys.stdin)['suite'])" < "${file}"
  fi
}

# Validate that a file exists and is parseable JSON.
validate_json_file() {
  local file="$1"
  if [[ ! -f "${file}" ]]; then
    error "File not found: ${file}"
    exit 1
  fi
  if command -v jq &>/dev/null; then
    if ! jq empty "${file}" 2>/dev/null; then
      error "Invalid JSON: ${file}"
      exit 1
    fi
  else
    if ! python3 -c "import sys,json; json.load(sys.stdin)" < "${file}" 2>/dev/null; then
      error "Invalid JSON: ${file}"
      exit 1
    fi
  fi
}

# ── commands ───────────────────────────────────────────────────────────────────

cmd_promote() {
  local result_file="${1:-}"
  if [[ -z "${result_file}" ]]; then
    error "promote requires a result file argument"
    echo "  Usage: bash scripts/bench-baseline.sh promote <result-file>" >&2
    exit 1
  fi

  validate_json_file "${result_file}"

  local suite
  suite="$(extract_suite "${result_file}")"

  if [[ -z "${suite}" || "${suite}" == "null" ]]; then
    error "Could not read 'suite' field from ${result_file}"
    exit 1
  fi

  ensure_dir
  local dest="${BASELINES_DIR}/${suite}.baseline.json"
  cp "${result_file}" "${dest}"
  info "Promoted ${suite} baseline from ${result_file}"
}

cmd_list() {
  ensure_dir

  local files=("${BASELINES_DIR}"/*.baseline.json)
  if [[ ! -e "${files[0]}" ]]; then
    warn "No baselines found in ${BASELINES_DIR}"
    return 0
  fi

  # Header
  printf "%-30s  %-42s  %s\n" "SUITE" "COMMIT" "TIMESTAMP"
  printf "%-30s  %-42s  %s\n" "------------------------------" "------------------------------------------" "-------------------"

  for f in "${files[@]}"; do
    local suite commit timestamp
    suite="$(basename "${f}" .baseline.json)"
    if command -v jq &>/dev/null; then
      commit="$(jq -r '.commit // "n/a"' "${f}")"
      timestamp="$(jq -r '.timestamp // "n/a"' "${f}")"
    else
      commit="$(python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('commit','n/a'))" < "${f}")"
      timestamp="$(python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('timestamp','n/a'))" < "${f}")"
    fi
    printf "%-30s  %-42s  %s\n" "${suite}" "${commit}" "${timestamp}"
  done
}

cmd_show() {
  local suite="${1:-}"
  if [[ -z "${suite}" ]]; then
    error "show requires a suite name argument"
    echo "  Usage: bash scripts/bench-baseline.sh show <suite>" >&2
    exit 1
  fi

  ensure_dir
  local baseline="${BASELINES_DIR}/${suite}.baseline.json"
  if [[ ! -f "${baseline}" ]]; then
    error "No baseline found for suite '${suite}' (looked for ${baseline})"
    exit 1
  fi

  if command -v jq &>/dev/null; then
    jq . "${baseline}"
  else
    python3 -c "import sys,json; json.dump(json.load(sys.stdin), sys.stdout, indent=2)" < "${baseline}"
    echo
  fi
}

cmd_compare() {
  local suite="${1:-}"
  local result_file="${2:-}"

  if [[ -z "${suite}" || -z "${result_file}" ]]; then
    error "compare requires a suite name and a result file"
    echo "  Usage: bash scripts/bench-baseline.sh compare <suite> <result-file>" >&2
    exit 1
  fi

  ensure_dir
  local baseline="${BASELINES_DIR}/${suite}.baseline.json"
  if [[ ! -f "${baseline}" ]]; then
    warn "No baseline found for suite '${suite}' — skipping comparison"
    exit 0
  fi

  validate_json_file "${result_file}"

  local compare_js="${REPO_ROOT}/backend/tests/bench/compare.js"
  local compare_ts="${REPO_ROOT}/backend/tests/bench/compare.ts"

  if [[ -f "${compare_js}" ]]; then
    node "${compare_js}" "${baseline}" "${result_file}"
  elif command -v ts-node &>/dev/null && [[ -f "${compare_ts}" ]]; then
    ts-node "${compare_ts}" "${baseline}" "${result_file}"
  else
    error "Compare script not found. Expected: ${compare_js}"
    error "  Compile it first, or install ts-node and provide ${compare_ts}"
    exit 1
  fi
}

cmd_help() {
  cat <<'EOF'
bench-baseline.sh – manage StellarFox benchmark baselines

Usage:
  bash scripts/bench-baseline.sh promote <result-file>
      Copy a bench result JSON to backend/bench-baselines/<suite>.baseline.json

  bash scripts/bench-baseline.sh list
      List all current baselines (suite, commit, timestamp).

  bash scripts/bench-baseline.sh show <suite>
      Pretty-print the baseline JSON for the given suite.

  bash scripts/bench-baseline.sh compare <suite> <result-file>
      Compare a result file against the stored baseline for <suite>.
      Runs node backend/tests/bench/compare.js (falls back to ts-node).

  bash scripts/bench-baseline.sh help
      Print this message.
EOF
}

# ── dispatch ───────────────────────────────────────────────────────────────────

COMMAND="${1:-help}"
shift || true

case "${COMMAND}" in
  promote) cmd_promote "$@" ;;
  list)    cmd_list    "$@" ;;
  show)    cmd_show    "$@" ;;
  compare) cmd_compare "$@" ;;
  help|--help|-h) cmd_help ;;
  *)
    error "Unknown command: ${COMMAND}"
    echo "" >&2
    cmd_help >&2
    exit 1
    ;;
esac
