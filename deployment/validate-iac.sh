#!/usr/bin/env bash
#
# validate-iac.sh — Infrastructure-as-Code validation gate.
#
# Validates Terraform and Kubernetes manifests for compliance and best
# practices before deployment:
#   * terraform fmt -check / terraform validate
#   * terraform plan (for review) + drift detection against live state
#   * policy-as-code evaluation (Conftest/OPA or Checkov) covering resource
#     compliance and security (no public buckets, resource limits,
#     non-root containers)
#   * tflint and kubeconform/kubeval linting
#   * cost estimation with Infracost
#
# Fails on any policy violation and writes a JSON attestation to
# .deployment-artifacts/iac-validation.json which deploy.sh checks before
# deploying.
#
# Usage:
#   deployment/validate-iac.sh [--terraform-dir DIR] [--k8s-dir DIR]
#                              [--env ENV] [--skip-cost] [--skip-drift]
#                              [--skip-plan] [--strict] [--help]
#
# Exit codes:
#   0  all checks passed (attestation written with status "passed")
#   1  one or more validation/policy checks failed
#   2  usage or environment error (missing tooling, bad arguments)

set -uo pipefail

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ARTIFACTS_DIR="${REPO_ROOT}/.deployment-artifacts"
ATTESTATION_FILE="${ARTIFACTS_DIR}/iac-validation.json"
WORK_DIR="${ARTIFACTS_DIR}/iac-work"

TERRAFORM_DIR="${REPO_ROOT}/infrastructure/terraform"
K8S_DIR="${REPO_ROOT}/infrastructure/kubernetes"
POLICY_DIR="${REPO_ROOT}/infrastructure/policies"
ENVIRONMENT="${ENVIRONMENT:-production}"

SKIP_COST=0
SKIP_DRIFT=0
SKIP_PLAN=0
STRICT=0

# Track results for the attestation.
declare -a CHECK_NAMES=()
declare -a CHECK_STATUSES=()
declare -a CHECK_DETAILS=()
FAILURES=0

# ---------------------------------------------------------------------------
# Logging helpers
# ---------------------------------------------------------------------------
log()  { printf '[validate-iac] %s\n' "$*"; }
warn() { printf '[validate-iac] WARN: %s\n' "$*" >&2; }
err()  { printf '[validate-iac] ERROR: %s\n' "$*" >&2; }

usage() {
  cat <<'EOF'
Usage: deployment/validate-iac.sh [options]

Options:
  --terraform-dir DIR   Directory containing Terraform configuration
                        (default: infrastructure/terraform)
  --k8s-dir DIR         Directory containing Kubernetes manifests
                        (default: infrastructure/kubernetes)
  --policy-dir DIR      Directory containing policy-as-code rules
                        (default: infrastructure/policies)
  --env ENV             Target environment name (default: production)
  --skip-cost           Skip Infracost cost estimation
  --skip-drift          Skip drift detection against live state
  --skip-plan           Skip terraform plan generation
  --strict              Treat warnings/skipped checks as failures
  -h, --help            Show this help

Writes a JSON attestation to .deployment-artifacts/iac-validation.json.
EOF
}

# ---------------------------------------------------------------------------
# Argument parsing
# ---------------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --terraform-dir) TERRAFORM_DIR="$2"; shift 2 ;;
    --k8s-dir)       K8S_DIR="$2"; shift 2 ;;
    --policy-dir)    POLICY_DIR="$2"; shift 2 ;;
    --env)           ENVIRONMENT="$2"; shift 2 ;;
    --skip-cost)     SKIP_COST=1; shift ;;
    --skip-drift)    SKIP_DRIFT=1; shift ;;
    --skip-plan)     SKIP_PLAN=1; shift ;;
    --strict)        STRICT=1; shift ;;
    -h|--help)       usage; exit 0 ;;
    *) err "Unknown argument: $1"; usage; exit 2 ;;
  esac
done

