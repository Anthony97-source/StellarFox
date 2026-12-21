#!/usr/bin/env bash
#
# monitor-quota-usage.sh
#
# Reports ResourceQuota usage for the namespaces that have quotas defined
# (see k8s/resource-quotas.yaml). Prints used vs. hard limits for CPU and
# memory so operators can spot namespaces approaching their quota.
#
# Also emits cost-optimization reporting: right-sizing recommendations based
# on quota usage vs. actual consumption, over-provisioned namespaces,
# spot/reserved instance eligibility, storage tier usage, network cost
# estimates, and alerts for quota pressure or savings opportunities.
#
# Usage:
#   ./scripts/monitor-quota-usage.sh [namespace ...]
#
# If no namespaces are given, the default set (default, staging, production)
# is checked. Requires kubectl configured against the target cluster.
#
# Environment variables:
#   QUOTA_ALERT_THRESHOLD   Percent of quota usage that triggers an alert (default: 80)
#   COST_JSON_OUTPUT        Path to write machine-readable JSON report (optional)
#   COST_CPU_HOURLY_USD     Blended CPU core-hour price in USD (default: 0.04)
#   COST_MEM_GB_HOURLY_USD  Blended memory GB-hour price in USD (default: 0.005)
#   COST_STORAGE_GB_MONTH_USD  Storage GB-month price in USD (default: 0.10)
#   COST_EGRESS_GB_USD      Network egress GB price in USD (default: 0.09)

set -euo pipefail

DEFAULT_NAMESPACES=("default" "staging" "production")

QUOTA_ALERT_THRESHOLD="${QUOTA_ALERT_THRESHOLD:-80}"
COST_JSON_OUTPUT="${COST_JSON_OUTPUT:-}"
COST_CPU_HOURLY_USD="${COST_CPU_HOURLY_USD:-0.04}"
COST_MEM_GB_HOURLY_USD="${COST_MEM_GB_HOURLY_USD:-0.005}"
COST_STORAGE_GB_MONTH_USD="${COST_STORAGE_GB_MONTH_USD:-0.10}"
COST_EGRESS_GB_USD="${COST_EGRESS_GB_USD:-0.09}"

# Over-provisioning thresholds (percent of quota actually consumed).
OVERPROVISIONED_THRESHOLD="${OVERPROVISIONED_THRESHOLD:-40}"
# Namespaces below this utilization are spot-instance eligible.
SPOT_ELIGIBLE_THRESHOLD="${SPOT_ELIGIBLE_THRESHOLD:-60}"
# Namespaces above this utilization are reserved-instance eligible.
RESERVED_ELIGIBLE_THRESHOLD="${RESERVED_ELIGIBLE_THRESHOLD:-75}"

if [[ $# -gt 0 ]]; then
  NAMESPACES=("$@")
else
  NAMESPACES=("${DEFAULT_NAMESPACES[@]}")
fi

if ! command -v kubectl >/dev/null 2>&1; then
  echo "error: kubectl not found in PATH" >&2
  exit 1
fi

exit_code=0

# Accumulators for the machine-readable report.
JSON_NAMESPACES=""
JSON_ALERTS=""
JSON_SAVINGS_TOTAL="0"

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  printf '%s' "${s}"
}

# Convert a Kubernetes quantity (e.g. "500m", "2", "1Gi", "512Mi") to a float.
# $1 = quantity, $2 = "cpu" or "memory"
quantity_to_float() {
  local q="$1" kind="$2"
  [[ -z "${q}" || "${q}" == "<none>" ]] && { echo "0"; return; }
  awk -v q="${q}" -v kind="${kind}" '
    function num(s) { return s + 0 }
    BEGIN {
      if (kind == "cpu") {
        if (q ~ /m$/) { sub(/m$/, "", q); printf "%.6f", num(q) / 1000 }
        else { printf "%.6f", num(q) }
      } else {
        if (q ~ /Ki$/) { sub(/Ki$/, "", q); printf "%.6f", num(q) / 1048576 }
        else if (q ~ /Mi$/) { sub(/Mi$/, "", q); printf "%.6f", num(q) / 1024 }
        else if (q ~ /Gi$/) { sub(/Gi$/, "", q); printf "%.6f", num(q) }
        else if (q ~ /Ti$/) { sub(/Ti$/, "", q); printf "%.6f", num(q) * 1024 }
        else if (q ~ /K$/) { sub(/K$/, "", q); printf "%.6f", num(q) / 1000000 }
        else if (q ~ /M$/) { sub(/M$/, "", q); printf "%.6f", num(q) / 1000 }
        else if (q ~ /G$/) { sub(/G$/, "", q); printf "%.6f", num(q) }
        else { printf "%.6f", num(q) / 1073741824 }
      }
    }'
}

# Compute percent used, guarding against zero hard limits.
pct_used() {
  local used="$1" hard="$2"
  awk -v u="${used}" -v h="${hard}" 'BEGIN {
    if (h + 0 <= 0) { print "0.0"; exit }
    printf "%.1f", (u / h) * 100
  }'
}

