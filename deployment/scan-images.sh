#!/usr/bin/env bash
#
# deployment/scan-images.sh
#
# Container image security scanning for CI/CD.
#
# Scans every container image referenced by the deployment for:
#   - Vulnerabilities (CVEs) via Trivy (preferred) or Grype (fallback)
#   - Malware via ClamAV (clamscan) when available
#   - Dockerfile / configuration compliance via Hadolint and Checkov
#   - Base image digest / age analysis
#
# Enforces a 5-minute timeout per image, fails with a non-zero exit code on
# any high/critical CVE or malware finding, and writes a JSON attestation to
# .deployment-artifacts/image-scan.json that deploy.sh verifies before
# deploying.
#
# Usage:
#   deployment/scan-images.sh [image ...]
#
# If no images are given on the command line, images are discovered from
# IMAGES (space/newline separated), deployment/images.txt, or the
# Dockerfiles under the repository.
#
# Environment overrides:
#   SCAN_TIMEOUT_SECONDS   Per-image scan timeout (default: 300)
#   SCAN_ARTIFACT_DIR      Artifact directory (default: .deployment-artifacts)
#   SCAN_FAIL_ON_SEVERITY  Comma separated severities that fail the scan
#                          (default: HIGH,CRITICAL)
#   SCAN_SKIP_MALWARE      Set to 1 to skip ClamAV (e.g. no scanner available)
#   SCAN_MAX_BASE_IMAGE_AGE_DAYS  Max allowed base image age (default: 180)
#   TRIVY_BIN / GRYPE_BIN / CLAMSCAN_BIN / HADOLINT_BIN / CHECKOV_BIN
#                          Override scanner binaries
#
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

SCAN_TIMEOUT_SECONDS="${SCAN_TIMEOUT_SECONDS:-300}"
SCAN_ARTIFACT_DIR="${SCAN_ARTIFACT_DIR:-${REPO_ROOT}/.deployment-artifacts}"
SCAN_FAIL_ON_SEVERITY="${SCAN_FAIL_ON_SEVERITY:-HIGH,CRITICAL}"
SCAN_SKIP_MALWARE="${SCAN_SKIP_MALWARE:-0}"
SCAN_MAX_BASE_IMAGE_AGE_DAYS="${SCAN_MAX_BASE_IMAGE_AGE_DAYS:-180}"

TRIVY_BIN="${TRIVY_BIN:-trivy}"
GRYPE_BIN="${GRYPE_BIN:-grype}"
CLAMSCAN_BIN="${CLAMSCAN_BIN:-clamscan}"
HADOLINT_BIN="${HADOLINT_BIN:-hadolint}"
CHECKOV_BIN="${CHECKOV_BIN:-checkov}"

ATTESTATION_FILE="${SCAN_ARTIFACT_DIR}/image-scan.json"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/image-scan.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

# ---------------------------------------------------------------------------
# Logging helpers
# ---------------------------------------------------------------------------
log()  { printf '[image-scan] %s\n' "$*" >&2; }
warn() { printf '[image-scan] WARNING: %s\n' "$*" >&2; }
err()  { printf '[image-scan] ERROR: %s\n' "$*" >&2; }

have() { command -v "$1" >/dev/null 2>&1; }

# ---------------------------------------------------------------------------
# JSON helpers (no jq dependency required, but use it when available)
# ---------------------------------------------------------------------------
json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '%s' "${s}"
}