# ---------------------------------------------------------------------------
# Result recording
# ---------------------------------------------------------------------------
record_check() {
  local name="$1" status="$2" detail="$3"
  CHECK_NAMES+=("$name")
  CHECK_STATUSES+=("$status")
  CHECK_DETAILS+=("$detail")
  case "$status" in
    passed) log "PASS: ${name} — ${detail}" ;;
    skipped)
      log "SKIP: ${name} — ${detail}"
      if [[ "$STRICT" -eq 1 ]]; then
        FAILURES=$((FAILURES + 1))
      fi
      ;;
    failed)
      err "FAIL: ${name} — ${detail}"
      FAILURES=$((FAILURES + 1))
      ;;
  esac
}

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '%s' "$s"
}

write_attestation() {
  local status="passed"
  if [[ "$FAILURES" -gt 0 ]]; then
    status="failed"
  fi

  mkdir -p "$ARTIFACTS_DIR"

  local timestamp
  timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  local git_sha="unknown"
  if command -v git >/dev/null 2>&1 && git -C "$REPO_ROOT" rev-parse HEAD >/dev/null 2>&1; then
    git_sha="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  fi

  local tmp_file="${ATTESTATION_FILE}.tmp"
  {
    printf '{\n'
    printf '  "schemaVersion": "1.0",\n'
    printf '  "generatedAt": "%s",\n' "$(json_escape "$timestamp")"
    printf '  "environment": "%s",\n' "$(json_escape "$ENVIRONMENT")"
    printf '  "gitSha": "%s",\n' "$(json_escape "$git_sha")"
    printf '  "status": "%s",\n' "$status"
    printf '  "failureCount": %d,\n' "$FAILURES"
    printf '  "checks": [\n'
    local i
    for i in "${!CHECK_NAMES[@]}"; do
      local comma=","
      if [[ "$i" -eq $(( ${#CHECK_NAMES[@]} - 1 )) ]]; then
        comma=""
      fi
      printf '    {\n'
      printf '      "name": "%s",\n' "$(json_escape "${CHECK_NAMES[$i]}")"
      printf '      "status": "%s",\n' "$(json_escape "${CHECK_STATUSES[$i]}")"
      printf '      "detail": "%s"\n' "$(json_escape "${CHECK_DETAILS[$i]}")"
      printf '    }%s\n' "$comma"
    done
    printf '  ]\n'
    printf '}\n'
  } > "$tmp_file"

  mv "$tmp_file" "$ATTESTATION_FILE"
  log "Attestation written to ${ATTESTATION_FILE} (status: ${status})"
}

# ---------------------------------------------------------------------------
# Tool detection
# ---------------------------------------------------------------------------
have() { command -v "$1" >/dev/null 2>&1; }

# ---------------------------------------------------------------------------
# Terraform checks
# ---------------------------------------------------------------------------
run_terraform_checks() {
  if [[ ! -d "$TERRAFORM_DIR" ]]; then
    record_check "terraform" "skipped" "Terraform directory not found: ${TERRAFORM_DIR}"
    return
  fi

  if ! have terraform; then
    record_check "terraform" "skipped" "terraform binary not installed"
    return
  fi

  local tf_files
  tf_files="$(find "$TERRAFORM_DIR" -maxdepth 3 -name '*.tf' -type f 2>/dev/null | head -n 1)"
  if [[ -z "$tf_files" ]]; then
    record_check "terraform" "skipped" "No .tf files found in ${TERRAFORM_DIR}"
    return
  fi

  # terraform fmt -check
  local fmt_out
  if fmt_out="$(terraform -chdir="$TERRAFORM_DIR" fmt -check -recursive -diff 2>&1)"; then
    record_check "terraform-fmt" "passed" "All Terraform files are correctly formatted"
  else
    record_check "terraform-fmt" "failed" "Terraform files need formatting: $(printf '%s' "$fmt_out" | head -n 20)"
  fi

  # terraform init (backend disabled for validation-only runs)
  local init_out
  if init_out="$(terraform -chdir="$TERRAFORM_DIR" init -input=false -backend=false -no-color 2>&1)"; then
    record_check "terraform-init" "passed" "Terraform initialized"
  else
    record_check "terraform-init" "failed" "terraform init failed: $(printf '%s' "$init_out" | tail -n 20)"
    return
  fi

  # terraform validate
  local validate_out
  if validate_out="$(terraform -chdir="$TERRAFORM_DIR" validate -no-color 2>&1)"; then
    record_check "terraform-validate" "passed" "Terraform configuration is valid"
  else
    record_check "terraform-validate" "failed" "terraform validate failed: $(printf '%s' "$validate_out" | tail -n 20)"
  fi
}

run_terraform_plan() {
  if [[ "$SKIP_PLAN" -eq 1 ]]; then
    record_check "terraform-plan" "skipped" "Skipped via --skip-plan"
    return
  fi

  if [[ ! -d "$TERRAFORM_DIR" ]] || ! have terraform; then
    record_check "terraform-plan" "skipped" "Terraform not available"
    return
  fi

  mkdir -p "$WORK_DIR"
  local plan_file="${WORK_DIR}/tfplan"
  local plan_json="${WORK_DIR}/tfplan.json"

  # Init with backend if possible so plan can compare against live state.
  if ! terraform -chdir="$TERRAFORM_DIR" init -input=false -no-color >/dev/null 2>&1; then
    record_check "terraform-plan" "skipped" "terraform init with backend unavailable; cannot generate plan"
    return
  fi

  local plan_out
  if plan_out="$(terraform -chdir="$TERRAFORM_DIR" plan -input=false -no-color -lock=false -out="$plan_file" 2>&1)"; then
    record_check "terraform-plan" "passed" "Terraform plan generated for review"
  else
    record_check "terraform-plan" "failed" "terraform plan failed: $(printf '%s' "$plan_out" | tail -n 20)"
    return
  fi

  if terraform -chdir="$TERRAFORM_DIR" show -json "$plan_file" > "$plan_json" 2>/dev/null; then
    log "Plan JSON written to ${plan_json}"
  else
    warn "Could not render plan JSON"
  fi

  # Drift detection: compare plan output to live state.
  if [[ "$SKIP_DRIFT" -eq 1 ]]; then
    record_check "terraform-drift" "skipped" "Skipped via --skip-drift"
    return
  fi

  local drift_out
  if drift_out="$(terraform -chdir="$TERRAFORM_DIR" plan -input=false -no-color -lock=false -detailed-exitcode 2>&1)"; then
    record_check "terraform-drift" "passed" "No drift detected between configuration and live state"
  else
    local rc=$?
    if [[ "$rc" -eq 2 ]]; then
      record_check "terraform-drift" "failed" "Drift detected: live state differs from configuration"
    else
      record_check "terraform-drift" "skipped" "Drift detection could not run (exit ${rc})"
    fi
  fi
}

# ---------------------------------------------------------------------------
# Linting: tflint
# ---------------------------------------------------------------------------
run_tflint() {
  if [[ ! -d "$TERRAFORM_DIR" ]]; then
    record_check "tflint" "skipped" "Terraform directory not found"
    return
  fi

  if ! have tflint; then
    record_check "tflint" "skipped" "tflint binary not installed"
    return
  fi

  local out
  if out="$(tflint --chdir="$TERRAFORM_DIR" --recursive --no-color 2>&1)"; then
    record_check "tflint" "passed" "tflint found no issues"
  else
    record_check "tflint" "failed" "tflint reported issues: $(printf '%s' "$out" | tail -n 20)"
  fi
}

# ---------------------------------------------------------------------------
# Kubernetes manifest validation: kubeconform / kubeval
# ---------------------------------------------------------------------------
run_k8s_schema_validation() {
  if [[ ! -d "$K8S_DIR" ]]; then
    record_check "k8s-schema" "skipped" "Kubernetes directory not found: ${K8S_DIR}"
    return
  fi

  local manifests
  manifests="$(find "$K8S_DIR" -type f \( -name '*.yaml' -o -name '*.yml' \) 2>/dev/null)"
  if [[ -z "$manifests" ]]; then
    record_check "k8s-schema" "skipped" "No Kubernetes manifests found in ${K8S_DIR}"
    return
  fi

  if have kubeconform; then
    local out
    if out="$(printf '%s\n' "$manifests" | xargs kubeconform -strict -summary -ignore-missing-schemas 2>&1)"; then
      record_check "k8s-schema" "passed" "kubeconform validated all manifests"
    else
      record_check "k8s-schema" "failed" "kubeconform reported invalid manifests: $(printf '%s' "$out" | tail -n 20)"
    fi
  elif have kubeval; then
    local out
    if out="$(printf '%s\n' "$manifests" | xargs kubeval --strict --ignore-missing-schemas 2>&1)"; then
      record_check "k8s-schema" "passed" "kubeval validated all manifests"
    else
      record_check "k8s-schema" "failed" "kubeval reported invalid manifests: $(printf '%s' "$out" | tail -n 20)"
    fi
  else
    record_check "k8s-schema" "skipped" "Neither kubeconform nor kubeval installed"
  fi
}

# ---------------------------------------------------------------------------
# Policy-as-code: Conftest/OPA or Checkov
# ---------------------------------------------------------------------------
run_policy_checks() {
  local plan_json="${WORK_DIR}/tfplan.json"
  local policy_targets=()

  if [[ -d "$K8S_DIR" ]]; then
    policy_targets+=("$K8S_DIR")
  fi
  if [[ -f "$plan_json" ]]; then
    policy_targets+=("$plan_json")
  fi

  if [[ ${#policy_targets[@]} -eq 0 ]]; then
    record_check "policy-as-code" "skipped" "No Terraform plan or Kubernetes manifests to evaluate"
    return
  fi

  if have conftest && [[ -d "$POLICY_DIR" ]]; then
    local out
    if out="$(conftest test --policy "$POLICY_DIR" --all-namespaces "${policy_targets[@]}" 2>&1)"; then
      record_check "policy-as-code" "passed" "Conftest policy evaluation passed"
    else
      record_check "policy-as-code" "failed" "Conftest policy violations: $(printf '%s' "$out" | tail -n 30)"
    fi
  elif have checkov; then
    local out
    local checkov_args=(-d "$K8S_DIR" --quiet --compact)
    if [[ -f "$plan_json" ]]; then
      checkov_args+=(-f "$plan_json")
    fi
    if out="$(checkov "${checkov_args[@]}" 2>&1)"; then
      record_check "policy-as-code" "passed" "Checkov policy evaluation passed"
    else
      record_check "policy-as-code" "failed" "Checkov policy violations: $(printf '%s' "$out" | tail -n 30)"
    fi
  else
    record_check "policy-as-code" "skipped" "Neither conftest (with policies) nor checkov available"
  fi
}

# ---------------------------------------------------------------------------
# Cost estimation: Infracost
# ---------------------------------------------------------------------------
run_cost_estimation() {
  if [[ "$SKIP_COST" -eq 1 ]]; then
    record_check "cost-estimation" "skipped" "Skipped via --skip-cost"
    return
  fi

  if [[ ! -d "$TERRAFORM_DIR" ]]; then
    record_check "cost-estimation" "skipped" "Terraform directory not found"
    return
  fi

  if ! have infracost; then
    record_check "cost-estimation" "skipped" "infracost binary not installed"
    return
  fi

  local plan_json="${WORK_DIR}/tfplan.json"
  local cost_json="${WORK_DIR}/infracost.json"

  if [[ ! -f "$plan_json" ]]; then
    record_check "cost-estimation" "skipped" "No Terraform plan JSON available for cost estimation"
    return
  fi

  local out
  if out="$(infracost breakdown --path "$plan_json" --format json --out-file "$cost_json" 2>&1)"; then
    local monthly_cost="unknown"
    if have jq && [[ -f "$cost_json" ]]; then
      monthly_cost="$(jq -r '.totalMonthlyCost // "unknown"' "$cost_json" 2>/dev/null || echo unknown)"
    fi
    record_check "cost-estimation" "passed" "Estimated monthly cost: ${monthly_cost}"
  else
    record_check "cost-estimation" "skipped" "Infracost estimation unavailable: $(printf '%s' "$out" | tail -n 5)"
  fi
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
main() {
  log "Starting IaC validation (environment: ${ENVIRONMENT})"
  mkdir -p "$ARTIFACTS_DIR" "$WORK_DIR"

  run_terraform_checks
  run_terraform_plan
  run_tflint
  run_k8s_schema_validation
  run_policy_checks
  run_cost_estimation

  write_attestation

  if [[ "$FAILURES" -gt 0 ]]; then
    err "IaC validation failed with ${FAILURES} failure(s). Deployment blocked."
    exit 1
  fi

  log "IaC validation passed."
  exit 0
}

main "$@"