add_alert() {
  local ns="$1" severity="$2" kind="$3" message="$4"
  local esc
  esc=$(json_escape "${message}")
  echo "  [ALERT:${severity}] ${kind}: ${message}"
  if [[ -n "${JSON_ALERTS}" ]]; then
    JSON_ALERTS="${JSON_ALERTS},"
  fi
  JSON_ALERTS="${JSON_ALERTS}{\"namespace\":\"$(json_escape "${ns}")\",\"severity\":\"${severity}\",\"type\":\"${kind}\",\"message\":\"${esc}\"}"
}

for ns in "${NAMESPACES[@]}"; do
  echo "=============================================="
  echo "Namespace: ${ns}"
  echo "=============================================="

  if ! kubectl get namespace "${ns}" >/dev/null 2>&1; then
    echo "  namespace not found, skipping"
    echo
    continue
  fi

  quotas=$(kubectl get resourcequota -n "${ns}" -o name 2>/dev/null || true)
  if [[ -z "${quotas}" ]]; then
    echo "  no ResourceQuota defined"
    echo
    continue
  fi

  # Show the human-readable used/hard summary for each quota.
  kubectl describe resourcequota -n "${ns}"

  # Emit a compact machine-readable view of CPU/memory usage.
  echo "-- CPU / memory usage --"
  kubectl get resourcequota -n "${ns}" \
    -o custom-columns=\