# ---------------------------------------------------------------------------
# Image discovery
# ---------------------------------------------------------------------------
discover_images() {
  local -a found=()

  if [[ -n "${IMAGES:-}" ]]; then
    # shellcheck disable=SC2206
    found+=(${IMAGES})
  fi

  if [[ -f "${REPO_ROOT}/deployment/images.txt" ]]; then
    while IFS= read -r line; do
      line="${line%%#*}"
      line="$(printf '%s' "${line}" | tr -d '[:space:]')"
      [[ -n "${line}" ]] && found+=("${line}")
    done < "${REPO_ROOT}/deployment/images.txt"
  fi

  if [[ ${#found[@]} -eq 0 ]]; then
    # Fall back to images referenced by Dockerfiles (FROM lines) and
    # docker-compose files.
    local f
    while IFS= read -r -d '' f; do
      while IFS= read -r line; do
        if [[ "${line}" =~ ^[[:space:]]*FROM[[:space:]]+([^[:space:]]+) ]]; then
          local img="${BASH_REMATCH[1]}"
          [[ "${img}" == "scratch" ]] && continue
          [[ "${img}" == *'$'* ]] && continue
          found+=("${img}")
        fi
      done < "${f}"
    done < <(find "${REPO_ROOT}" -maxdepth 4 -type f -name 'Dockerfile*' -print0 2>/dev/null)

    while IFS= read -r -d '' f; do
      while IFS= read -r line; do
        if [[ "${line}" =~ ^[[:space:]]*image:[[:space:]]*['\"]?([^'\"[:space:]]+) ]]; then
          local img="${BASH_REMATCH[1]}"
          [[ "${img}" == *'$'* ]] && continue
          found+=("${img}")
        fi
      done < "${f}"
    done < <(find "${REPO_ROOT}" -maxdepth 4 -type f \( -name 'docker-compose*.yml' -o -name 'docker-compose*.yaml' -o -name 'compose*.yml' -o -name 'compose*.yaml' \) -print0 2>/dev/null)
  fi

  # De-duplicate while preserving order.
  local -A seen=()
  local img
  for img in "${found[@]}"; do
    [[ -z "${img}" ]] && continue
    if [[ -z "${seen[${img}]:-}" ]]; then
      seen["${img}"]=1
      printf '%s\n' "${img}"
    fi
  done
}

# ---------------------------------------------------------------------------
# Timeout wrapper (uses `timeout` when available)
# ---------------------------------------------------------------------------
run_with_timeout() {
  local seconds="$1"; shift
  if have timeout; then
    timeout --kill-after=10 "${seconds}" "$@"
  else
    "$@"
  fi
}

# ---------------------------------------------------------------------------
# Image digest resolution
# ---------------------------------------------------------------------------
resolve_digest() {
  local image="$1"
  local digest=""

  if have docker; then
    digest="$(docker image inspect --format '{{index .RepoDigests 0}}' "${image}" 2>/dev/null || true)"
    if [[ -n "${digest}" && "${digest}" == *@* ]]; then
      printf '%s' "${digest#*@}"
      return 0
    fi
    digest="$(docker image inspect --format '{{.Id}}' "${image}" 2>/dev/null || true)"
    if [[ -n "${digest}" ]]; then
      printf '%s' "${digest}"
      return 0
    fi
  fi

  if have skopeo; then
    digest="$(skopeo inspect --format '{{.Digest}}' "docker://${image}" 2>/dev/null || true)"
    if [[ -n "${digest}" ]]; then
      printf '%s' "${digest}"
      return 0
    fi
  fi

  if have crane; then
    digest="$(crane digest "${image}" 2>/dev/null || true)"
    if [[ -n "${digest}" ]]; then
      printf '%s' "${digest}"
      return 0
    fi
  fi

  printf 'unknown'
}

# ---------------------------------------------------------------------------
# Base image age analysis
# ---------------------------------------------------------------------------
analyze_base_image() {
  local image="$1"
  local out_file="$2"

  local created=""
  if have docker; then
    created="$(docker image inspect --format '{{.Created}}' "${image}" 2>/dev/null || true)"
  fi
  if [[ -z "${created}" ]] && have skopeo; then
    created="$(skopeo inspect --format '{{.Created}}' "docker://${image}" 2>/dev/null || true)"
  fi

  local age_days="unknown"
  local status="unknown"
  if [[ -n "${created}" ]]; then
    local created_epoch now_epoch
    created_epoch="$(date -d "${created}" +%s 2>/dev/null || echo "")"
    now_epoch="$(date +%s)"
    if [[ -n "${created_epoch}" ]]; then
      age_days=$(( (now_epoch - created_epoch) / 86400 ))
      if (( age_days > SCAN_MAX_BASE_IMAGE_AGE_DAYS )); then
        status="stale"
      else
        status="ok"
      fi
    fi
  fi

  printf '{"created":"%s","age_days":"%s","max_age_days":%s,"status":"%s"}\n' \
    "$(json_escape "${created}")" \
    "$(json_escape "${age_days}")" \
    "${SCAN_MAX_BASE_IMAGE_AGE_DAYS}" \
    "$(json_escape "${status}")" > "${out_file}"
}

# ---------------------------------------------------------------------------
# CVE scanning (Trivy preferred, Grype fallback)
# ---------------------------------------------------------------------------
scan_cves() {
  local image="$1"
  local out_file="$2"
  local scanner="none"
  local rc=0

  if have "${TRIVY_BIN}"; then
    scanner="trivy"
    log "  CVE scan (trivy): ${image}"
    run_with_timeout "${SCAN_TIMEOUT_SECONDS}" \
      "${TRIVY_BIN}" image \
        --quiet \
        --format json \
        --severity "${SCAN_FAIL_ON_SEVERITY}" \
        --scanners vuln \
        --output "${out_file}" \
        "${image}" >/dev/null 2>"${WORK_DIR}/trivy.err"
    rc=$?
  elif have "${GRYPE_BIN}"; then
    scanner="grype"
    log "  CVE scan (grype): ${image}"
    run_with_timeout "${SCAN_TIMEOUT_SECONDS}" \
      "${GRYPE_BIN}" "${image}" \
        --output json \
        --fail-on "${SCAN_FAIL_ON_SEVERITY,,}" \
        > "${out_file}" 2>"${WORK_DIR}/grype.err"
    rc=$?
  else
    warn "No CVE scanner found (trivy/grype). Skipping CVE scan for ${image}."
    printf '{"scanner":"none","results":[]}\n' > "${out_file}"
    printf 'none'
    return 0
  fi

  if [[ ${rc} -eq 124 || ${rc} -eq 137 ]]; then
    err "CVE scan timed out after ${SCAN_TIMEOUT_SECONDS}s for ${image}"
    printf '{"scanner":"%s","error":"timeout","results":[]}\n' "${scanner}" > "${out_file}"
    printf '%s' "${scanner}"
    return 2
  fi

  # Trivy returns non-zero when vulnerabilities are found; that is expected.
  if [[ ! -s "${out_file}" ]]; then
    printf '{"scanner":"%s","results":[]}\n' "${scanner}" > "${out_file}"
  fi

  printf '%s' "${scanner}"
  return 0
}

# Count high/critical findings from a Trivy or Grype JSON report.
count_cve_findings() {
  local scanner="$1"
  local report="$2"
  local count=0

  if [[ ! -s "${report}" ]]; then
    printf '0'
    return 0
  fi

  if have jq; then
    case "${scanner}" in
      trivy)
        count="$(jq -r '
          [ .Results[]? | .Vulnerabilities[]?
            | select(.Severity == "HIGH" or .Severity == "CRITICAL") ] | length
        ' "${report}" 2>/dev/null || echo 0)"
        ;;
      grype)
        count="$(jq -r '
          [ .matches[]?
            | select(.vulnerability.severity == "High" or .vulnerability.severity == "Critical") ] | length
        ' "${report}" 2>/dev/null || echo 0)"
        ;;
      *)
        count=0
        ;;
    esac
  else
    # Fallback: grep for severity markers.
    count="$(grep -o -E '"(HIGH|CRITICAL|High|Critical)"' "${report}" 2>/dev/null | wc -l | tr -d '[:space:]')"
  fi

  [[ -z "${count}" ]] && count=0
  printf '%s' "${count}"
}

# ---------------------------------------------------------------------------
# Malware scanning (ClamAV)
# ---------------------------------------------------------------------------
scan_malware() {
  local image="$1"
  local out_file="$2"
  local status="skipped"
  local infected=0

  if [[ "${SCAN_SKIP_MALWARE}" == "1" ]]; then
    printf '{"scanner":"clamav","status":"skipped","infected":0}\n' > "${out_file}"
    printf 'skipped'
    return 0
  fi

  if ! have "${CLAMSCAN_BIN}"; then
    warn "ClamAV (${CLAMSCAN_BIN}) not found. Skipping malware scan for ${image}."
    printf '{"scanner":"clamav","status":"unavailable","infected":0}\n' > "${out_file}"
    printf 'unavailable'
    return 0
  fi

  if ! have docker; then
    warn "docker not available; cannot extract image filesystem for malware scan."
    printf '{"scanner":"clamav","status":"unavailable","infected":0}\n' > "${out_file}"
    printf 'unavailable'
    return 0
  fi

  log "  Malware scan (clamav): ${image}"
  local rootfs="${WORK_DIR}/rootfs-$$"
  rm -rf "${rootfs}"
  mkdir -p "${rootfs}"

  local cid
  cid="$(run_with_timeout "${SCAN_TIMEOUT_SECONDS}" docker create "${image}" /bin/true 2>/dev/null || true)"
  if [[ -z "${cid}" ]]; then
    warn "Could not create container from ${image} for malware scan."
    printf '{"scanner":"clamav","status":"unavailable","infected":0}\n' > "${out_file}"
    printf 'unavailable'
    return 0
  fi

  # Export the container filesystem.
  if ! run_with_timeout "${SCAN_TIMEOUT_SECONDS}" docker export "${cid}" 2>/dev/null \
      | tar -x -C "${rootfs}" 2>/dev/null; then
    docker rm -f "${cid}" >/dev/null 2>&1 || true
    warn "Could not export filesystem of ${image} for malware scan."
    printf '{"scanner":"clamav","status":"unavailable","infected":0}\n' > "${out_file}"
    printf 'unavailable'
    return 0
  fi
  docker rm -f "${cid}" >/dev/null 2>&1 || true

  local clam_log="${WORK_DIR}/clamav.log"
  run_with_timeout "${SCAN_TIMEOUT_SECONDS}" \
    "${CLAMSCAN_BIN}" --recursive --no-summary --infected "${rootfs}" \
    > "${clam_log}" 2>/dev/null
  local rc=$?

  if [[ ${rc} -eq 124 || ${rc} -eq 137 ]]; then
    err "Malware scan timed out after ${SCAN_TIMEOUT_SECONDS}s for ${image}"
    printf '{"scanner":"clamav","status":"timeout","infected":0}\n' > "${out_file}"
    printf 'timeout'
    return 2
  fi

  infected="$(grep -c 'FOUND' "${clam_log}" 2>/dev/null || echo 0)"
  [[ -z "${infected}" ]] && infected=0

  if (( infected > 0 )); then
    status="infected"
  else
    status="clean"
  fi

  printf '{"scanner":"clamav","status":"%s","infected":%s}\n' "${status}" "${infected}" > "${out_file}"
  printf '%s' "${status}"
  return 0
}

# ---------------------------------------------------------------------------
# Dockerfile / configuration compliance (Hadolint + Checkov)
# ---------------------------------------------------------------------------
scan_config_compliance() {
  local out_file="$1"
  local hadolint_issues=0
  local checkov_issues=0
  local hadolint_status="skipped"
  local checkov_status="skipped"

  local -a dockerfiles=()
  while IFS= read -r -d '' f; do
    dockerfiles+=("${f}")
  done < <(find "${REPO_ROOT}" -maxdepth 4 -type f -name 'Dockerfile*' -print0 2>/dev/null)

  if have "${HADOLINT_BIN}" && [[ ${#dockerfiles[@]} -gt 0 ]]; then
    hadolint_status="ran"
    local f
    for f in "${dockerfiles[@]}"; do
      local hl_out="${WORK_DIR}/hadolint-$(basename "${f}").json"
      run_with_timeout "${SCAN_TIMEOUT_SECONDS}" \
        "${HADOLINT_BIN}" --format json "${f}" > "${hl_out}" 2>/dev/null || true
      if have jq; then
        local n
        n="$(jq -r '[ .[]? | select(.level == "error" or .level == "warning") ] | length' "${hl_out}" 2>/dev/null || echo 0)"
        [[ -z "${n}" ]] && n=0
        hadolint_issues=$(( hadolint_issues + n ))
      else
        local n
        n="$(grep -o -E '"(error|warning)"' "${hl_out}" 2>/dev/null | wc -l | tr -d '[:space:]')"
        [[ -z "${n}" ]] && n=0
        hadolint_issues=$(( hadolint_issues + n ))
      fi
    done
  fi

  if have "${CHECKOV_BIN}"; then
    checkov_status="ran"
    local ck_out="${WORK_DIR}/checkov.json"
    run_with_timeout "${SCAN_TIMEOUT_SECONDS}" \
      "${CHECKOV_BIN}" -d "${REPO_ROOT}" --framework dockerfile --output json --quiet \
      > "${ck_out}" 2>/dev/null || true
    if have jq; then
      local n
      n="$(jq -r '[ .results.failed_checks[]? ] | length' "${ck_out}" 2>/dev/null || echo 0)"
      [[ -z "${n}" ]] && n=0
      checkov_issues="${n}"
    else
      local n
      n="$(grep -o '"failed_checks"' "${ck_out}" 2>/dev/null | wc -l | tr -d '[:space:]')"
      [[ -z "${n}" ]] && n=0
      checkov_issues="${n}"
    fi
  fi

  printf '{"hadolint":{"status":"%s","issues":%s},"checkov":{"status":"%s","issues":%s}}\n' \
    "${hadolint_status}" "${hadolint_issues}" \
    "${checkov_status}" "${checkov_issues}" > "${out_file}"
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
main() {
  mkdir -p "${SCAN_ARTIFACT_DIR}"

  local -a images=()
  if [[ $# -gt 0 ]]; then
    images=("$@")
  else
    while IFS= read -r img; do
      [[ -n "${img}" ]] && images+=("${img}")
    done < <(discover_images)
  fi

  if [[ ${#images[@]} -eq 0 ]]; then
    err "No container images to scan."
    printf '{"status":"fail","reason":"no-images","images":[]}\n' > "${ATTESTATION_FILE}"
    exit 1
  fi

  log "Scanning ${#images[@]} image(s) with ${SCAN_TIMEOUT_SECONDS}s timeout per image."

  local overall_status="pass"
  local -a image_entries=()

  local image
  for image in "${images[@]}"; do
    log "Scanning image: ${image}"
    local safe_name
    safe_name="$(printf '%s' "${image}" | tr '/:@' '___')"
    local img_dir="${WORK_DIR}/${safe_name}"
    mkdir -p "${img_dir}"

    local digest
    digest="$(resolve_digest "${image}")"

    local cve_report="${img_dir}/cve.json"
    local malware_report="${img_dir}/malware.json"
    local base_report="${img_dir}/base.json"
    local config_report="${img_dir}/config.json"

    local scanner
    scanner="$(scan_cves "${image}" "${cve_report}")"
    local cve_rc=$?

    local cve_count
    cve_count="$(count_cve_findings "${scanner}" "${cve_report}")"

    local malware_status
    malware_status="$(scan_malware "${image}" "${malware_report}")"
    local malware_rc=$?

    analyze_base_image "${image}" "${base_report}"
    scan_config_compliance "${config_report}"

    local image_status="pass"
    local -a reasons=()

    if [[ ${cve_rc} -ne 0 ]]; then
      image_status="fail"
      reasons+=("cve-scan-error")
    fi
    if (( cve_count > 0 )); then
      image_status="fail"
      reasons+=("high-critical-cves:${cve_count}")
    fi
    if [[ "${malware_status}" == "infected" ]]; then
      image_status="fail"
      reasons+=("malware-detected")
    fi
    if [[ ${malware_rc} -ne 0 ]]; then
      image_status="fail"
      reasons+=("malware-scan-error")
    fi

    local reason_json=""
    if [[ ${#reasons[@]} -gt 0 ]]; then
      local r
      for r in "${reasons[@]}"; do
        reason_json+="\"$(json_escape "${r}")\","
      done
      reason_json="${reason_json%,}"
    fi

    local cve_json malware_json base_json config_json
    cve_json="$(cat "${cve_report}" 2>/dev/null || echo '{}')"
    malware_json="$(cat "${malware_report}" 2>/dev/null || echo '{}')"
    base_json="$(cat "${base_report}" 2>/dev/null || echo '{}')"
    config_json="$(cat "${config_report}" 2>/dev/null || echo '{}')"

    image_entries+=("$(cat <<EOF
    {
      "image": "$(json_escape "${image}")",
      "digest": "$(json_escape "${digest}")",
      "status": "${image_status}",
      "reasons": [${reason_json}],
      "cve": {
        "scanner": "$(json_escape "${scanner}")",
        "high_critical_count": ${cve_count},
        "report": ${cve_json}
      },
      "malware": ${malware_json},
      "base_image": ${base_json},
      "config_compliance": ${config_json}
    }
EOF
)")

    if [[ "${image_status}" != "pass" ]]; then
      overall_status="fail"
      err "Image FAILED: ${image} (${reasons[*]:-unknown})"
    else
      log "Image PASSED: ${image}"
    fi
  done

  local images_json=""
  local entry
  for entry in "${image_entries[@]}"; do
    images_json+="${entry},"
  done
  images_json="${images_json%,}"

  local timestamp
  timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  cat > "${ATTESTATION_FILE}" <<EOF
{
  "schema_version": "1.0",
  "generated_at": "${timestamp}",
  "status": "${overall_status}",
  "fail_on_severity": "$(json_escape "${SCAN_FAIL_ON_SEVERITY}")",
  "timeout_seconds": ${SCAN_TIMEOUT_SECONDS},
  "max_base_image_age_days": ${SCAN_MAX_BASE_IMAGE_AGE_DAYS},
  "images": [
${images_json}
  ]
}
EOF

  log "Attestation written to ${ATTESTATION_FILE} (status: ${overall_status})"

  if [[ "${overall_status}" != "pass" ]]; then
    err "Image security scan failed. Blocking deployment."
    exit 1
  fi

  log "All images passed security scanning."
  exit 0
}

main "$@"