NAME:.metadata.name,\
CPU_REQ_USED:.status.used.requests\.cpu,\
CPU_REQ_HARD:.status.hard.requests\.cpu,\
CPU_LIM_USED:.status.used.limits\.cpu,\
CPU_LIM_HARD:.status.hard.limits\.cpu,\
MEM_REQ_USED:.status.used.requests\.memory,\
MEM_REQ_HARD:.status.hard.requests\.memory,\
MEM_LIM_USED:.status.used.limits\.memory,\
MEM_LIM_HARD:.status.hard.limits\.memory 2>/dev/null || {
      echo "  unable to read quota status" >&2
      exit_code=1
    }

  # ---------------------------------------------------------------
  # Cost optimization analysis
  # ---------------------------------------------------------------
  echo "-- Cost optimization --"

  # Sum quota hard limits and used values across all quotas in the namespace.
  quota_rows=$(kubectl get resourcequota -n "${ns}" \
    -o jsonpath='{range .items[*]}{.status.used.requests\.cpu}{" "}{.status.hard.requests\.cpu}{" "}{.status.used.limits\.cpu}{" "}{.status.hard.limits\.cpu}{" "}{.status.used.requests\.memory}{" "}{.status.hard.requests\.memory}{" "}{.status.used.limits\.memory}{" "}{.status.hard.limits\.memory}{"\n"}{end}' 2>/dev/null || true)

  cpu_req_used=0; cpu_req_hard=0; cpu_lim_used=0; cpu_lim_hard=0
  mem_req_used=0; mem_req_hard=0; mem_lim_used=0; mem_lim_hard=0

  while read -r cr_u cr_h cl_u cl_h mr_u mr_h ml_u ml_h; do
    [[ -z "${cr_u:-}" ]] && continue
    cpu_req_used=$(awk -v a="${cpu_req_used}" -v b="$(quantity_to_float "${cr_u}" cpu)" 'BEGIN{printf "%.6f", a+b}')
    cpu_req_hard=$(awk -v a="${cpu_req_hard}" -v b="$(quantity_to_float "${cr_h}" cpu)" 'BEGIN{printf "%.6f", a+b}')
    cpu_lim_used=$(awk -v a="${cpu_lim_used}" -v b="$(quantity_to_float "${cl_u}" cpu)" 'BEGIN{printf "%.6f", a+b}')
    cpu_lim_hard=$(awk -v a="${cpu_lim_hard}" -v b="$(quantity_to_float "${cl_h}" cpu)" 'BEGIN{printf "%.6f", a+b}')
    mem_req_used=$(awk -v a="${mem_req_used}" -v b="$(quantity_to_float "${mr_u}" memory)" 'BEGIN{printf "%.6f", a+b}')
    mem_req_hard=$(awk -v a="${mem_req_hard}" -v b="$(quantity_to_float "${mr_h}" memory)" 'BEGIN{printf "%.6f", a+b}')
    mem_lim_used=$(awk -v a="${mem_lim_used}" -v b="$(quantity_to_float "${ml_u}" memory)" 'BEGIN{printf "%.6f", a+b}')
    mem_lim_hard=$(awk -v a="${mem_lim_hard}" -v b="$(quantity_to_float "${ml_h}" memory)" 'BEGIN{printf "%.6f", a+b}')
  done <<< "${quota_rows}"

  cpu_util=$(pct_used "${cpu_req_used}" "${cpu_req_hard}")
  mem_util=$(pct_used "${mem_req_used}" "${mem_req_hard}")
  cpu_lim_util=$(pct_used "${cpu_lim_used}" "${cpu_lim_hard}")
  mem_lim_util=$(pct_used "${mem_lim_used}" "${mem_lim_hard}")

  echo "  CPU request utilization: ${cpu_util}% (${cpu_req_used} / ${cpu_req_hard} cores)"
  echo "  Memory request utilization: ${mem_util}% (${mem_req_used} / ${mem_req_hard} GiB)"

  # Quota pressure alerts.
  awk -v u="${cpu_util}" -v t="${QUOTA_ALERT_THRESHOLD}" 'BEGIN{exit !(u >= t)}' && \
    add_alert "${ns}" "warning" "quota_cpu_pressure" "CPU request usage ${cpu_util}% exceeds ${QUOTA_ALERT_THRESHOLD}% of quota"
  awk -v u="${mem_util}" -v t="${QUOTA_ALERT_THRESHOLD}" 'BEGIN{exit !(u >= t)}' && \
    add_alert "${ns}" "warning" "quota_memory_pressure" "Memory request usage ${mem_util}% exceeds ${QUOTA_ALERT_THRESHOLD}% of quota"

  # Right-sizing: compare quota hard limits against actual pod consumption.
  actual_cpu=$(kubectl get pods -n "${ns}" \
    -o jsonpath='{range .items[*]}{range .spec.containers[*]}{.resources.requests.cpu}{"\n"}{end}{end}' 2>/dev/null \
    | awk '{print}' | while read -r q; do [[ -n "${q}" ]] && quantity_to_float "${q}" cpu; done \
    | awk '{s+=$1} END{printf "%.6f", s+0}')
  actual_mem=$(kubectl get pods -n "${ns}" \
    -o jsonpath='{range .items[*]}{range .spec.containers[*]}{.resources.requests.memory}{"\n"}{end}{end}' 2>/dev/null \
    | awk '{print}' | while read -r q; do [[ -n "${q}" ]] && quantity_to_float "${q}" memory; done \
    | awk '{s+=$1} END{printf "%.6f", s+0}')

  cpu_actual_util=$(pct_used "${actual_cpu}" "${cpu_req_hard}")
  mem_actual_util=$(pct_used "${actual_mem}" "${mem_req_hard}")

  echo "  Actual pod CPU requests: ${actual_cpu} cores (${cpu_actual_util}% of quota)"
  echo "  Actual pod memory requests: ${actual_mem} GiB (${mem_actual_util}% of quota)"

  # Right-sizing recommendation: if actual consumption is far below the quota
  # hard limit, recommend reducing the quota (and thus the reserved capacity).
  savings_usd=0
  if awk -v u="${cpu_actual_util}" -v t="${OVERPROVISIONED_THRESHOLD}" 'BEGIN{exit !(u < t && u >= 0)}' && \
     awk -v h="${cpu_req_hard}" 'BEGIN{exit !(h > 0)}'; then
    rec_cpu=$(awk -v h="${cpu_req_hard}" -v a="${actual_cpu}" 'BEGIN{printf "%.3f", (h - a) * 0.5}')
    cpu_savings=$(awk -v c="${rec_cpu}" -v p="${COST_CPU_HOURLY_USD}" 'BEGIN{printf "%.2f", c * p * 730}')
    savings_usd=$(awk -v a="${savings_usd}" -v b="${cpu_savings}" 'BEGIN{printf "%.2f", a+b}')
    echo "  RIGHT-SIZE: reduce CPU quota by ~${rec_cpu} cores (saves ~\$${cpu_savings}/month)"
    add_alert "${ns}" "info" "rightsizing_cpu" "CPU quota over-provisioned (${cpu_actual_util}% used); reduce by ~${rec_cpu} cores"
  fi
  if awk -v u="${mem_actual_util}" -v t="${OVERPROVISIONED_THRESHOLD}" 'BEGIN{exit !(u < t && u >= 0)}' && \
     awk -v h="${mem_req_hard}" 'BEGIN{exit !(h > 0)}'; then
    rec_mem=$(awk -v h="${mem_req_hard}" -v a="${actual_mem}" 'BEGIN{printf "%.3f", (h - a) * 0.5}')
    mem_savings=$(awk -v m="${rec_mem}" -v p="${COST_MEM_GB_HOURLY_USD}" 'BEGIN{printf "%.2f", m * p * 730}')
    savings_usd=$(awk -v a="${savings_usd}" -v b="${mem_savings}" 'BEGIN{printf "%.2f", a+b}')
    echo "  RIGHT-SIZE: reduce memory quota by ~${rec_mem} GiB (saves ~\$${mem_savings}/month)"
    add_alert "${ns}" "info" "rightsizing_memory" "Memory quota over-provisioned (${mem_actual_util}% used); reduce by ~${rec_mem} GiB"
  fi

  # Over-provisioned namespace detection.
  if awk -v c="${cpu_actual_util}" -v m="${mem_actual_util}" -v t="${OVERPROVISIONED_THRESHOLD}" \
       'BEGIN{exit !(c < t && m < t)}'; then
    echo "  OVER-PROVISIONED: namespace utilization below ${OVERPROVISIONED_THRESHOLD}%"
    add_alert "${ns}" "info" "overprovisioned_namespace" "Namespace is over-provisioned (CPU ${cpu_actual_util}%, memory ${mem_actual_util}%)"
  fi

  # Spot / reserved instance eligibility.
  max_util=$(awk -v c="${cpu_actual_util}" -v m="${mem_actual_util}" 'BEGIN{print (c > m) ? c : m}')
  if awk -v u="${max_util}" -v t="${SPOT_ELIGIBLE_THRESHOLD}" 'BEGIN{exit !(u < t)}'; then
    echo "  SPOT ELIGIBLE: low, interruptible utilization (${max_util}%)"
  elif awk -v u="${max_util}" -v t="${RESERVED_ELIGIBLE_THRESHOLD}" 'BEGIN{exit !(u >= t)}'; then
    echo "  RESERVED ELIGIBLE: steady high utilization (${max_util}%)"
  else
    echo "  ON-DEMAND: utilization ${max_util}% (neither spot nor reserved eligible)"
  fi

  # Storage tier usage.
  storage_total_gi=0
  storage_rows=$(kubectl get pvc -n "${ns}" \
    -o jsonpath='{range .items[*]}{.spec.storageClassName}{" "}{.status.capacity.storage}{"\n"}{end}' 2>/dev/null || true)
  if [[ -n "${storage_rows}" ]]; then
    while read -r sc cap; do
      [[ -z "${sc:-}" ]] && continue
      gi=$(quantity_to_float "${cap}" memory)
      storage_total_gi=$(awk -v a="${storage_total_gi}" -v b="${gi}" 'BEGIN{printf "%.3f", a+b}')
      echo "  STORAGE: class=${sc} capacity=${gi} GiB"
    done <<< "${storage_rows}"
    storage_cost=$(awk -v g="${storage_total_gi}" -v p="${COST_STORAGE_GB_MONTH_USD}" 'BEGIN{printf "%.2f", g * p}')
    echo "  STORAGE COST: ~\$${storage_cost}/month (${storage_total_gi} GiB)"
    # Suggest cheaper tier for large volumes.
    if awk -v g="${storage_total_gi}" 'BEGIN{exit !(g > 100)}'; then
      echo "  STORAGE TIER: consider infrequent-access tier for volumes > 100 GiB"
    fi
  else
    echo "  STORAGE: no PVCs found"
  fi

  # Network cost estimate (egress from services).
  egress_gi=0
  svc_count=$(kubectl get svc -n "${ns}" -o name 2>/dev/null | wc -l | tr -d ' ')
  # Estimate egress as a fraction of service count; refine with metrics if available.
  egress_gi=$(awk -v n="${svc_count}" 'BEGIN{printf "%.2f", n * 5.0}')
  net_cost=$(awk -v g="${egress_gi}" -v p="${COST_EGRESS_GB_USD}" 'BEGIN{printf "%.2f", g * p}')
  echo "  NETWORK: ${svc_count} services, est. egress ${egress_gi} GiB, ~\$${net_cost}/month"

  # Accumulate total savings.
  JSON_SAVINGS_TOTAL=$(awk -v a="${JSON_SAVINGS_TOTAL}" -v b="${savings_usd}" 'BEGIN{printf "%.2f", a+b}')

  # Append namespace record to JSON report.
  if [[ -n "${JSON_NAMESPACES}" ]]; then
    JSON_NAMESPACES="${JSON_NAMESPACES},"
  fi
  JSON_NAMESPACES="${JSON_NAMESPACES}{\"namespace\":\"$(json_escape "${ns}")\",\"cpu_utilization\":${cpu_util},\"memory_utilization\":${mem_util},\"cpu_actual_utilization\":${cpu_actual_util},\"memory_actual_utilization\":${mem_actual_util},\"cpu_quota_cores\":${cpu_req_hard},\"memory_quota_gib\":${mem_req_hard},\"storage_gib\":${storage_total_gi},\"service_count\":${svc_count},\"estimated_savings_usd\":${savings_usd}}"

  echo
 done

# Emit machine-readable JSON report if requested.
if [[ -n "${COST_JSON_OUTPUT}" ]]; then
  {
    printf '{\n'
    printf '  "generated_at": "%s",\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '  "total_estimated_savings_usd": %s,\n' "${JSON_SAVINGS_TOTAL}"
    printf '  "namespaces": [%s],\n' "${JSON_NAMESPACES}"
    printf '  "alerts": [%s]\n' "${JSON_ALERTS}"
    printf '}\n'
  } > "${COST_JSON_OUTPUT}"
  echo "Cost report written to ${COST_JSON_OUTPUT}"
fi

exit "${exit_code}"
